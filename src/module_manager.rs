use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

use crate::types::{
    CanFrameEvent, MddFeedbackData, ModuleConfig, ModulesConfigFile, MotorParam,
    RobomasFeedbackData, RobomasParam, RobStrideFeedbackData, VescFeedbackData,
    VescParam, WsEvent,
};

fn resolve_module_channel(m: &ModuleConfig) -> &str {
    match m.can_channel.as_deref().map(str::trim) {
        Some("can1") | Some("CAN1") => "can1",
        Some("can2") | Some("CAN2") => "can2",
        Some("both") | Some("BOTH") => "both",
        _ => "",
    }
}

fn channel_matches(module_ch: &str, frame_ch: &str) -> bool {
    if frame_ch != "can1" && frame_ch != "can2" {
        return true;
    }
    match module_ch {
        "can1" => frame_ch == "can1",
        "can2" => frame_ch == "can2",
        _ => true,
    }
}

#[cfg(target_os = "windows")]
#[link(name = "winmm")]
extern "system" {
    fn timeBeginPeriod(uPeriod: u32) -> u32;
}

fn encode_int16_le(val: f64) -> [u8; 2] {
    let clamped = val.round().clamp(-32768.0, 32767.0) as i16;
    clamped.to_le_bytes()
}

fn decode_int16_le(lo: u8, hi: u8) -> i16 {
    i16::from_le_bytes([lo, hi])
}

// --- MDD CAN プロトコル v2 定数・ヘルパー (29bit 拡張ID + float) ---
pub const MDD_CAN_PREFIX: u32 = 0x1E;
pub const MDD_NODE_ID_BROADCAST: u8 = 0xFF;

pub const MDD_MSG_PARAM_PI: u8 = 0x01;
pub const MDD_MSG_PARAM_D: u8 = 0x02;
pub const MDD_MSG_MODE: u8 = 0x03;
pub const MDD_MSG_COMMAND: u8 = 0x04;
pub const MDD_MSG_TARGET: u8 = 0x10;
pub const MDD_MSG_STATUS: u8 = 0x20;
pub const MDD_MSG_DEG: u8 = 0x21;
pub const MDD_MSG_RPS: u8 = 0x22;

pub const MDD_CMD_ENC_RESET: u8 = 0x01;
pub const MDD_CMD_PID_RESET: u8 = 0x02;
pub const MDD_CMD_ALL_RESET: u8 = 0x03;
pub const MDD_CMD_ESTOP: u8 = 0x04;

pub fn mdd_can_id(node_id: u8, msg_type: u8, sub_id: u8) -> u32 {
    (MDD_CAN_PREFIX << 24)
        | ((node_id as u32) << 16)
        | ((msg_type as u32) << 8)
        | (sub_id as u32)
}

/// MDD の Node ID (1..=254) をパースする
/// "1"〜"254" の10進、"0x01"〜"0xFE" の16進、"0x1E010000" 形式の拡張ID表記に対応
pub fn parse_mdd_node_id(s: &str) -> Option<u8> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        let val = u32::from_str_radix(hex, 16).ok()?;
        if (val >> 24) == MDD_CAN_PREFIX {
            let nid = ((val >> 16) & 0xFF) as u8;
            return if (1..=254).contains(&nid) {
                Some(nid)
            } else {
                None
            };
        }
        return if (1..=254).contains(&val) {
            Some(val as u8)
        } else {
            None
        };
    }
    let val = trimmed.parse::<u16>().ok()?;
    if (1..=254).contains(&val) {
        Some(val as u8)
    } else {
        None
    }
}

fn encode_f32_le_pair(a: f64, b: f64) -> [u8; 8] {
    let mut out = [0u8; 8];
    out[0..4].copy_from_slice(&(a as f32).to_le_bytes());
    out[4..8].copy_from_slice(&(b as f32).to_le_bytes());
    out
}

fn decode_f32_le(bytes: &[u8]) -> f64 {
    f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
}

fn build_mdd_param_pi_payload(kp: f64, ki: f64) -> [u8; 8] {
    encode_f32_le_pair(kp, ki)
}

fn build_mdd_param_d_payload(kd: f64, direction: i32, max_pwm: u8) -> [u8; 8] {
    let mut out = [0u8; 8];
    out[0..4].copy_from_slice(&(kd as f32).to_le_bytes());
    out[4] = if direction < 0 { (-1i8) as u8 } else { 1u8 };
    out[5] = max_pwm.min(99);
    out
}

fn build_mdd_mode_payload(modes: [u8; 4], enable: bool) -> [u8; 8] {
    [
        modes[0].min(2),
        modes[1].min(2),
        modes[2].min(2),
        modes[3].min(2),
        if enable { 1 } else { 0 },
        0,
        0,
        0,
    ]
}

fn build_mdd_command_payload(cmd_type: u8, ch_mask: u8, preset_deg: f64) -> [u8; 8] {
    let mut out = [0u8; 8];
    out[0] = cmd_type;
    out[1] = ch_mask & 0x0F;
    out[2..6].copy_from_slice(&(preset_deg as f32).to_le_bytes());
    out
}

pub fn parse_hex_id(s: &str) -> Option<u16> {
    let trimmed = s.trim();
    let hex_part = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    u16::from_str_radix(hex_part, 16).ok()
}

/// RoboMaster のモーターID (1〜8, GM6020は1〜7) をパースする
/// "1"〜"8" の10進指定のほか、"0x201" などのフィードバックID表記にも対応
pub fn parse_robomas_motor_id(s: &str, model: &str) -> Option<u8> {
    let trimmed = s.trim();
    if let Ok(dec) = trimmed.parse::<u16>() {
        let max_id = if model == "gm6020" { 7 } else { 8 };
        if (1..=max_id).contains(&dec) {
            return Some(dec as u8);
        }
    }
    if let Some(hex_val) = parse_hex_id(trimmed) {
        if model == "gm6020" {
            if (0x205..=0x20B).contains(&hex_val) {
                return Some((hex_val - 0x204) as u8);
            }
            if (1..=7).contains(&hex_val) {
                return Some(hex_val as u8);
            }
        } else {
            if (0x201..=0x208).contains(&hex_val) {
                return Some((hex_val - 0x200) as u8);
            }
            if (1..=8).contains(&hex_val) {
                return Some(hex_val as u8);
            }
        }
    }
    None
}

/// RoboMaster モーターの (送信CAN ID, スロット番号0..3, 受信フィードバックCAN ID) を返す
pub fn robomas_can_ids(model: &str, motor_id: u8) -> (u16, usize, u16) {
    if model == "gm6020" {
        if motor_id <= 4 {
            (0x1FF, (motor_id - 1) as usize, 0x204 + motor_id as u16)
        } else {
            (0x2FF, (motor_id - 5) as usize, 0x204 + motor_id as u16)
        }
    } else if motor_id <= 4 {
        (0x200, (motor_id - 1) as usize, 0x200 + motor_id as u16)
    } else {
        (0x1FF, (motor_id - 5) as usize, 0x200 + motor_id as u16)
    }
}

#[derive(Clone, Debug)]
struct RobomasState {
    target: f64,
    mode_override: Option<String>,
    force_stop: bool,
    angle_initialized: bool,
    last_raw_angle: u16,
    total_counts: i64,
    feedback: RobomasFeedbackData,
    vel_integral: f64,
    vel_prev_error: f64,
    pos_integral: f64,
    pos_prev_error: f64,
    last_pid_time: Option<Instant>,
    current_duty: f64,
}

impl Default for RobomasState {
    fn default() -> Self {
        Self {
            target: 0.0,
            mode_override: None,
            force_stop: false,
            angle_initialized: false,
            last_raw_angle: 0,
            total_counts: 0,
            feedback: RobomasFeedbackData::default(),
            vel_integral: 0.0,
            vel_prev_error: 0.0,
            pos_integral: 0.0,
            pos_prev_error: 0.0,
            last_pid_time: None,
            current_duty: 0.0,
        }
    }
}

impl RobomasState {
    fn reset_pid(&mut self) {
        self.vel_integral = 0.0;
        self.vel_prev_error = 0.0;
        self.pos_integral = 0.0;
        self.pos_prev_error = 0.0;
        self.last_pid_time = None;
        self.current_duty = 0.0;
    }
}

/// RoboMaster モーターの制御モードに応じた出力指令値 (i16) を計算する
fn compute_robomas_output(param: &RobomasParam, st: &mut RobomasState, now: Instant) -> i16 {
    let dt = match st.last_pid_time {
        Some(prev) => now.duration_since(prev).as_secs_f64().clamp(0.0005, 0.1),
        None => 0.01,
    };
    st.last_pid_time = Some(now);

    if st.force_stop {
        return 0;
    }

    let mode = st
        .mode_override
        .as_deref()
        .unwrap_or(param.control_mode.as_str());
    let dir = if param.direction < 0 { -1.0 } else { 1.0 };
    let target = st.target * dir;

    let hard_limit = if param.motor_model == "gm6020" && mode != "current" {
        30000.0
    } else {
        16384.0
    };
    let max_out = param.max_output.abs().clamp(0.0, hard_limit);

    let raw_out = match mode {
        "current" | "voltage" => {
            st.vel_integral = 0.0;
            st.pos_integral = 0.0;
            target.clamp(-max_out, max_out)
        }
        "speed_pid" => {
            st.pos_integral = 0.0;
            let current_rpm = st.feedback.speed_rpm as f64;
            let err = target - current_rpm;
            let deriv = (err - st.vel_prev_error) / dt;
            st.vel_prev_error = err;
            if param.vel_ki.abs() > 1e-9 {
                let max_i = max_out / param.vel_ki.abs();
                st.vel_integral = (st.vel_integral + err * dt).clamp(-max_i, max_i);
            } else {
                st.vel_integral = 0.0;
            }
            (param.vel_kp * err + param.vel_ki * st.vel_integral + param.vel_kd * deriv)
                .clamp(-max_out, max_out)
        }
        "position_pid" => {
            let current_deg = st.feedback.angle_deg;
            let pos_err = target - current_deg;
            let pos_deriv = (pos_err - st.pos_prev_error) / dt;
            st.pos_prev_error = pos_err;
            let max_spd = param.max_speed_rpm.abs().max(1.0);
            if param.pos_ki.abs() > 1e-9 {
                let max_pi = max_spd / param.pos_ki.abs();
                st.pos_integral = (st.pos_integral + pos_err * dt).clamp(-max_pi, max_pi);
            } else {
                st.pos_integral = 0.0;
            }
            let target_rpm = (param.pos_kp * pos_err
                + param.pos_ki * st.pos_integral
                + param.pos_kd * pos_deriv)
                .clamp(-max_spd, max_spd);

            let current_rpm = st.feedback.speed_rpm as f64;
            let vel_err = target_rpm - current_rpm;
            let vel_deriv = (vel_err - st.vel_prev_error) / dt;
            st.vel_prev_error = vel_err;
            if param.vel_ki.abs() > 1e-9 {
                let max_i = max_out / param.vel_ki.abs();
                st.vel_integral = (st.vel_integral + vel_err * dt).clamp(-max_i, max_i);
            } else {
                st.vel_integral = 0.0;
            }
            (param.vel_kp * vel_err + param.vel_ki * st.vel_integral + param.vel_kd * vel_deriv)
                .clamp(-max_out, max_out)
        }
        _ => 0.0,
    };

    let out_i16 = raw_out.round().clamp(-hard_limit, hard_limit) as i16;
    st.feedback.output_cmd = out_i16;
    st.feedback.target = st.target;
    st.feedback.control_mode = mode.to_string();
    out_i16
}

// --- RobStride (RS00〜RS06) 定数・エンコード/デコード ---
const RS_IDX_RUN_MODE: u16 = 0x7005;
const RS_IDX_IQ_REF: u16 = 0x7006;
const RS_IDX_SPD_REF: u16 = 0x700A;
const RS_IDX_LOC_REF: u16 = 0x7016;
const RS_IDX_LIMIT_SPD: u16 = 0x7017;
const RS_IDX_LIMIT_CUR: u16 = 0x7018;
const RS_HOST_ID: u32 = 0xFD;

fn parse_robostride_motor_id(s: &str) -> Option<u8> {
    let raw = s.trim();
    if raw.is_empty() {
        return None;
    }
    let val = if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
        u8::from_str_radix(hex, 16).ok()?
    } else {
        raw.parse::<u8>().ok()?
    };
    if (1..=127).contains(&val) {
        Some(val)
    } else {
        None
    }
}

fn robostride_limits(model: &str) -> (f64, f64, f64) {
    match model.to_lowercase().as_str() {
        "rs00" => (33.0, 14.0, 16.0),
        "rs02" => (44.0, 17.0, 23.0),
        "rs03" => (20.0, 60.0, 43.0),
        "rs04" => (15.0, 120.0, 90.0),
        "rs05" => (50.0, 5.5, 11.0),
        "rs06" => (50.0, 36.0, 50.0),
        _ => (44.0, 17.0, 23.0), // rs01 既定
    }
}

fn rs_float_to_u16(val: f64, v_min: f64, v_max: f64) -> u16 {
    let clamped = val.clamp(v_min, v_max);
    (((clamped - v_min) * 65535.0) / (v_max - v_min)).round() as u16
}

fn rs_u16_to_float(val: u16, v_min: f64, v_max: f64) -> f64 {
    v_min + (val as f64 / 65535.0) * (v_max - v_min)
}

fn rs_run_mode_value(mode: &str) -> u8 {
    match mode.to_lowercase().as_str() {
        "mit" => 0,
        "pp" => 1,
        "speed" => 2,
        "current" => 3,
        "position" | "csp" => 5,
        _ => 2,
    }
}

fn encode_rs_param_u8(motor_id: u8, index: u16, val: u8) -> (u32, [u8; 8]) {
    let cid = (18u32 << 24) | (RS_HOST_ID << 8) | (motor_id as u32);
    let idx_le = index.to_le_bytes();
    let data = [idx_le[0], idx_le[1], 0, 0, val, 0, 0, 0];
    (cid, data)
}

fn encode_rs_param_f32(motor_id: u8, index: u16, val: f32) -> (u32, [u8; 8]) {
    let cid = (18u32 << 24) | (RS_HOST_ID << 8) | (motor_id as u32);
    let idx_le = index.to_le_bytes();
    let val_le = val.to_le_bytes();
    let data = [
        idx_le[0], idx_le[1], 0, 0, val_le[0], val_le[1], val_le[2], val_le[3],
    ];
    (cid, data)
}

fn encode_rs_mit(
    motor_id: u8,
    model: &str,
    pos_rad: f64,
    vel_rad_s: f64,
    kp: f64,
    kd: f64,
    torque_nm: f64,
) -> (u32, [u8; 8]) {
    let (v_max, t_max, _) = robostride_limits(model);
    let pos_min = -4.0 * std::f64::consts::PI;
    let pos_max = 4.0 * std::f64::consts::PI;
    let pos_u16 = rs_float_to_u16(pos_rad, pos_min, pos_max).to_be_bytes();
    let vel_u16 = rs_float_to_u16(vel_rad_s, -v_max, v_max).to_be_bytes();
    let kp_u16 = rs_float_to_u16(kp, 0.0, 500.0).to_be_bytes();
    let kd_u16 = rs_float_to_u16(kd, 0.0, 5.0).to_be_bytes();
    let torque_u16 = rs_float_to_u16(torque_nm, -t_max, t_max) as u32;
    let cid = (1u32 << 24) | (torque_u16 << 8) | (motor_id as u32);
    let data = [
        pos_u16[0], pos_u16[1], vel_u16[0], vel_u16[1], kp_u16[0], kp_u16[1], kd_u16[0], kd_u16[1],
    ];
    (cid, data)
}

#[derive(Debug, Clone, Default)]
struct RobStrideState {
    target: f64,
    mode_override: Option<String>,
    kp: f64,
    kd: f64,
    torque_ff: f64,
    force_stop: bool,
    enabled: bool,
    active_run_mode: Option<u8>,
    feedback: RobStrideFeedbackData,
}

// --- VESC (30A 6S FOC互換ESC) 定数・状態・PID計算 ---
const VESC_CMD_SET_DUTY: u32 = 0;
const VESC_CMD_SET_CURRENT: u32 = 1;
const VESC_CMD_SET_CURRENT_BRAKE: u32 = 2;
const VESC_CMD_SET_RPM: u32 = 3;

const VESC_STATUS_1: u32 = 9;
const VESC_STATUS_4: u32 = 16;
const VESC_STATUS_5: u32 = 27;

/// VESC ID (0x00〜0xFF, 既定 0x64) をパースする
pub fn parse_vesc_id(s: &str) -> Option<u8> {
    let trimmed = s.trim();
    if let Some(hex_part) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        u8::from_str_radix(hex_part, 16).ok()
    } else if let Ok(dec) = trimmed.parse::<u8>() {
        Some(dec)
    } else {
        u8::from_str_radix(trimmed, 16).ok()
    }
}

#[derive(Clone, Debug)]
struct VescState {
    target: f64,
    mode_override: Option<String>,
    force_stop: bool,
    prev_raw_angle: Option<f64>,
    total_elec_angle: f64,
    elec_angle_offset: f64,
    feedback: VescFeedbackData,
    vel_integral: f64,
    vel_prev_error: f64,
    pos_integral: f64,
    pos_prev_error: f64,
    last_pid_time: Option<Instant>,
    current_duty: f64,
}

impl Default for VescState {
    fn default() -> Self {
        Self {
            target: 0.0,
            mode_override: None,
            force_stop: false,
            prev_raw_angle: None,
            total_elec_angle: 0.0,
            elec_angle_offset: 0.0,
            feedback: VescFeedbackData::default(),
            vel_integral: 0.0,
            vel_prev_error: 0.0,
            pos_integral: 0.0,
            pos_prev_error: 0.0,
            last_pid_time: None,
            current_duty: 0.0,
        }
    }
}

impl VescState {
    fn reset_pid(&mut self) {
        self.vel_integral = 0.0;
        self.vel_prev_error = 0.0;
        self.pos_integral = 0.0;
        self.pos_prev_error = 0.0;
        self.last_pid_time = None;
        self.current_duty = 0.0;
    }
}

/// VESC の制御モードに応じた (CANコマンドID, raw_i32) を計算する
fn compute_vesc_output(param: &VescParam, st: &mut VescState, now: Instant) -> (u32, i32) {
    let dt = match st.last_pid_time {
        Some(prev) => now.duration_since(prev).as_secs_f64().clamp(0.0005, 0.1),
        None => 0.01,
    };
    st.last_pid_time = Some(now);

    if st.force_stop {
        st.current_duty = 0.0;
        st.feedback.output_cmd = 0.0;
        return (VESC_CMD_SET_CURRENT, 0);
    }

    let mode = st
        .mode_override
        .as_deref()
        .unwrap_or(param.control_mode.as_str());
    let dir = if param.direction < 0 { -1.0 } else { 1.0 };
    let target = st.target * dir;
    let max_duty = param.max_duty.abs().clamp(0.0, 0.95);
    let max_curr = param.max_current.abs().max(0.0);
    let pole_pairs = param.pole_pairs.max(1) as f64;
    let gear_ratio = if param.gear_ratio.abs() > 1e-6 {
        param.gear_ratio
    } else {
        1.0
    };

    let (cmd_id, raw_val, disp_out) = match mode {
        "duty" => {
            st.vel_integral = 0.0;
            st.pos_integral = 0.0;
            let d = target.clamp(-max_duty, max_duty);
            (VESC_CMD_SET_DUTY, (d * 100000.0).round() as i32, d)
        }
        "current" => {
            st.vel_integral = 0.0;
            st.pos_integral = 0.0;
            let c = target.clamp(-max_curr, max_curr);
            (VESC_CMD_SET_CURRENT, (c * 1000.0).round() as i32, c)
        }
        "brake" => {
            st.vel_integral = 0.0;
            st.pos_integral = 0.0;
            let b = target.abs().clamp(0.0, max_curr);
            (VESC_CMD_SET_CURRENT_BRAKE, (b * 1000.0).round() as i32, b)
        }
        "rpm" => {
            st.vel_integral = 0.0;
            st.pos_integral = 0.0;
            let erpm = target * gear_ratio * pole_pairs;
            (VESC_CMD_SET_RPM, erpm.round() as i32, target)
        }
        "speed_pid" => {
            st.pos_integral = 0.0;
            let err = target - st.feedback.output_rpm;
            let deriv = (err - st.vel_prev_error) / dt;
            st.vel_prev_error = err;
            if param.vel_ki.abs() > 1e-9 {
                let max_i = max_duty / param.vel_ki.abs();
                st.vel_integral = (st.vel_integral + err * dt).clamp(-max_i, max_i);
            } else {
                st.vel_integral = 0.0;
            }
            let d = (param.vel_kp * err + param.vel_ki * st.vel_integral + param.vel_kd * deriv)
                .clamp(-max_duty, max_duty);
            (VESC_CMD_SET_DUTY, (d * 100000.0).round() as i32, d)
        }
        "position_pid" => {
            let pos_err = target - st.feedback.angle_deg;
            let pos_deriv = (pos_err - st.pos_prev_error) / dt;
            st.pos_prev_error = pos_err;
            let max_spd = param.max_speed_rpm.abs().max(1.0);
            if param.pos_ki.abs() > 1e-9 {
                let max_pi = max_spd / param.pos_ki.abs();
                st.pos_integral = (st.pos_integral + pos_err * dt).clamp(-max_pi, max_pi);
            } else {
                st.pos_integral = 0.0;
            }
            let target_rpm = (param.pos_kp * pos_err
                + param.pos_ki * st.pos_integral
                + param.pos_kd * pos_deriv)
                .clamp(-max_spd, max_spd);

            let vel_err = target_rpm - st.feedback.output_rpm;
            let vel_deriv = (vel_err - st.vel_prev_error) / dt;
            st.vel_prev_error = vel_err;
            if param.vel_ki.abs() > 1e-9 {
                let max_i = max_duty / param.vel_ki.abs();
                st.vel_integral = (st.vel_integral + vel_err * dt).clamp(-max_i, max_i);
            } else {
                st.vel_integral = 0.0;
            }
            let d = (param.vel_kp * vel_err
                + param.vel_ki * st.vel_integral
                + param.vel_kd * vel_deriv)
                .clamp(-max_duty, max_duty);
            (VESC_CMD_SET_DUTY, (d * 100000.0).round() as i32, d)
        }
        _ => (VESC_CMD_SET_CURRENT, 0, 0.0),
    };

    let (cmd_id, raw_val, disp_out) = if cmd_id == VESC_CMD_SET_DUTY {
        let ramped = if param.duty_ramp_rate > 0.0 {
            let max_step = param.duty_ramp_rate * dt;
            let delta = (disp_out - st.current_duty).clamp(-max_step, max_step);
            st.current_duty + delta
        } else {
            disp_out
        };
        st.current_duty = ramped;
        (cmd_id, (ramped * 100000.0).round() as i32, ramped)
    } else {
        st.current_duty = 0.0;
        (cmd_id, raw_val, disp_out)
    };

    st.feedback.output_cmd = disp_out;
    st.feedback.target = st.target;
    st.feedback.control_mode = mode.to_string();
    (cmd_id, raw_val)
}

struct ManagerInner {
    config: ModulesConfigFile,
    mdd_targets: HashMap<String, [f64; 4]>,
    servo_angles: HashMap<String, [u8; 6]>,
    solenoid_valves: HashMap<String, [bool; 12]>,
    robomas_states: HashMap<String, RobomasState>,
    robostride_states: HashMap<String, RobStrideState>,
    vesc_states: HashMap<String, VescState>,
    mdd_feedback_cache: HashMap<String, MddFeedbackData>,
    mdd_param_sent_at: HashMap<String, Instant>,
    mdd_param_confirmed: HashMap<String, bool>,
    mdd_zero_status_count: HashMap<String, u32>,
    mdd_sending_single: HashSet<String>,
    mdd_auto_send_last_attempt: HashMap<String, Instant>,
    mdd_auto_send_fail_count: HashMap<String, u32>,
    send_session_id: u64,
    is_running: bool,
    is_sending_params: bool,
    emergency_stopped: bool,
}

/// Altair Module Manager
/// altair_framework の module_manager.py と同一の100Hz制御ループ・パラメータ送信・テレメトリ解析を提供
#[derive(Clone)]
pub struct ModuleManager {
    config_path: PathBuf,
    inner: Arc<Mutex<ManagerInner>>,
    send_can_fn: Arc<dyn Fn(u16, &[u8], &str, bool) + Send + Sync>,
    send_ext_can_fn: Arc<Mutex<Option<Arc<dyn Fn(u32, &[u8]) + Send + Sync>>>>,
    send_ext_can_ex_fn: Arc<Mutex<Option<Arc<dyn Fn(u32, &[u8], &str, bool) + Send + Sync>>>>,
    ws_tx: broadcast::Sender<WsEvent>,
}

impl ModuleManager {
    pub fn new(
        config_path: PathBuf,
        send_can_fn: Arc<dyn Fn(u16, &[u8], &str, bool) + Send + Sync>,
        ws_tx: broadcast::Sender<WsEvent>,
    ) -> Self {
        let mgr = Self {
            config_path,
            inner: Arc::new(Mutex::new(ManagerInner {
                config: ModulesConfigFile::default(),
                mdd_targets: HashMap::new(),
                servo_angles: HashMap::new(),
                solenoid_valves: HashMap::new(),
                robomas_states: HashMap::new(),
                robostride_states: HashMap::new(),
                vesc_states: HashMap::new(),
                mdd_feedback_cache: HashMap::new(),
                mdd_param_sent_at: HashMap::new(),
                mdd_param_confirmed: HashMap::new(),
                mdd_zero_status_count: HashMap::new(),
                mdd_sending_single: HashSet::new(),
                mdd_auto_send_last_attempt: HashMap::new(),
                mdd_auto_send_fail_count: HashMap::new(),
                send_session_id: 0,
                is_running: false,
                is_sending_params: false,
                emergency_stopped: false,
            })),
            send_can_fn,
            send_ext_can_fn: Arc::new(Mutex::new(None)),
            send_ext_can_ex_fn: Arc::new(Mutex::new(None)),
            ws_tx,
        };

        mgr.load_config_and_initialize();
        mgr.spawn_control_loop();
        mgr
    }

    /// 拡張29bit CANフレーム送信コールバックを設定する (VESC等)
    pub fn set_ext_can_sender(&self, f: Arc<dyn Fn(u32, &[u8]) + Send + Sync>) {
        *self.send_ext_can_fn.lock().unwrap() = Some(f);
    }

    /// チャンネル・設定フレームフラグ付きの拡張29bit CANフレーム送信コールバック (MDD v2 用)
    pub fn set_ext_can_ex_sender(
        &self,
        f: Arc<dyn Fn(u32, &[u8], &str, bool) + Send + Sync>,
    ) {
        *self.send_ext_can_ex_fn.lock().unwrap() = Some(f);
    }

    fn send_mdd_ext(&self, ext_id: u32, data: &[u8], ch: &str, is_config: bool) {
        let ex_opt = self.send_ext_can_ex_fn.lock().unwrap().clone();
        if let Some(f) = ex_opt {
            f(ext_id, data, ch, is_config);
        } else if let Some(f) = self.send_ext_can_fn.lock().unwrap().clone() {
            f(ext_id, data);
        }
    }

    /// 指定MDDモジュールの1ch分のPID・方向・最大PWMを運転中に即時送信する
    pub fn send_mdd_pid_single(
        &self,
        name: &str,
        channel: u8,
        p: f64,
        i: f64,
        d: f64,
        direction: i32,
        max_pwm: u8,
    ) -> Result<(), String> {
        if !(1..=4).contains(&channel) {
            return Err("チャンネルは 1〜4 を指定してください。".to_string());
        }
        let sub = channel - 1;
        let (node_id, ch) = {
            let g = self.inner.lock().unwrap();
            let m = g
                .config
                .modules
                .iter()
                .find(|m| m.name == name && m.module_type == "mdd")
                .ok_or_else(|| format!("MDD モジュール '{}' が見つかりません。", name))?;
            let nid = parse_mdd_node_id(&m.base_id)
                .ok_or_else(|| format!("無効な MDD Node ID: {}", m.base_id))?;
            (nid, resolve_module_channel(m).to_string())
        };
        let pi_payload = build_mdd_param_pi_payload(p, i);
        let d_payload = build_mdd_param_d_payload(d, direction, max_pwm);
        self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_PARAM_PI, sub), &pi_payload, &ch, true);
        self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_PARAM_D, sub), &d_payload, &ch, true);
        Ok(())
    }

    /// 指定MDDモジュールの4ch制御モードとenableを運転中に即時送信する
    pub fn send_mdd_mode_single(
        &self,
        name: &str,
        modes: [u8; 4],
        enable: bool,
    ) -> Result<(), String> {
        let (node_id, ch) = {
            let g = self.inner.lock().unwrap();
            let m = g
                .config
                .modules
                .iter()
                .find(|m| m.name == name && m.module_type == "mdd")
                .ok_or_else(|| format!("MDD モジュール '{}' が見つかりません。", name))?;
            let nid = parse_mdd_node_id(&m.base_id)
                .ok_or_else(|| format!("無効な MDD Node ID: {}", m.base_id))?;
            (nid, resolve_module_channel(m).to_string())
        };
        let mode_payload = build_mdd_mode_payload(modes, enable);
        self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_MODE, 0), &mode_payload, &ch, true);
        Ok(())
    }

    /// 指定MDDモジュールの現在のconfigパラメータ全4chを運転中に即時送信する
    pub fn send_mdd_params_live(&self, name: &str) -> Result<(), String> {
        let (node_id, ch, params) = {
            let g = self.inner.lock().unwrap();
            let m = g
                .config
                .modules
                .iter()
                .find(|m| m.name == name && m.module_type == "mdd")
                .ok_or_else(|| format!("MDD モジュール '{}' が見つかりません。", name))?;
            let nid = parse_mdd_node_id(&m.base_id)
                .ok_or_else(|| format!("無効な MDD Node ID: {}", m.base_id))?;
            (
                nid,
                resolve_module_channel(m).to_string(),
                m.parameters.clone().unwrap_or_default(),
            )
        };
        let mut modes = [0u8; 4];
        for idx in 0..4u8 {
            let key = format!("m{}", idx + 1);
            let mp = params.get(&key).cloned().unwrap_or_else(MotorParam::default);
            let pi_payload = build_mdd_param_pi_payload(mp.p, mp.i);
            let d_payload = build_mdd_param_d_payload(mp.d, mp.direction, mp.max_pwm);
            self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_PARAM_PI, idx), &pi_payload, &ch, true);
            self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_PARAM_D, idx), &d_payload, &ch, true);
            modes[idx as usize] = mp.mode;
        }
        let mode_payload = build_mdd_mode_payload(modes, true);
        self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_MODE, 0), &mode_payload, &ch, true);
        Ok(())
    }

    /// 指定MDDモジュールへ制御コマンド (エンコーダリセット/PIDリセット/同時リセット/緊急停止) を送信する
    pub fn send_mdd_command(
        &self,
        name: &str,
        cmd_type: u8,
        ch_mask: u8,
        preset_deg: f64,
    ) -> Result<(), String> {
        let (node_id, ch) = {
            let g = self.inner.lock().unwrap();
            let m = g
                .config
                .modules
                .iter()
                .find(|m| m.name == name && m.module_type == "mdd")
                .ok_or_else(|| format!("MDD モジュール '{}' が見つかりません。", name))?;
            let nid = parse_mdd_node_id(&m.base_id)
                .ok_or_else(|| format!("無効な MDD Node ID: {}", m.base_id))?;
            (nid, resolve_module_channel(m).to_string())
        };
        let payload = build_mdd_command_payload(cmd_type, ch_mask, preset_deg);
        self.send_mdd_ext(mdd_can_id(node_id, MDD_MSG_COMMAND, 0), &payload, &ch, true);
        Ok(())
    }

    pub fn load_config_and_initialize(&self) {
        let loaded_cfg: ModulesConfigFile = if self.config_path.exists() {
            fs::read_to_string(&self.config_path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        } else {
            if let Some(parent) = self.config_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let def = ModulesConfigFile::default();
            if let Ok(json) = serde_json::to_string_pretty(&def) {
                let _ = fs::write(&self.config_path, json);
            }
            def
        };

        let mut g = self.inner.lock().unwrap();
        g.config = loaded_cfg;
        let is_running = g.is_running;
        // 既存MDDの状態キャッシュを退避し、構成更新時にも稼働中MDDの状態を壊さないようにする
        let prev_cache = std::mem::take(&mut g.mdd_feedback_cache);
        let active_mdd_names: HashSet<String> = g
            .config
            .modules
            .iter()
            .filter(|m| m.module_type == "mdd")
            .map(|m| m.name.clone())
            .collect();
        g.mdd_param_confirmed
            .retain(|k, _| active_mdd_names.contains(k));
        g.mdd_param_sent_at
            .retain(|k, _| active_mdd_names.contains(k));
        g.mdd_zero_status_count
            .retain(|k, _| active_mdd_names.contains(k));
        g.mdd_auto_send_last_attempt
            .retain(|k, _| active_mdd_names.contains(k));
        g.mdd_auto_send_fail_count
            .retain(|k, _| active_mdd_names.contains(k));

        let modules = g.config.modules.clone();
        for m in modules {
            if m.module_type == "robomas" {
                let model = m
                    .robomas
                    .as_ref()
                    .map(|p| p.motor_model.as_str())
                    .unwrap_or("m3508");
                if parse_robomas_motor_id(&m.base_id, model).is_some() {
                    let entry = g.robomas_states.entry(m.name.clone()).or_default();
                    let mode = m
                        .robomas
                        .as_ref()
                        .map(|p| p.control_mode.clone())
                        .unwrap_or_else(|| "current".to_string());
                    entry.feedback.control_mode = mode;
                }
                continue;
            }
            if m.module_type == "mdd" {
                if parse_mdd_node_id(&m.base_id).is_some() {
                    g.mdd_targets.entry(m.name.clone()).or_insert([0.0; 4]);
                    let entry = prev_cache.get(&m.name).cloned().unwrap_or(MddFeedbackData {
                        system_status: if is_running { 1 } else { 0 },
                        ..Default::default()
                    });
                    g.mdd_feedback_cache.insert(m.name.clone(), entry);
                }
                continue;
            }
            if m.module_type == "vesc" {
                if parse_vesc_id(&m.base_id).is_some() {
                    let entry = g.vesc_states.entry(m.name.clone()).or_default();
                    let mode = m
                        .vesc
                        .as_ref()
                        .map(|p| p.control_mode.clone())
                        .unwrap_or_else(|| "duty".to_string());
                    entry.feedback.control_mode = mode;
                }
                continue;
            }
            if parse_hex_id(&m.base_id).is_none() {
                continue;
            }
            match m.module_type.as_str() {
                "servo" => {
                    g.servo_angles.entry(m.name.clone()).or_insert([90; 6]);
                }
                "solenoid" => {
                    g.solenoid_valves
                        .entry(m.name.clone())
                        .or_insert([false; 12]);
                }
                _ => {}
            }
        }
    }

    pub fn get_config(&self) -> ModulesConfigFile {
        self.inner.lock().unwrap().config.clone()
    }

    pub fn update_config(&self, new_cfg: ModulesConfigFile) -> Result<(), String> {
        if let Some(parent) = self.config_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&new_cfg)
            .map_err(|e| format!("JSONシリアライズ失敗: {}", e))?;
        fs::write(&self.config_path, json)
            .map_err(|e| format!("設定ファイル書き込み失敗: {}", e))?;
        self.load_config_and_initialize();
        Ok(())
    }

    pub fn set_mdd_command(&self, name: &str, targets: &[f64]) {
        let mut arr = [0.0; 4];
        for i in 0..4 {
            arr[i] = targets.get(i).copied().unwrap_or(0.0);
        }

        let frame_opt = {
            let mut g = self.inner.lock().unwrap();
            g.mdd_targets.insert(name.to_string(), arr);

            let any_non_zero = arr.iter().any(|&t| t.abs() > 0.001);
            // 制御実行中、または手動操作中（目標値指示あり）でパラメータ送信中・非常停止中以外は即時送信
            if (g.is_running || any_non_zero)
                && !g.is_sending_params
                && !g.mdd_sending_single.contains(name)
                && !g.emergency_stopped
            {
                if let Some(m) = g.config.modules.iter().find(|m| m.name == name && m.module_type == "mdd") {
                    parse_mdd_node_id(&m.base_id).map(|nid| {
                        let ch = resolve_module_channel(m).to_string();
                        let p01 = encode_f32_le_pair(arr[0], arr[1]);
                        let p23 = encode_f32_le_pair(arr[2], arr[3]);
                        (nid, p01, p23, ch)
                    })
                } else {
                    None
                }
            } else {
                None
            }
        };

        // コマンド受信時に即時CAN送信を行うことで、定期ループ待ちの遅延を完全に排除
        if let Some((nid, p01, p23, ch)) = frame_opt {
            self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 0), &p01, &ch, false);
            self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 1), &p23, &ch, false);
        }
    }

    pub fn set_servo_command(&self, name: &str, angles: &[f64]) {
        let mut arr = [90u8; 6];
        for i in 0..6 {
            let v = angles.get(i).copied().unwrap_or(90.0).round().clamp(0.0, 180.0) as u8;
            arr[i] = v;
        }
        self.inner
            .lock()
            .unwrap()
            .servo_angles
            .insert(name.to_string(), arr);
    }

    pub fn set_solenoid_command(&self, name: &str, valves: &[bool]) {
        let mut arr = [false; 12];
        for i in 0..12 {
            arr[i] = valves.get(i).copied().unwrap_or(false);
        }
        self.inner
            .lock()
            .unwrap()
            .solenoid_valves
            .insert(name.to_string(), arr);
    }

    pub fn set_robomas_command(&self, name: &str, target: f64, mode_override: Option<&str>) {
        let mut g = self.inner.lock().unwrap();
        let entry = g.robomas_states.entry(name.to_string()).or_default();
        let clean_target = if target.is_finite() { target } else { 0.0 };
        let new_mode = mode_override.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        if new_mode != entry.mode_override {
            entry.reset_pid();
            entry.mode_override = new_mode;
        }
        entry.force_stop = false;
        entry.target = clean_target;
    }

    pub fn reset_robomas_zero(&self, name: &str) {
        let mut g = self.inner.lock().unwrap();
        if let Some(st) = g.robomas_states.get_mut(name) {
            st.total_counts = 0;
            st.feedback.angle_deg = 0.0;
            st.reset_pid();
        }
    }

    fn send_ext_can(&self, can_id: u32, data: &[u8]) {
        if let Some(ref f) = *self.send_ext_can_fn.lock().unwrap() {
            f(can_id, data);
        }
    }

    pub fn set_robostride_command(
        &self,
        name: &str,
        target: f64,
        mode_override: Option<&str>,
        kp: f64,
        kd: f64,
        torque_ff: f64,
        enable: bool,
    ) {
        let mut frames_to_send: Vec<(u32, [u8; 8])> = Vec::new();
        {
            let mut g = self.inner.lock().unwrap();
            let mod_cfg = g.config.modules.iter().find(|m| m.name == name).cloned();
            let Some(m) = mod_cfg else {
                return;
            };
            let Some(motor_id) = parse_robostride_motor_id(&m.base_id) else {
                return;
            };
            let rs_param = m.robostride.clone().unwrap_or_default();
            let model = rs_param.motor_model;
            let st = g.robostride_states.entry(name.to_string()).or_default();

            if !enable {
                st.force_stop = true;
                st.target = 0.0;
                st.enabled = false;
                frames_to_send.push(encode_rs_param_f32(motor_id, RS_IDX_IQ_REF, 0.0));
                let stop_cid = (4u32 << 24) | (RS_HOST_ID << 8) | (motor_id as u32);
                frames_to_send.push((stop_cid, [0u8; 8]));
            } else {
                let clean_target = if target.is_finite() { target } else { 0.0 };
                if let Some(ms) = mode_override.map(str::trim).filter(|s| !s.is_empty()) {
                    st.mode_override = Some(ms.to_string());
                }
                st.kp = if kp.is_finite() { kp } else { 20.0 };
                st.kd = if kd.is_finite() { kd } else { 1.0 };
                st.torque_ff = if torque_ff.is_finite() { torque_ff } else { 0.0 };
                st.force_stop = false;
                st.target = clean_target;

                let active_mode = st
                    .mode_override
                    .clone()
                    .unwrap_or_else(|| rs_param.control_mode.clone());
                let run_mode = rs_run_mode_value(&active_mode);

                if !st.enabled || st.active_run_mode != Some(run_mode) {
                    let (v_max, _, i_max) = robostride_limits(&model);
                    frames_to_send.push(encode_rs_param_u8(motor_id, RS_IDX_RUN_MODE, run_mode));
                    frames_to_send.push(encode_rs_param_f32(motor_id, RS_IDX_LIMIT_SPD, v_max as f32));
                    frames_to_send.push(encode_rs_param_f32(motor_id, RS_IDX_LIMIT_CUR, i_max as f32));
                    let en_cid = (3u32 << 24) | (RS_HOST_ID << 8) | (motor_id as u32);
                    frames_to_send.push((en_cid, [0u8; 8]));
                    st.active_run_mode = Some(run_mode);
                    st.enabled = true;
                }

                match active_mode.to_lowercase().as_str() {
                    "mit" => {
                        frames_to_send.push(encode_rs_mit(
                            motor_id,
                            &model,
                            clean_target.to_radians(),
                            0.0,
                            st.kp,
                            st.kd,
                            st.torque_ff,
                        ));
                    }
                    "position" => {
                        frames_to_send.push(encode_rs_param_f32(
                            motor_id,
                            RS_IDX_LOC_REF,
                            clean_target.to_radians() as f32,
                        ));
                    }
                    "speed" => {
                        let rad_s = clean_target * (2.0 * std::f64::consts::PI / 60.0);
                        frames_to_send.push(encode_rs_param_f32(
                            motor_id,
                            RS_IDX_SPD_REF,
                            rad_s as f32,
                        ));
                    }
                    "current" => {
                        frames_to_send.push(encode_rs_param_f32(
                            motor_id,
                            RS_IDX_IQ_REF,
                            clean_target as f32,
                        ));
                    }
                    _ => {}
                }
            }
        }
        for (cid, data) in frames_to_send {
            self.send_ext_can(cid, &data);
        }
    }

    pub fn reset_robostride_zero(&self, name: &str) {
        let motor_id = {
            let g = self.inner.lock().unwrap();
            g.config
                .modules
                .iter()
                .find(|m| m.name == name)
                .and_then(|m| parse_robostride_motor_id(&m.base_id))
        };
        if let Some(mid) = motor_id {
            let cid = (6u32 << 24) | (RS_HOST_ID << 8) | (mid as u32);
            self.send_ext_can(cid, &[1, 0, 0, 0, 0, 0, 0, 0]);
        }
    }

    pub fn set_vesc_command(&self, name: &str, target: f64, mode_override: Option<&str>) {
        let mut g = self.inner.lock().unwrap();
        let entry = g.vesc_states.entry(name.to_string()).or_default();
        let clean_target = if target.is_finite() { target } else { 0.0 };
        let new_mode = mode_override
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if new_mode != entry.mode_override {
            entry.reset_pid();
            entry.mode_override = new_mode;
        }
        entry.force_stop = false;
        entry.target = clean_target;
    }

    pub fn reset_vesc_zero(&self, name: &str) {
        let mut g = self.inner.lock().unwrap();
        if let Some(st) = g.vesc_states.get_mut(name) {
            st.elec_angle_offset = st.total_elec_angle;
            st.feedback.motor_angle_deg = 0.0;
            st.feedback.angle_deg = 0.0;
            st.reset_pid();
        }
    }

    pub fn emergency_stop_all(&self) {
        let modules = {
            let mut g = self.inner.lock().unwrap();
            g.is_sending_params = false;
            g.is_running = false;
            g.emergency_stopped = true;
            g.send_session_id = g.send_session_id.wrapping_add(1);
            let mods = g.config.modules.clone();
            for m in &mods {
                if m.module_type == "mdd" {
                    g.mdd_targets.insert(m.name.clone(), [0.0; 4]);
                } else if m.module_type == "solenoid" {
                    g.solenoid_valves.insert(m.name.clone(), [false; 12]);
                } else if m.module_type == "robomas" {
                    let entry = g.robomas_states.entry(m.name.clone()).or_default();
                    entry.force_stop = true;
                    entry.target = 0.0;
                    entry.reset_pid();
                } else if m.module_type == "vesc" {
                    let entry = g.vesc_states.entry(m.name.clone()).or_default();
                    entry.force_stop = true;
                    entry.target = 0.0;
                    entry.reset_pid();
                }
            }
            mods
        };

        let mut sent_robomas_zero: HashMap<(String, u16), bool> = HashMap::new();
        for m in modules {
            let ch = resolve_module_channel(&m);
            if m.module_type == "robomas" {
                let model = m
                    .robomas
                    .as_ref()
                    .map(|p| p.motor_model.as_str())
                    .unwrap_or("m3508");
                if let Some(mid) = parse_robomas_motor_id(&m.base_id, model) {
                    let (tx_id, _, _) = robomas_can_ids(model, mid);
                    let key = (ch.to_string(), tx_id);
                    if !sent_robomas_zero.contains_key(&key) {
                        sent_robomas_zero.insert(key, true);
                        (self.send_can_fn)(tx_id, &[0u8; 8], ch, false);
                    }
                }
                continue;
            }
            if m.module_type == "vesc" {
                if let Some(vid) = parse_vesc_id(&m.base_id) {
                    if let Some(ref ext_fn) = *self.send_ext_can_fn.lock().unwrap() {
                        let arb_id = (VESC_CMD_SET_CURRENT << 8) | (vid as u32);
                        ext_fn(arb_id, &[0u8; 4]);
                    }
                }
                continue;
            }
            if m.module_type == "mdd" {
                if let Some(nid) = parse_mdd_node_id(&m.base_id) {
                    let estop = build_mdd_command_payload(MDD_CMD_ESTOP, 0x0F, 0.0);
                    self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_COMMAND, 0), &estop, ch, true);
                    let zero = [0u8; 8];
                    self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 0), &zero, ch, false);
                    self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 1), &zero, ch, false);
                }
                continue;
            }
            let Some(base_id) = parse_hex_id(&m.base_id) else {
                continue;
            };
            if m.module_type == "solenoid" {
                (self.send_can_fn)(base_id, &[0u8, 0u8], ch, false);
            }
        }
    }

    /// 動作プログラム停止時用: 全モータの目標値をゼロクリアして停止フレームを即時送信するが、
    /// 制御実行状態 (is_running) は維持してキープアライブを継続し、再起動時に即座に動作できるようにする
    pub fn stop_modules_keep_running(&self) {
        let modules = {
            let mut g = self.inner.lock().unwrap();
            let mods = g.config.modules.clone();
            for m in &mods {
                if m.module_type == "mdd" {
                    g.mdd_targets.insert(m.name.clone(), [0.0; 4]);
                } else if m.module_type == "solenoid" {
                    g.solenoid_valves.insert(m.name.clone(), [false; 12]);
                } else if m.module_type == "robomas" {
                    let entry = g.robomas_states.entry(m.name.clone()).or_default();
                    entry.force_stop = true;
                    entry.target = 0.0;
                    entry.reset_pid();
                } else if m.module_type == "vesc" {
                    let entry = g.vesc_states.entry(m.name.clone()).or_default();
                    entry.force_stop = true;
                    entry.target = 0.0;
                    entry.reset_pid();
                }
            }
            mods
        };

        let mut sent_robomas_zero: HashMap<(String, u16), bool> = HashMap::new();
        for m in modules {
            let ch = resolve_module_channel(&m);
            if m.module_type == "robomas" {
                let model = m
                    .robomas
                    .as_ref()
                    .map(|p| p.motor_model.as_str())
                    .unwrap_or("m3508");
                if let Some(mid) = parse_robomas_motor_id(&m.base_id, model) {
                    let (tx_id, _, _) = robomas_can_ids(model, mid);
                    let key = (ch.to_string(), tx_id);
                    if !sent_robomas_zero.contains_key(&key) {
                        sent_robomas_zero.insert(key, true);
                        (self.send_can_fn)(tx_id, &[0u8; 8], ch, false);
                    }
                }
                continue;
            }
            if m.module_type == "vesc" {
                if let Some(vid) = parse_vesc_id(&m.base_id) {
                    if let Some(ref ext_fn) = *self.send_ext_can_fn.lock().unwrap() {
                        let arb_id = (VESC_CMD_SET_CURRENT << 8) | (vid as u32);
                        ext_fn(arb_id, &[0u8; 4]);
                    }
                }
                continue;
            }
            if m.module_type == "mdd" {
                if let Some(nid) = parse_mdd_node_id(&m.base_id) {
                    let zero = [0u8; 8];
                    self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 0), &zero, ch, false);
                    self.send_mdd_ext(mdd_can_id(nid, MDD_MSG_TARGET, 1), &zero, ch, false);
                }
                continue;
            }
            let Some(base_id) = parse_hex_id(&m.base_id) else {
                continue;
            };
            if m.module_type == "solenoid" {
                (self.send_can_fn)(base_id, &[0u8, 0u8], ch, false);
            }
        }
    }

    /// 動作プログラム起動時用: 制御実行状態を有効化 (パラメータ送信中以外)
    pub fn resume_control_if_ready(&self) {
        let mut g = self.inner.lock().unwrap();
        if !g.is_sending_params {
            g.emergency_stopped = false;
            g.is_running = true;
            for st in g.robomas_states.values_mut() {
                st.force_stop = false;
            }
        }
    }

    /// 既に制御実行状態 (system_status == 1) または起動トリガ送信済みのMDDへ生存維持用の目標値フレーム(v2拡張ID)を送出
    fn send_keepalive_to_confirmed_mdds(&self) {
        let frames: Vec<(u32, [u8; 8], String)> = {
            let g = self.inner.lock().unwrap();
            let mut list = Vec::new();
            for m in &g.config.modules {
                if m.module_type != "mdd" {
                    continue;
                }
                let Some(nid) = parse_mdd_node_id(&m.base_id) else {
                    continue;
                };
                let confirmed = g.mdd_param_confirmed.get(&m.name).copied().unwrap_or(false);
                let sent_trigger = g.mdd_param_sent_at.contains_key(&m.name);
                let status_one = g
                    .mdd_feedback_cache
                    .get(&m.name)
                    .map(|c| c.system_status == 1)
                    .unwrap_or(false);
                if confirmed || sent_trigger || status_one {
                    let targets = g.mdd_targets.get(&m.name).copied().unwrap_or([0.0; 4]);
                    let ch = resolve_module_channel(m).to_string();
                    let p01 = encode_f32_le_pair(targets[0], targets[1]);
                    let p23 = encode_f32_le_pair(targets[2], targets[3]);
                    list.push((mdd_can_id(nid, MDD_MSG_TARGET, 0), p01, ch.clone()));
                    list.push((mdd_can_id(nid, MDD_MSG_TARGET, 1), p23, ch));
                }
            }
            list
        };
        for (ext_id, payload, ch) in frames {
            self.send_mdd_ext(ext_id, &payload, &ch, false);
        }
    }

    /// パラメータ一括送信 ＆ 全マイコンからの完了応答を確認するまで継続送信 (Send Params & Start)
    pub async fn start_control(&self) -> Result<String, String> {
        let (session_id, has_mdd) = {
            let mut g = self.inner.lock().unwrap();
            g.send_session_id = g.send_session_id.wrapping_add(1);
            let sid = g.send_session_id;
            g.emergency_stopped = false;
            g.is_sending_params = true;
            g.is_running = false;
            g.mdd_param_sent_at.clear();
            g.mdd_param_confirmed.clear();
            g.mdd_auto_send_fail_count.clear();
            g.mdd_zero_status_count.clear();

            let mut any_mdd = false;
            let mods = g.config.modules.clone();
            for m in &mods {
                if m.module_type == "mdd" {
                    if parse_mdd_node_id(&m.base_id).is_none() {
                        g.is_sending_params = false;
                        g.is_running = false;
                        return Err(format!(
                            "MDD '{}' の Node ID ('{}') が無効です。1〜254 (例: 1) を設定してください。",
                            m.name, m.base_id
                        ));
                    }
                    any_mdd = true;
                    g.mdd_param_confirmed.insert(m.name.clone(), false);
                }
            }
            (sid, any_mdd)
        };

        if !has_mdd {
            let mut g = self.inner.lock().unwrap();
            if g.send_session_id == session_id {
                g.is_sending_params = false;
                g.is_running = true;
                for st in g.robomas_states.values_mut() {
                    st.force_stop = false;
                    st.reset_pid();
                }
            }
            return Ok("パラメータが正常に送信され、制御システムが実行状態に遷移しました。".to_string());
        }

        let mut round = 0usize;
        let mut last_log_time = Instant::now() - Duration::from_secs(10);

        loop {
            round += 1;

            let mdd_modules = {
                let g = self.inner.lock().unwrap();
                if !g.is_sending_params || g.send_session_id != session_id {
                    return Err("パラメータ送信が中断されました。".to_string());
                }
                g.config
                    .modules
                    .iter()
                    .filter(|m| m.module_type == "mdd")
                    .cloned()
                    .collect::<Vec<_>>()
            };

            if mdd_modules.is_empty() {
                break;
            }

            // 未完了のMDDモジュールに対してパラメータを送信 (v2: 拡張ID + float)
            for m in &mdd_modules {
                let Some(node_id) = parse_mdd_node_id(&m.base_id) else {
                    continue;
                };
                let mod_ch = resolve_module_channel(m);

                let is_confirmed = {
                    let g = self.inner.lock().unwrap();
                    if !g.is_sending_params || g.send_session_id != session_id {
                        return Err("パラメータ送信が中断されました。".to_string());
                    }
                    g.mdd_param_confirmed.get(&m.name).copied().unwrap_or(false)
                };

                // 完了応答(system_status == 1)を受信済みのマイコンには生存維持フレームを送りスキップ
                if is_confirmed {
                    self.send_keepalive_to_confirmed_mdds();
                    continue;
                }

                let params = m.parameters.clone().unwrap_or_default();

                // 1. M1〜M4のPIDゲイン P/I および D/出力設定の送信 (MSG=0x01, 0x02 / SUB=0..3)
                for idx in 0..4u8 {
                    let key = format!("m{}", idx + 1);
                    let mp = params.get(&key).cloned().unwrap_or_else(MotorParam::default);

                    let pi_payload = build_mdd_param_pi_payload(mp.p, mp.i);
                    self.send_mdd_ext(
                        mdd_can_id(node_id, MDD_MSG_PARAM_PI, idx),
                        &pi_payload,
                        mod_ch,
                        true,
                    );
                    tokio::time::sleep(Duration::from_millis(25)).await;

                    let d_payload = build_mdd_param_d_payload(mp.d, mp.direction, mp.max_pwm);
                    self.send_mdd_ext(
                        mdd_can_id(node_id, MDD_MSG_PARAM_D, idx),
                        &d_payload,
                        mod_ch,
                        true,
                    );
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }

                // 2. 4chの制御モード一括送信とシステム起動トリガ (MSG=0x03, enable=1)
                let mut modes = [0u8; 4];
                for idx in 0..4usize {
                    let key = format!("m{}", idx + 1);
                    let mp = params.get(&key).cloned().unwrap_or_else(MotorParam::default);
                    modes[idx] = mp.mode;
                }
                let mode_payload = build_mdd_mode_payload(modes, true);

                // 起動トリガ送信時刻を先に記録し、直後に返る status == 1 返信を確実に捕捉できるようにする
                {
                    let mut g = self.inner.lock().unwrap();
                    g.mdd_param_sent_at.insert(m.name.clone(), Instant::now());
                }

                self.send_mdd_ext(
                    mdd_can_id(node_id, MDD_MSG_MODE, 0),
                    &mode_payload,
                    mod_ch,
                    true,
                );
                tokio::time::sleep(Duration::from_millis(40)).await;

                // 起動直後のマイコンおよび他マイコンが 500ms CANタイムアウト(Err:0x01)にならないよう目標値フレームを送出
                self.send_keepalive_to_confirmed_mdds();
                tokio::time::sleep(Duration::from_millis(15)).await;
            }

            // マイコンからのステータス返信 (Base ID + 0x30, data[5] == 1) を待機・確認
            let wait_start = Instant::now();
            let mut all_confirmed = false;
            while wait_start.elapsed() < Duration::from_millis(240) {
                self.send_keepalive_to_confirmed_mdds();
                tokio::time::sleep(Duration::from_millis(20)).await;

                let (done, aborted) = {
                    let g = self.inner.lock().unwrap();
                    if !g.is_sending_params || g.send_session_id != session_id {
                        (false, true)
                    } else {
                        let all_ok = mdd_modules.iter().all(|m| {
                            g.mdd_param_confirmed.get(&m.name).copied().unwrap_or(false)
                        });
                        (all_ok, false)
                    }
                };

                if aborted {
                    return Err("パラメータ送信が中断されました。".to_string());
                }
                if done {
                    all_confirmed = true;
                    break;
                }
            }

            if all_confirmed {
                break;
            }

            // まだ応答がないマイコンがある場合は進捗をログ出力して再送信を継続
            if round == 1 || last_log_time.elapsed() >= Duration::from_millis(1500) {
                last_log_time = Instant::now();
                let (confirmed_names, pending_names) = {
                    let g = self.inner.lock().unwrap();
                    let mut ok_list = Vec::new();
                    let mut ng_list = Vec::new();
                    for m in &mdd_modules {
                        if g.mdd_param_confirmed.get(&m.name).copied().unwrap_or(false) {
                            ok_list.push(m.name.clone());
                        } else {
                            ng_list.push(m.name.clone());
                        }
                    }
                    (ok_list, ng_list)
                };
                let ok_str = if confirmed_names.is_empty() {
                    "なし".to_string()
                } else {
                    confirmed_names.join(", ")
                };
                let ng_str = pending_names.join(", ");
                let _ = self.ws_tx.send(WsEvent::BehaviorLog {
                    data: format!(
                        "[SYSTEM] パラメータ送信・応答待機中... (完了: {} / 応答待ち: {})",
                        ok_str, ng_str
                    ),
                });
            }
        }

        let confirmed_names = {
            let mut g = self.inner.lock().unwrap();
            if g.send_session_id != session_id {
                return Err("パラメータ送信が中断されました。".to_string());
            }
            g.is_running = true;
            g.is_sending_params = false;

            g.config
                .modules
                .iter()
                .filter(|m| m.module_type == "mdd")
                .map(|m| m.name.clone())
                .collect::<Vec<_>>()
        };

        // パラメータ送信完了時は、全モータ目標値を安全なゼロに初期化
        {
            let mut g = self.inner.lock().unwrap();
            let mods = g.config.modules.clone();
            for m in &mods {
                if m.module_type == "mdd" {
                    g.mdd_targets.insert(m.name.clone(), [0.0; 4]);
                } else if m.module_type == "robomas" {
                    let entry = g.robomas_states.entry(m.name.clone()).or_default();
                    entry.force_stop = false;
                    entry.target = 0.0;
                    entry.reset_pid();
                }
            }
        }

        Ok(format!(
            "全マイコン ({}) へのパラメータ一括送信が完了しました (Ready)。",
            confirmed_names.join(", ")
        ))
    }

    /// 単一のMDDに対してバックグラウンドで最新パラメータを自動再送信する
    fn spawn_auto_send_single_mdd(&self, mod_name: String) {
        let mgr = self.clone();
        std::thread::spawn(move || {
            // スレッド終了時に必ず mdd_sending_single から除去するためのガード
            struct SendingGuard {
                inner: Arc<Mutex<ManagerInner>>,
                name: String,
            }
            impl Drop for SendingGuard {
                fn drop(&mut self) {
                    if let Ok(mut g) = self.inner.lock() {
                        g.mdd_sending_single.remove(&self.name);
                    }
                }
            }
            let _guard = SendingGuard {
                inner: mgr.inner.clone(),
                name: mod_name.clone(),
            };

            let (base_id, mod_ch, params) = {
                let g = mgr.inner.lock().unwrap();
                if !g.config.auto_send_params || g.emergency_stopped || g.is_sending_params {
                    return;
                }
                let Some(m) = g
                    .config
                    .modules
                    .iter()
                    .find(|m| m.name == mod_name && m.module_type == "mdd")
                else {
                    return;
                };
                let Some(nid) = parse_mdd_node_id(&m.base_id) else {
                    return;
                };
                (
                    nid,
                    resolve_module_channel(m).to_string(),
                    m.parameters.clone().unwrap_or_default(),
                )
            };
            let node_id = base_id;

            let _ = mgr.ws_tx.send(WsEvent::BehaviorLog {
                data: format!(
                    "[AUTO-PARAM] マイコン '{}' の待機状態を検知したため、最新パラメータを自動送信します...",
                    mod_name
                ),
            });

            // 1. M1〜M4のPIDゲイン P/I および D/出力設定を送信 (MSG=0x01, 0x02)

            for idx in 0..4u8 {
                {
                    let g = mgr.inner.lock().unwrap();
                    if !g.config.auto_send_params || g.emergency_stopped || g.is_sending_params {
                        return;
                    }
                }
                let key = format!("m{}", idx + 1);
                let mp = params.get(&key).cloned().unwrap_or_else(MotorParam::default);

                let pi_payload = build_mdd_param_pi_payload(mp.p, mp.i);
                mgr.send_mdd_ext(
                    mdd_can_id(node_id, MDD_MSG_PARAM_PI, idx),
                    &pi_payload,
                    &mod_ch,
                    true,
                );
                std::thread::sleep(Duration::from_millis(25));

                let d_payload = build_mdd_param_d_payload(mp.d, mp.direction, mp.max_pwm);
                mgr.send_mdd_ext(
                    mdd_can_id(node_id, MDD_MSG_PARAM_D, idx),
                    &d_payload,
                    &mod_ch,
                    true,
                );
                std::thread::sleep(Duration::from_millis(25));
            }

            // 2. 4chの制御モード一括送信と起動トリガ (MSG=0x03, enable=1)
            let mut modes = [0u8; 4];
            for idx in 0..4usize {
                let key = format!("m{}", idx + 1);
                let mp = params.get(&key).cloned().unwrap_or_else(MotorParam::default);
                modes[idx] = mp.mode;
            }
            let mode_payload = build_mdd_mode_payload(modes, true);

            {
                let mut g = mgr.inner.lock().unwrap();
                if !g.config.auto_send_params || g.emergency_stopped || g.is_sending_params {
                    return;
                }
                g.mdd_param_sent_at.insert(mod_name.clone(), Instant::now());
            }

            mgr.send_mdd_ext(
                mdd_can_id(node_id, MDD_MSG_MODE, 0),
                &mode_payload,
                &mod_ch,
                true,
            );
            std::thread::sleep(Duration::from_millis(40));

            // 3. 起動直後のCAN受信タイムアウト防止用に初期目標値(0)を送信しつつ status == 1 を待機
            let zero_payload = [0u8; 8];
            mgr.send_mdd_ext(
                mdd_can_id(node_id, MDD_MSG_TARGET, 0),
                &zero_payload,
                &mod_ch,
                false,
            );
            mgr.send_mdd_ext(
                mdd_can_id(node_id, MDD_MSG_TARGET, 1),
                &zero_payload,
                &mod_ch,
                false,
            );

            let wait_start = Instant::now();
            let mut confirmed = false;
            while wait_start.elapsed() < Duration::from_millis(400) {
                std::thread::sleep(Duration::from_millis(20));
                {
                    let g = mgr.inner.lock().unwrap();
                    if !g.config.auto_send_params || g.emergency_stopped || g.is_sending_params {
                        return;
                    }
                    if g.mdd_param_confirmed
                        .get(&mod_name)
                        .copied()
                        .unwrap_or(false)
                    {
                        confirmed = true;
                        break;
                    }
                }
                mgr.send_mdd_ext(
                    mdd_can_id(node_id, MDD_MSG_TARGET, 0),
                    &zero_payload,
                    &mod_ch,
                    false,
                );
                mgr.send_mdd_ext(
                    mdd_can_id(node_id, MDD_MSG_TARGET, 1),
                    &zero_payload,
                    &mod_ch,
                    false,
                );
            }

            if confirmed {
                let mut g = mgr.inner.lock().unwrap();
                g.mdd_auto_send_fail_count.insert(mod_name.clone(), 0);
                if !g.emergency_stopped {
                    g.is_running = true;
                }
                drop(g);
                let _ = mgr.ws_tx.send(WsEvent::BehaviorLog {
                    data: format!(
                        "[AUTO-PARAM] マイコン '{}' へのパラメータ自動送信が完了しました (Ready)。",
                        mod_name
                    ),
                });
            } else {
                let fail_cnt = {
                    let mut g = mgr.inner.lock().unwrap();
                    let cnt = g
                        .mdd_auto_send_fail_count
                        .entry(mod_name.clone())
                        .or_insert(0);
                    *cnt = (*cnt + 1).min(4);
                    *cnt
                };
                if fail_cnt == 1 || fail_cnt == 4 {
                    let _ = mgr.ws_tx.send(WsEvent::BehaviorLog {
                        data: format!(
                            "[AUTO-PARAM] マイコン '{}' の起動応答がタイムアウトしました (連続失敗: {})。再試行します。",
                            mod_name, fail_cnt
                        ),
                    });
                }
            }
        });
    }

    pub fn handle_can_rx(&self, frame: &CanFrameEvent) {
        if frame.direction != "RX" {
            return;
        }
        let can_id = frame.id;
        let data = &frame.data;

        let mut events_to_send = Vec::new();
        let mut auto_send_targets = Vec::new();

        {
            let mut g = self.inner.lock().unwrap();
            let mods: Vec<(String, u8, String)> = g
                .config
                .modules
                .iter()
                .filter(|m| m.module_type == "mdd")
                .filter_map(|m| {
                    parse_mdd_node_id(&m.base_id)
                        .map(|nid| (m.name.clone(), nid, resolve_module_channel(m).to_string()))
                })
                .collect();

            for (mod_name, node_id, mod_ch) in mods {
                if !frame.is_extended || !channel_matches(&mod_ch, &frame.channel) {
                    continue;
                }
                if ((can_id >> 24) & 0x1F) != MDD_CAN_PREFIX
                    || (((can_id >> 16) & 0xFF) as u8) != node_id
                {
                    continue;
                }
                let msg_type = ((can_id >> 8) & 0xFF) as u8;
                let sub_id = (can_id & 0xFF) as u8;
                if msg_type == MDD_MSG_STATUS && sub_id == 0 {
                    if data.len() < 7 {
                        continue;
                    }
                    let status_byte = data[5];
                    let error_code = data[4];
                    let packed_modes = data[6];
                    let is_running = g.is_running;
                    let is_sending = g.is_sending_params;

                    let mut reset_detected = false;
                    if let Some(cache) = g.mdd_feedback_cache.get_mut(&mod_name) {
                        cache.limit_switches = [
                            data[0] != 0,
                            data[1] != 0,
                            data[2] != 0,
                            data[3] != 0,
                        ];
                        cache.error_code = error_code;
                        cache.system_status = status_byte;
                        cache.modes = [
                            packed_modes & 0x03,
                            (packed_modes >> 2) & 0x03,
                            (packed_modes >> 4) & 0x03,
                            (packed_modes >> 6) & 0x03,
                        ];
                    }

                    if status_byte == 1 {
                        g.mdd_zero_status_count.insert(mod_name.clone(), 0);
                        g.mdd_auto_send_fail_count.insert(mod_name.clone(), 0);
                        // パラメータ送信トリガ以降の status == 1 応答をもって設定完了と判定
                        if g.mdd_param_sent_at.contains_key(&mod_name)
                            || is_sending
                            || g.mdd_sending_single.contains(&mod_name)
                        {
                            g.mdd_param_confirmed.insert(mod_name.clone(), true);
                        }
                    } else {
                        // 待機状態 (status == 0)
                        let zero_cnt = g.mdd_zero_status_count.entry(mod_name.clone()).or_insert(0);
                        *zero_cnt += 1;
                        let count = *zero_cnt;

                        // パラメータ送信中にインフライトで届いた古い status == 0 フレームで
                        // mdd_param_sent_at を消去してしまうと以降の status == 1 を認識できなくなるため保持する
                        if is_sending {
                            if let Some(&sent_at) = g.mdd_param_sent_at.get(&mod_name) {
                                if sent_at.elapsed() >= Duration::from_millis(300) {
                                    g.mdd_param_confirmed.insert(mod_name.clone(), false);
                                }
                            }
                        } else if g.config.auto_send_params && !g.emergency_stopped {
                            // 自動送信モードON時は個別MDDごとに再送信を判定し、他の稼働中MDDは止めない
                            if !g.mdd_sending_single.contains(&mod_name) && count >= 3 {
                                let grace_ok = g
                                    .mdd_param_sent_at
                                    .get(&mod_name)
                                    .map(|t| t.elapsed() >= Duration::from_millis(1000))
                                    .unwrap_or(true);
                                let fail_cnt = g
                                    .mdd_auto_send_fail_count
                                    .get(&mod_name)
                                    .copied()
                                    .unwrap_or(0);
                                let backoff_ms = if fail_cnt == 0 {
                                    0u64
                                } else {
                                    (500u64 * (1u64 << (fail_cnt - 1))).min(3000)
                                };
                                let cooldown_ok = g
                                    .mdd_auto_send_last_attempt
                                    .get(&mod_name)
                                    .map(|t| t.elapsed() >= Duration::from_millis(backoff_ms))
                                    .unwrap_or(true);

                                if grace_ok && cooldown_ok {
                                    g.mdd_targets.insert(mod_name.clone(), [0.0; 4]);
                                    g.mdd_param_confirmed.insert(mod_name.clone(), false);
                                    g.mdd_sending_single.insert(mod_name.clone());
                                    g.mdd_auto_send_last_attempt
                                        .insert(mod_name.clone(), Instant::now());
                                    auto_send_targets.push(mod_name.clone());
                                }
                            }
                        } else {
                            // パラメータ送信直後の過渡期（1.5秒以内）はリセット誤判定を抑制
                            let sent_at = g.mdd_param_sent_at.get(&mod_name).copied();
                            let in_grace_period = sent_at
                                .map(|t| t.elapsed() < Duration::from_millis(1500))
                                .unwrap_or(false);

                            // 単発ノイズによる誤検知を防ぐため、10回連続(約100ms)かつ猶予期間外のみリセットと判定
                            if !in_grace_period && count >= 10 {
                                let was_confirmed = g
                                    .mdd_param_confirmed
                                    .insert(mod_name.clone(), false)
                                    .unwrap_or(false);
                                if is_running && was_confirmed {
                                    reset_detected = true;
                                }
                            }
                        }
                    }

                    if reset_detected {
                        g.is_running = false;
                        let err_desc = match error_code {
                            0x00 => "正常待機 (0x00)".to_string(),
                            0x01 => "初期化タイムアウト (0x01: INIT_TIMEOUT)".to_string(),
                            0x02 => "CAN受信途絶タイムアウト (0x02: CAN_RX_TIMEOUT)".to_string(),
                            0x04 => "CAN送信失敗 (0x04: CAN_TX_FAIL)".to_string(),
                            other => format!("エラーコード (0x{:02X})", other),
                        };
                        events_to_send.push(WsEvent::BehaviorLog {
                            data: format!(
                                "[WARN] マイコン '{}' の待機状態へのリセットを検知しました (エラー要因: {})。PC側の制御フラグを安全にリセットしました。",
                                mod_name, err_desc
                            ),
                        });
                    }

                    if let Some(mut cache) = g.mdd_feedback_cache.get(&mod_name).cloned() {
                        cache.targets = g.mdd_targets.get(&mod_name).copied().unwrap_or([0.0; 4]);
                        events_to_send.push(WsEvent::MddFeedback {
                            name: mod_name.clone(),
                            data: cache,
                        });
                    }
                } else if msg_type == MDD_MSG_DEG && sub_id <= 1 {
                    if data.len() < 8 {
                        continue;
                    }
                    let ch0 = (sub_id as usize) * 2;
                    if let Some(cache) = g.mdd_feedback_cache.get_mut(&mod_name) {
                        cache.angles[ch0] = decode_f32_le(&data[0..4]);
                        cache.angles[ch0 + 1] = decode_f32_le(&data[4..8]);
                    }
                    if let Some(mut cache) = g.mdd_feedback_cache.get(&mod_name).cloned() {
                        cache.targets = g.mdd_targets.get(&mod_name).copied().unwrap_or([0.0; 4]);
                        events_to_send.push(WsEvent::MddFeedback {
                            name: mod_name.clone(),
                            data: cache,
                        });
                    }
                } else if msg_type == MDD_MSG_RPS && sub_id <= 1 {
                    if data.len() < 8 {
                        continue;
                    }
                    let ch0 = (sub_id as usize) * 2;
                    if let Some(cache) = g.mdd_feedback_cache.get_mut(&mod_name) {
                        cache.speeds[ch0] = decode_f32_le(&data[0..4]);
                        cache.speeds[ch0 + 1] = decode_f32_le(&data[4..8]);
                    }
                    if let Some(mut cache) = g.mdd_feedback_cache.get(&mod_name).cloned() {
                        cache.targets = g.mdd_targets.get(&mod_name).copied().unwrap_or([0.0; 4]);
                        events_to_send.push(WsEvent::MddFeedback {
                            name: mod_name.clone(),
                            data: cache,
                        });
                    }
                }
            }

            // RoboMaster モーターのフィードバック受信処理 (M3508/M2006: 0x201..0x208, GM6020: 0x205..0x20B)
            let rm_mods: Vec<(String, String, u16, String)> = g
                .config
                .modules
                .iter()
                .filter(|m| m.module_type == "robomas")
                .filter_map(|m| {
                    let model = m
                        .robomas
                        .as_ref()
                        .map(|p| p.motor_model.as_str())
                        .unwrap_or("m3508")
                        .to_string();
                    parse_robomas_motor_id(&m.base_id, &model).map(|mid| {
                        let (_, _, rx_id) = robomas_can_ids(&model, mid);
                        (
                            m.name.clone(),
                            model,
                            rx_id,
                            resolve_module_channel(m).to_string(),
                        )
                    })
                })
                .collect();

            for (mod_name, model, rx_id, mod_ch) in rm_mods {
                if can_id != (rx_id as u32) || !channel_matches(&mod_ch, &frame.channel) {
                    continue;
                }
                if data.len() < 6 {
                    continue;
                }
                let raw_angle = ((data[0] as u16) << 8) | (data[1] as u16);
                let speed_rpm = i16::from_be_bytes([data[2], data[3]]);
                let torque_current = i16::from_be_bytes([data[4], data[5]]);
                let temperature = if data.len() > 6 { data[6] } else { 0 };

                let st = g.robomas_states.entry(mod_name.clone()).or_default();
                if !st.angle_initialized {
                    st.angle_initialized = true;
                    st.last_raw_angle = raw_angle;
                    st.total_counts = 0;
                } else {
                    let mut diff = raw_angle as i32 - st.last_raw_angle as i32;
                    if diff > 4096 {
                        diff -= 8192;
                    } else if diff < -4096 {
                        diff += 8192;
                    }
                    st.total_counts += diff as i64;
                    st.last_raw_angle = raw_angle;
                }

                let single_angle_deg = (raw_angle as f64) * 360.0 / 8192.0;
                let angle_deg = (st.total_counts as f64) * 360.0 / 8192.0;
                let current_a = match model.as_str() {
                    "m3508" => (torque_current as f64) * 20.0 / 16384.0,
                    "m2006" => (torque_current as f64) * 10.0 / 16384.0,
                    "gm6020" => (torque_current as f64) * 1.62 / 16384.0,
                    _ => (torque_current as f64) * 20.0 / 16384.0,
                };

                st.feedback.raw_angle = raw_angle;
                st.feedback.single_angle_deg = single_angle_deg;
                st.feedback.angle_deg = angle_deg;
                st.feedback.speed_rpm = speed_rpm;
                st.feedback.torque_current = torque_current;
                st.feedback.current_a = current_a;
                st.feedback.temperature = temperature;

                events_to_send.push(WsEvent::RobomasFeedback {
                    name: mod_name,
                    data: st.feedback.clone(),
                });
            }
        }

        // VESC 拡張29bitフレームのフィードバック受信処理 (Status 1 / 4 / 5)
        if frame.is_extended {
            let cmd_id = frame.id >> 8;
            let vesc_id = (frame.id & 0xFF) as u8;
            let vesc_matches: Vec<(String, VescParam)> = {
                let g = self.inner.lock().unwrap();
                g.config
                    .modules
                    .iter()
                    .filter(|m| m.module_type == "vesc" && channel_matches(resolve_module_channel(m), &frame.channel))
                    .filter_map(|m| {
                        parse_vesc_id(&m.base_id).and_then(|vid| {
                            if vid == vesc_id {
                                Some((m.name.clone(), m.vesc.clone().unwrap_or_default()))
                            } else {
                                None
                            }
                        })
                    })
                    .collect()
            };

            if !vesc_matches.is_empty() {
                let mut g = self.inner.lock().unwrap();
                for (mod_name, param) in vesc_matches {
                    let st = g.vesc_states.entry(mod_name.clone()).or_default();
                    let pole_pairs = param.pole_pairs.max(1) as f64;
                    let gear_ratio = if param.gear_ratio.abs() > 1e-6 {
                        param.gear_ratio
                    } else {
                        1.0
                    };
                    let mut updated = false;

                    if cmd_id == VESC_STATUS_1 && frame.data.len() >= 8 {
                        let erpm = i32::from_be_bytes([frame.data[0], frame.data[1], frame.data[2], frame.data[3]]);
                        let curr_x10 = i16::from_be_bytes([frame.data[4], frame.data[5]]);
                        let duty_x1000 = i16::from_be_bytes([frame.data[6], frame.data[7]]);
                        let motor_rpm = (erpm as f64) / pole_pairs;
                        let output_rpm = motor_rpm / gear_ratio;
                        st.feedback.erpm = erpm;
                        st.feedback.motor_rpm = motor_rpm;
                        st.feedback.output_rpm = output_rpm;
                        st.feedback.current_a = (curr_x10 as f64) / 10.0;
                        st.feedback.duty_percent = (duty_x1000 as f64) / 10.0;
                        updated = true;
                    } else if cmd_id == VESC_STATUS_4 && frame.data.len() >= 8 {
                        let t_fet = i16::from_be_bytes([frame.data[0], frame.data[1]]);
                        let t_mot = i16::from_be_bytes([frame.data[2], frame.data[3]]);
                        let c_in = i16::from_be_bytes([frame.data[4], frame.data[5]]);
                        let pid_pos = i16::from_be_bytes([frame.data[6], frame.data[7]]);
                        let angle_deg = (pid_pos as f64) / 50.0;
                        if let Some(prev) = st.prev_raw_angle {
                            let mut diff = angle_deg - prev;
                            if diff > 180.0 {
                                diff -= 360.0;
                            } else if diff < -180.0 {
                                diff += 360.0;
                            }
                            st.total_elec_angle += diff;
                        }
                        st.prev_raw_angle = Some(angle_deg);

                        let rel_elec = st.total_elec_angle - st.elec_angle_offset;
                        let motor_angle_deg = rel_elec / pole_pairs;
                        let output_angle_deg = motor_angle_deg / gear_ratio;

                        st.feedback.temp_fet = (t_fet as f64) / 10.0;
                        st.feedback.temp_motor = (t_mot as f64) / 10.0;
                        st.feedback.current_in_a = (c_in as f64) / 10.0;
                        st.feedback.raw_angle_deg = angle_deg;
                        st.feedback.motor_angle_deg = motor_angle_deg;
                        st.feedback.angle_deg = output_angle_deg;
                        updated = true;
                    } else if cmd_id == VESC_STATUS_5 && frame.data.len() >= 6 {
                        let tacho = i32::from_be_bytes([frame.data[0], frame.data[1], frame.data[2], frame.data[3]]);
                        let vin_x10 = i16::from_be_bytes([frame.data[4], frame.data[5]]);
                        st.feedback.tacho = tacho;
                        st.feedback.vin = (vin_x10 as f64) / 10.0;
                        updated = true;
                    }

                    if updated {
                        events_to_send.push(WsEvent::VescFeedback {
                            name: mod_name,
                            data: st.feedback.clone(),
                        });
                    }
                }
            }

                // RobStride フィードバック処理 (拡張フレーム、通信種別2)
                if frame.is_extended && data.len() >= 8 {
                    let comm_type = (can_id >> 24) & 0x1F;
                    if comm_type == 2 {
                        let mut g = self.inner.lock().unwrap();
                        let rx_motor_id = ((can_id >> 8) & 0xFF) as u8;
                        let fault = ((can_id >> 16) & 0x3F) as u8;
                        let mode_state = ((can_id >> 22) & 0x03) as u8;
                        let rs_mods: Vec<(String, String)> = g
                            .config
                            .modules
                            .iter()
                            .filter(|m| {
                                m.module_type == "robostride"
                                    && parse_robostride_motor_id(&m.base_id) == Some(rx_motor_id)
                            })
                            .map(|m| {
                                let model = m
                                    .robostride
                                    .as_ref()
                                    .map(|r| r.motor_model.clone())
                                    .unwrap_or_else(|| "rs01".to_string());
                                (m.name.clone(), model)
                            })
                            .collect();

                        for (mod_name, model) in rs_mods {
                            let (v_max, t_max, _) = robostride_limits(&model);
                            let pos_u16 = u16::from_be_bytes([data[0], data[1]]);
                            let vel_u16 = u16::from_be_bytes([data[2], data[3]]);
                            let trq_u16 = u16::from_be_bytes([data[4], data[5]]);
                            let tmp_u16 = u16::from_be_bytes([data[6], data[7]]);

                            let pos_rad = rs_u16_to_float(
                                pos_u16,
                                -4.0 * std::f64::consts::PI,
                                4.0 * std::f64::consts::PI,
                            );
                            let st = g.robostride_states.entry(mod_name.clone()).or_default();
                            st.feedback.position_rad = pos_rad;
                            st.feedback.position_deg = pos_rad.to_degrees();
                            st.feedback.velocity_rad_s = rs_u16_to_float(vel_u16, -v_max, v_max);
                            st.feedback.torque_nm = rs_u16_to_float(trq_u16, -t_max, t_max);
                            st.feedback.temperature = (tmp_u16 as f64) / 10.0;
                            st.feedback.fault = fault;
                            st.feedback.mode_state = mode_state;
                            st.feedback.online = true;

                            events_to_send.push(WsEvent::RobStrideFeedback {
                                name: mod_name,
                                data: st.feedback.clone(),
                            });
                        }
                    }
                }
            }

        for ev in events_to_send {
            let _ = self.ws_tx.send(ev);
        }
        for mod_name in auto_send_targets {
            self.spawn_auto_send_single_mdd(mod_name);
        }
    }

    fn spawn_control_loop(&self) {
        let inner = self.inner.clone();
        let send_can_fn = self.send_can_fn.clone();
        let send_ext_can_fn = self.send_ext_can_fn.clone();
        let send_ext_can_ex_fn = self.send_ext_can_ex_fn.clone();

        std::thread::spawn(move || {
            #[cfg(target_os = "windows")]
            unsafe {
                timeBeginPeriod(1);
            }

            loop {
                let loop_start = Instant::now();

                let (frames_to_send, ext_frames_to_send, rate_hz) = {
                    let mut g = inner.lock().unwrap();
                    let hz = if g.config.control_rate_hz > 0 {
                        g.config.control_rate_hz
                    } else {
                        100
                    };

                    if g.is_sending_params {
                        (Vec::new(), Vec::new(), hz)
                    } else {
                        let is_running = g.is_running;
                        let modules = g.config.modules.clone();
                        let mut frames: Vec<(u16, Vec<u8>, String)> = Vec::new();
                        let mut ext_frames: Vec<(u32, Vec<u8>, String)> = Vec::new();
                        // RoboMaster 用フレーム合成マップ: (channel, tx_can_id) -> ([i16; 4], 送信要否)
                        let mut rm_groups: HashMap<(String, u16), ([i16; 4], bool)> = HashMap::new();

                        for m in &modules {
                            let mod_ch = resolve_module_channel(m).to_string();
                            if m.module_type == "mdd" {
                                if g.mdd_sending_single.contains(&m.name) {
                                    continue;
                                }
                                let targets =
                                    g.mdd_targets.get(&m.name).copied().unwrap_or([0.0; 4]);
                                let any_non_zero = targets.iter().any(|&t| t.abs() > 0.001);
                                if !is_running && !any_non_zero {
                                    continue;
                                }
                                let Some(nid) = parse_mdd_node_id(&m.base_id) else {
                                    continue;
                                };
                                let p01 = encode_f32_le_pair(targets[0], targets[1]);
                                let p23 = encode_f32_le_pair(targets[2], targets[3]);
                                ext_frames.push((
                                    mdd_can_id(nid, MDD_MSG_TARGET, 0),
                                    p01.to_vec(),
                                    mod_ch.clone(),
                                ));
                                ext_frames.push((
                                    mdd_can_id(nid, MDD_MSG_TARGET, 1),
                                    p23.to_vec(),
                                    mod_ch,
                                ));
                                continue;
                            }
                            if m.module_type == "robomas" {
                                let param = m.robomas.clone().unwrap_or_default();
                                let Some(mid) =
                                    parse_robomas_motor_id(&m.base_id, &param.motor_model)
                                else {
                                    continue;
                                };
                                let (tx_id, slot, _) = robomas_can_ids(&param.motor_model, mid);
                                let st = g.robomas_states.entry(m.name.clone()).or_default();
                                let eff_mode = st
                                    .mode_override
                                    .as_deref()
                                    .unwrap_or(param.control_mode.as_str());
                                let active_manual = !st.force_stop
                                    && (st.target.abs() > 0.0001
                                        || st.current_duty.abs() > 0.0001
                                        || (eff_mode == "position_pid"
                                            && st.feedback.angle_deg.abs() > 0.5));
                                let should_send = is_running || active_manual;
                                let out_i16 = if should_send {
                                    compute_robomas_output(&param, st, loop_start)
                                } else {
                                    st.feedback.output_cmd = 0;
                                    0
                                };
                                let entry = rm_groups
                                    .entry((mod_ch, tx_id))
                                    .or_insert(([0i16; 4], false));
                                entry.0[slot] = out_i16;
                                if should_send {
                                    entry.1 = true;
                                }
                                continue;
                            }

                            if m.module_type == "vesc" {
                                let param = m.vesc.clone().unwrap_or_default();
                                let Some(vid) = parse_vesc_id(&m.base_id) else {
                                    continue;
                                };
                                let st = g.vesc_states.entry(m.name.clone()).or_default();
                                let eff_mode = st
                                    .mode_override
                                    .as_deref()
                                    .unwrap_or(param.control_mode.as_str());
                                let active_manual = !st.force_stop
                                    && (st.target.abs() > 0.0001
                                        || st.current_duty.abs() > 0.0001
                                        || (eff_mode == "position_pid"
                                            && st.feedback.angle_deg.abs() > 0.5));
                                if is_running || active_manual {
                                    let (cmd_id, raw_val) =
                                        compute_vesc_output(&param, st, loop_start);
                                    let arb_id = (cmd_id << 8) | (vid as u32);
                                    let data = raw_val.to_be_bytes();
                                    if let Some(ref ext_fn) = *send_ext_can_fn.lock().unwrap() {
                                        ext_fn(arb_id, &data);
                                    }
                                } else {
                                    st.feedback.output_cmd = 0.0;
                                }
                                continue;
                            }

                            let Some(base_id) = parse_hex_id(&m.base_id) else {
                                continue;
                            };
                            match m.module_type.as_str() {
                                "mdd" => {
                                    if g.mdd_sending_single.contains(&m.name) {
                                        continue;
                                    }
                                    let targets =
                                        g.mdd_targets.get(&m.name).copied().unwrap_or([0.0; 4]);
                                    let any_non_zero = targets.iter().any(|&t| t.abs() > 0.001);
                                    // 制御実行中 (is_running) または 手動で目標値が指示されている場合は送信を継続
                                    if !is_running && !any_non_zero {
                                        continue;
                                    }
                                    let Some(nid) = parse_mdd_node_id(&m.base_id) else {
                                        continue;
                                    };
                                    let p01 = encode_f32_le_pair(targets[0], targets[1]);
                                    let p23 = encode_f32_le_pair(targets[2], targets[3]);
                                    ext_frames.push((
                                        mdd_can_id(nid, MDD_MSG_TARGET, 0),
                                        p01.to_vec(),
                                        mod_ch.clone(),
                                    ));
                                    ext_frames.push((
                                        mdd_can_id(nid, MDD_MSG_TARGET, 1),
                                        p23.to_vec(),
                                        mod_ch,
                                    ));
                                }
                                "servo" => {
                                    let angles =
                                        g.servo_angles.get(&m.name).copied().unwrap_or([90; 6]);
                                    frames.push((base_id, angles.to_vec(), mod_ch));
                                }
                                "solenoid" => {
                                    let valves = g
                                        .solenoid_valves
                                        .get(&m.name)
                                        .copied()
                                        .unwrap_or([false; 12]);
                                    let mut byte0 = 0u8;
                                    let mut byte1 = 0u8;
                                    for i in 0..12 {
                                        if valves[i] {
                                            if i < 8 {
                                                byte0 |= 1 << i;
                                            } else {
                                                byte1 |= 1 << (i - 8);
                                            }
                                        }
                                    }
                                    frames.push((base_id, vec![byte0, byte1], mod_ch));
                                }
                                _ => {}
                            }
                        }

                        for ((ch, tx_id), (slots, should_send)) in rm_groups {
                            if !should_send {
                                continue;
                            }
                            let mut payload = Vec::with_capacity(8);
                            for val in slots {
                                payload.extend_from_slice(&val.to_be_bytes());
                            }
                            frames.push((tx_id, payload, ch));
                        }

                        (frames, ext_frames, hz)
                    }
                };

                for (id, payload, ch) in frames_to_send {
                    (send_can_fn)(id, &payload, &ch, false);
                }
                for (ext_id, payload, ch) in ext_frames_to_send {
                    if let Some(ref f) = *send_ext_can_ex_fn.lock().unwrap() {
                        f(ext_id, &payload, &ch, false);
                    } else if let Some(ref f) = *send_ext_can_fn.lock().unwrap() {
                        f(ext_id, &payload);
                    }
                }

                let target_period =
                    Duration::from_micros((1_000_000.0 / rate_hz as f64).round() as u64);
                let elapsed = loop_start.elapsed();
                if elapsed < target_period {
                    let sleep_dur = target_period - elapsed;
                    if sleep_dur >= Duration::from_millis(1) {
                        std::thread::sleep(sleep_dur);
                    } else {
                        std::thread::yield_now();
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_robomas_id_and_can_mapping() {
        assert_eq!(parse_robomas_motor_id("1", "m3508"), Some(1));
        assert_eq!(parse_robomas_motor_id("0x203", "m3508"), Some(3));
        assert_eq!(parse_robomas_motor_id("5", "gm6020"), Some(5));
        assert_eq!(parse_robomas_motor_id("8", "gm6020"), None);

        assert_eq!(robomas_can_ids("m3508", 1), (0x200, 0, 0x201));
        assert_eq!(robomas_can_ids("m3508", 5), (0x1FF, 0, 0x205));
        assert_eq!(robomas_can_ids("gm6020", 1), (0x1FF, 0, 0x205));
        assert_eq!(robomas_can_ids("gm6020", 5), (0x2FF, 0, 0x209));
    }

    #[test]
    fn test_robomas_tx_frame_aggregation_and_rx_decode() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_robomas_cfg.json");
        let cfg = ModulesConfigFile {
            control_rate_hz: 100,
            auto_send_params: false,
            modules: vec![
                ModuleConfig {
                    name: "RM1".to_string(),
                    module_type: "robomas".to_string(),
                    base_id: "1".to_string(),
                    can_channel: Some("can1".to_string()),
                    description: String::new(),
                    parameters: None,
                    robomas: Some(RobomasParam {
                        motor_model: "m3508".to_string(),
                        control_mode: "current".to_string(),
                        ..Default::default()
                    }),
                    robostride: None,
                    vesc: None,
                },
                ModuleConfig {
                    name: "RM2".to_string(),
                    module_type: "robomas".to_string(),
                    base_id: "2".to_string(),
                    can_channel: Some("can1".to_string()),
                    description: String::new(),
                    parameters: None,
                    robomas: Some(RobomasParam {
                        motor_model: "m2006".to_string(),
                        control_mode: "speed_pid".to_string(),
                        vel_kp: 10.0,
                        vel_ki: 0.0,
                        vel_kd: 0.0,
                        ..Default::default()
                    }),
                    robostride: None,
                    vesc: None,
                },
            ],
        };
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_frames: Arc<Mutex<Vec<(u16, Vec<u8>, String)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_frames.clone();
        let (ws_tx, _) = broadcast::channel(16);

        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(move |id, data, ch, _| {
                sent_clone
                    .lock()
                    .unwrap()
                    .push((id, data.to_vec(), ch.to_string()));
            }),
            ws_tx,
        );

        // フィードバックRXのデコード確認 (ID 2 = 0x202, 角度=4096, 速度=100rpm, 電流=1638, 温度=35℃)
        mm.handle_can_rx(&CanFrameEvent {
            direction: "RX".to_string(),
            channel: "can1".to_string(),
            id: 0x202,
            is_extended: false,
            dlc: 8,
            data: vec![0x10, 0x00, 0x00, 0x64, 0x06, 0x66, 35, 0],
        });

        // RM1に電流8192 (0x2000)、RM2に速度PID目標200rpm (偏差100 * Kp10 = 1000 = 0x03E8)
        mm.set_robomas_command("RM1", 8192.0, Some("current"));
        mm.set_robomas_command("RM2", 200.0, Some("speed_pid"));

        // 制御ループが数周期回るのを待つ
        std::thread::sleep(Duration::from_millis(50));

        let captured = sent_frames.lock().unwrap().clone();
        let _ = std::fs::remove_file(&tmp_cfg);

        // 0x200 フレームが can1 宛てに、スロット0=0x2000 (8192), スロット1=0x03E8 (1000) で送信されているはず
        let matched = captured.iter().find(|(id, data, ch)| {
            *id == 0x200
                && ch == "can1"
                && data.len() == 8
                && data[0] == 0x20
                && data[1] == 0x00
                && data[2] == 0x03
                && data[3] == 0xE8
        });
        assert!(matched.is_some(), "captured frames: {:?}", captured);
    }

    fn make_test_mdd_config(auto_send: bool, modules: Vec<(&str, &str, f64, u8)>) -> ModulesConfigFile {
        ModulesConfigFile {
            control_rate_hz: 100,
            auto_send_params: auto_send,
            modules: modules
                .into_iter()
                .map(|(name, base_id, p, mode)| {
                    let mut params = HashMap::new();
                    for i in 1..=4 {
                        params.insert(
                            format!("m{}", i),
                            MotorParam {
                                p,
                                i: 0.0,
                                d: 0.0,
                                diameter: 100.0,
                                direction: 1,
                                mode,
                                max_pwm: 99,
                            },
                        );
                    }
                    ModuleConfig {
                        name: name.to_string(),
                        module_type: "mdd".to_string(),
                        base_id: base_id.to_string(),
                        can_channel: Some("can1".to_string()),
                        description: String::new(),
                        parameters: Some(params),
                        robomas: None,
                        robostride: None,
                        vesc: None,
                    }
                })
                .collect(),
        }
    }

    fn send_mdd_status(mm: &ModuleManager, node_id: u8, status: u8) {
        mm.handle_can_rx(&CanFrameEvent {
            direction: "RX".to_string(),
            channel: "can1".to_string(),
            id: mdd_can_id(node_id, MDD_MSG_STATUS, 0),
            is_extended: true,
            dlc: 8,
            data: vec![0, 0, 0, 0, 0, status, 0, 0],
        });
    }

    #[test]
    fn test_mdd_v2_id_and_payload_helpers() {
        assert_eq!(parse_mdd_node_id("1"), Some(1));
        assert_eq!(parse_mdd_node_id("0x02"), Some(2));
        assert_eq!(parse_mdd_node_id("0x1E030000"), Some(3));
        assert_eq!(parse_mdd_node_id("0"), None);
        assert_eq!(parse_mdd_node_id("255"), None);
        assert_eq!(mdd_can_id(1, MDD_MSG_PARAM_PI, 0), 0x1E010100);
        assert_eq!(mdd_can_id(2, MDD_MSG_TARGET, 1), 0x1E021001);

        let pi = build_mdd_param_pi_payload(12.5, 0.25);
        assert!((decode_f32_le(&pi[0..4]) - 12.5).abs() < 1e-5);
        assert!((decode_f32_le(&pi[4..8]) - 0.25).abs() < 1e-5);

        let cmd = build_mdd_command_payload(MDD_CMD_ENC_RESET, 0x05, 90.0);
        assert_eq!(cmd[0], MDD_CMD_ENC_RESET);
        assert_eq!(cmd[1], 0x05);
        assert!((decode_f32_le(&cmd[2..6]) - 90.0).abs() < 1e-5);
    }

    #[test]
    fn test_mdd_auto_send_on_initial_boot() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_mdd_auto_boot.json");
        let cfg = make_test_mdd_config(true, vec![("MDD1", "1", 12.5, 1)]);
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_ext: Arc<Mutex<Vec<(u32, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_ext.clone();
        let (ws_tx, _) = broadcast::channel(32);
        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(|_, _, _, _| {}),
            ws_tx,
        );
        mm.set_ext_can_ex_sender(Arc::new(move |id, data, _, _| {
            sent_clone.lock().unwrap().push((id, data.to_vec()));
        }));

        // 初回接続時の status=0 を3回受信すると自動送信が発火する
        for _ in 0..3 {
            send_mdd_status(&mm, 1, 0);
        }
        std::thread::sleep(Duration::from_millis(350));
        // 起動応答 status=1 を返す
        send_mdd_status(&mm, 1, 1);
        std::thread::sleep(Duration::from_millis(80));

        let captured = sent_ext.lock().unwrap().clone();
        let is_running = mm.inner.lock().unwrap().is_running;
        let _ = std::fs::remove_file(&tmp_cfg);

        assert!(captured.iter().any(|(id, _)| *id == mdd_can_id(1, MDD_MSG_PARAM_PI, 0)), "P/Iフレーム未送信: {:?}", captured);
        assert!(captured.iter().any(|(id, _)| *id == mdd_can_id(1, MDD_MSG_PARAM_D, 3)), "M4 Dフレーム未送信: {:?}", captured);
        assert!(captured.iter().any(|(id, d)| *id == mdd_can_id(1, MDD_MSG_MODE, 0) && &d[0..5] == &[1, 1, 1, 1, 1]), "モードフレーム不一致: {:?}", captured);
        assert!(captured.iter().any(|(id, _)| *id == mdd_can_id(1, MDD_MSG_TARGET, 0)), "初期目標値0フレーム未送信: {:?}", captured);
        assert!(is_running, "status=1受信後にis_runningになっていない");
    }

    #[test]
    fn test_mdd_auto_send_uses_updated_gui_params_on_reset() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_mdd_auto_updated.json");
        let cfg = make_test_mdd_config(true, vec![("MDD1", "1", 5.0, 0)]);
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_ext: Arc<Mutex<Vec<(u32, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_ext.clone();
        let (ws_tx, _) = broadcast::channel(32);
        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(|_, _, _, _| {}),
            ws_tx,
        );
        mm.set_ext_can_ex_sender(Arc::new(move |id, data, _, _| {
            sent_clone.lock().unwrap().push((id, data.to_vec()));
        }));

        // 稼働中状態を模擬
        send_mdd_status(&mm, 1, 1);
        // GUIでPゲインを 8.5、モードを 2 に更新
        let updated = make_test_mdd_config(true, vec![("MDD1", "1", 8.5, 2)]);
        mm.update_config(updated).unwrap();
        sent_ext.lock().unwrap().clear();

        // リセット検知 (status=0 を3回)
        for _ in 0..3 {
            send_mdd_status(&mm, 1, 0);
        }
        std::thread::sleep(Duration::from_millis(350));
        send_mdd_status(&mm, 1, 1);
        std::thread::sleep(Duration::from_millis(50));

        let captured = sent_ext.lock().unwrap().clone();
        let _ = std::fs::remove_file(&tmp_cfg);

        let expected_p = (8.5f32).to_le_bytes();
        let pid_ok = captured.iter().any(|(id, d)| *id == mdd_can_id(1, MDD_MSG_PARAM_PI, 0) && d.len() == 8 && d[0..4] == expected_p);
        let mode_ok = captured.iter().any(|(id, d)| *id == mdd_can_id(1, MDD_MSG_MODE, 0) && &d[0..5] == &[2, 2, 2, 2, 1]);
        assert!(pid_ok, "更新後のPゲインが再送信されていない: {:?}", captured);
        assert!(mode_ok, "更新後のモードが再送信されていない: {:?}", captured);
    }

    #[test]
    fn test_mdd_auto_send_isolates_single_reset_in_multi_mdd() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_mdd_auto_multi.json");
        let cfg = make_test_mdd_config(
            true,
            vec![("MDD1", "1", 5.0, 0), ("MDD2", "2", 7.0, 1)],
        );
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_ext: Arc<Mutex<Vec<(u32, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_ext.clone();
        let (ws_tx, _) = broadcast::channel(32);
        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(|_, _, _, _| {}),
            ws_tx,
        );
        mm.set_ext_can_ex_sender(Arc::new(move |id, data, _, _| {
            sent_clone.lock().unwrap().push((id, data.to_vec()));
        }));

        {
            let mut g = mm.inner.lock().unwrap();
            g.is_running = true;
            g.mdd_param_confirmed.insert("MDD1".to_string(), true);
            g.mdd_param_confirmed.insert("MDD2".to_string(), true);
        }
        send_mdd_status(&mm, 1, 1);
        send_mdd_status(&mm, 2, 1);
        sent_ext.lock().unwrap().clear();

        // MDD2のみリセット
        for _ in 0..3 {
            send_mdd_status(&mm, 2, 0);
        }
        std::thread::sleep(Duration::from_millis(350));
        let is_running_during = mm.inner.lock().unwrap().is_running;
        send_mdd_status(&mm, 2, 1);
        std::thread::sleep(Duration::from_millis(50));

        let captured = sent_ext.lock().unwrap().clone();
        let _ = std::fs::remove_file(&tmp_cfg);

        assert!(is_running_during, "1台リセット時に他MDDの制御フラグが落ちている");
        assert!(captured.iter().any(|(id, _)| *id == mdd_can_id(2, MDD_MSG_PARAM_PI, 0)), "MDD2への再送信が行われていない");
        assert!(captured.iter().any(|(id, _)| *id == mdd_can_id(2, MDD_MSG_MODE, 0)), "MDD2のモードフレームが送信されていない");
        assert!(!captured.iter().any(|(id, _)| *id == mdd_can_id(1, MDD_MSG_PARAM_PI, 0) || *id == mdd_can_id(1, MDD_MSG_MODE, 0)), "正常なMDD1へ不要な再送信が行われた");
    }

    #[test]
    fn test_mdd_auto_send_blocked_during_emergency_stop() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_mdd_auto_estop.json");
        let cfg = make_test_mdd_config(true, vec![("MDD1", "1", 5.0, 0)]);
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_ext: Arc<Mutex<Vec<(u32, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_ext.clone();
        let (ws_tx, _) = broadcast::channel(32);
        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(|_, _, _, _| {}),
            ws_tx,
        );
        mm.set_ext_can_ex_sender(Arc::new(move |id, data, _, _| {
            sent_clone.lock().unwrap().push((id, data.to_vec()));
        }));

        mm.emergency_stop_all();
        sent_ext.lock().unwrap().clear();

        for _ in 0..5 {
            send_mdd_status(&mm, 1, 0);
        }
        std::thread::sleep(Duration::from_millis(120));

        let captured = sent_ext.lock().unwrap().clone();
        let _ = std::fs::remove_file(&tmp_cfg);

        assert!(
            !captured.iter().any(|(id, _)| *id == mdd_can_id(1, MDD_MSG_PARAM_PI, 0)
                || *id == mdd_can_id(1, MDD_MSG_MODE, 0)),
            "非常停止中に自動送信が発火した: {:?}",
            captured
        );
    }

    #[test]
    fn test_mdd_keepalive_uses_v2_extended_target_frames() {
        let tmp_cfg = std::env::temp_dir().join("altair_test_mdd_keepalive_v2.json");
        let cfg = make_test_mdd_config(false, vec![("MDD1", "1", 5.0, 0)]);
        std::fs::write(&tmp_cfg, serde_json::to_string(&cfg).unwrap()).unwrap();

        let sent_ext: Arc<Mutex<Vec<(u32, Vec<u8>, bool)>>> = Arc::new(Mutex::new(Vec::new()));
        let sent_clone = sent_ext.clone();
        let (ws_tx, _) = broadcast::channel(32);
        let mm = ModuleManager::new(
            tmp_cfg.clone(),
            Arc::new(|_, _, _, _| {}),
            ws_tx,
        );
        mm.set_ext_can_ex_sender(Arc::new(move |id, data, _, is_cfg| {
            sent_clone.lock().unwrap().push((id, data.to_vec(), is_cfg));
        }));

        {
            let mut g = mm.inner.lock().unwrap();
            g.mdd_param_confirmed.insert("MDD1".to_string(), true);
            g.mdd_targets.insert("MDD1".to_string(), [1.5, -2.5, 3.0, -4.0]);
        }

        mm.send_keepalive_to_confirmed_mdds();
        let captured = sent_ext.lock().unwrap().clone();
        let _ = std::fs::remove_file(&tmp_cfg);

        assert_eq!(captured.len(), 2, "SUB=0,1の2フレームが送信されていない: {:?}", captured);
        assert_eq!(captured[0].0, mdd_can_id(1, MDD_MSG_TARGET, 0));
        assert!(!captured[0].2);
        assert!((decode_f32_le(&captured[0].1[0..4]) - 1.5).abs() < 1e-5);
        assert!((decode_f32_le(&captured[0].1[4..8]) - (-2.5)).abs() < 1e-5);
        assert_eq!(captured[1].0, mdd_can_id(1, MDD_MSG_TARGET, 1));
        assert!(!captured[1].2);
        assert!((decode_f32_le(&captured[1].1[0..4]) - 3.0).abs() < 1e-5);
        assert!((decode_f32_le(&captured[1].1[4..8]) - (-4.0)).abs() < 1e-5);
    }
}

