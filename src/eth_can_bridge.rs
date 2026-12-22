use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

use crate::types::{CanFrameEvent, CanStatusEvent, WsEvent};

#[cfg(target_os = "windows")]
#[link(name = "winmm")]
extern "system" {
    fn timeBeginPeriod(uPeriod: u32) -> u32;
}

const ANALYZER_RX_SIZE: usize = 60;
const ANALYZER_TX_SIZE: usize = 20;
const ANALYZER_EXT_TX_SIZE: usize = 30;

#[derive(Clone)]
struct TxQueueItem {
    can_id: u32,
    is_extended: bool,
    send_to_can1: bool,
    send_to_can2: bool,
    is_config_frame: bool,
    payload: [u8; ANALYZER_EXT_TX_SIZE],
    payload_len: usize,
    dlc: u8,
    raw_data: Vec<u8>,
}

struct EthInner {
    target_ip: String,
    target_port: u16,
    can_channel: String,
    is_connected: bool,
    auto_reconnect: bool,
    last_error: String,
    tx_queue: VecDeque<TxQueueItem>,
    force_reconnect: bool,
    force_disconnect: bool,
}

/// Ethernet-CAN (LANtoCAN: STM32 + W5500) Analyzer Mode ブリッジ
/// altair_framework の altair_eth_can_bridge (C++) 実装と同一の送受信プロトコルおよびタイミング制御を実装
#[derive(Clone)]
pub struct EthCanBridge {
    inner: Arc<Mutex<EthInner>>,
    ws_tx: broadcast::Sender<WsEvent>,
    rx_tx: broadcast::Sender<CanFrameEvent>,
}

impl EthCanBridge {
    pub fn new(
        target_ip: String,
        target_port: u16,
        can_channel: String,
        ws_tx: broadcast::Sender<WsEvent>,
        rx_tx: broadcast::Sender<CanFrameEvent>,
    ) -> Self {
        let bridge = Self {
            inner: Arc::new(Mutex::new(EthInner {
                target_ip,
                target_port,
                can_channel,
                is_connected: false,
                auto_reconnect: true,
                last_error: String::new(),
                tx_queue: VecDeque::new(),
                force_reconnect: false,
                force_disconnect: false,
            })),
            ws_tx,
            rx_tx,
        };

        bridge.spawn_worker();
        bridge
    }

    fn normalize_channel(ch: &str) -> String {
        match ch.trim().to_ascii_lowercase().as_str() {
            "can2" => "can2".to_string(),
            "both" => "both".to_string(),
            _ => "can1".to_string(),
        }
    }

    fn format_active_port(ip: &str, port: u16, ch: &str) -> String {
        let ch_label = match ch {
            "can2" => "CAN2",
            "both" => "CAN1+2",
            _ => "CAN1",
        };
        format!("{}:{} [{}]", ip, port, ch_label)
    }

    /// 現在の接続ステータスを取得
    pub fn get_status(&self) -> CanStatusEvent {
        let guard = self.inner.lock().unwrap();
        CanStatusEvent {
            is_connected: guard.is_connected,
            active_port: Self::format_active_port(
                &guard.target_ip,
                guard.target_port,
                &guard.can_channel,
            ),
            bitrate: 1_000_000,
            error_message: guard.last_error.clone(),
            mode: "eth".to_string(),
        }
    }

    /// 現在のターゲットIP・ポート・CANチャンネルを取得
    pub fn get_config(&self) -> (String, u16, String) {
        let guard = self.inner.lock().unwrap();
        (
            guard.target_ip.clone(),
            guard.target_port,
            guard.can_channel.clone(),
        )
    }

    /// 使用するCANチャンネル (can1 / can2 / both) を変更
    pub fn set_can_channel(&self, channel: String) -> String {
        let normalized = Self::normalize_channel(&channel);
        let status = {
            let mut guard = self.inner.lock().unwrap();
            guard.can_channel = normalized.clone();
            guard.tx_queue.clear();
            CanStatusEvent {
                is_connected: guard.is_connected,
                active_port: Self::format_active_port(
                    &guard.target_ip,
                    guard.target_port,
                    &guard.can_channel,
                ),
                bitrate: 1_000_000,
                error_message: guard.last_error.clone(),
                mode: "eth".to_string(),
            }
        };
        let _ = self.ws_tx.send(WsEvent::CanStatus { data: status });
        normalized
    }

    /// 接続要求
    pub fn connect(
        &self,
        ip: String,
        port: u16,
        can_channel: Option<String>,
    ) -> Result<String, String> {
        let ch_norm = {
            let mut guard = self.inner.lock().unwrap();
            guard.target_ip = ip.clone();
            guard.target_port = port;
            if let Some(ch) = can_channel {
                guard.can_channel = Self::normalize_channel(&ch);
            }
            guard.auto_reconnect = true;
            guard.force_disconnect = false;
            guard.force_reconnect = true;
            guard.tx_queue.clear();
            guard.can_channel.clone()
        };

        // ワーカーが接続を試行するのを待機して結果を返す
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(2200) {
            std::thread::sleep(Duration::from_millis(25));
            let guard = self.inner.lock().unwrap();
            if guard.is_connected && !guard.force_reconnect {
                return Ok(format!(
                    "Ethernet-CAN 基板 ({}:{} / {}) へ接続しました。",
                    ip,
                    port,
                    ch_norm.to_uppercase()
                ));
            }
            if !guard.force_reconnect && !guard.last_error.is_empty() {
                return Err(guard.last_error.clone());
            }
        }

        let guard = self.inner.lock().unwrap();
        if guard.is_connected {
            Ok(format!(
                "Ethernet-CAN 基板 ({}:{} / {}) へ接続しました。",
                ip,
                port,
                ch_norm.to_uppercase()
            ))
        } else {
            Err(if guard.last_error.is_empty() {
                format!("接続タイムアウト ({}:{})", ip, port)
            } else {
                guard.last_error.clone()
            })
        }
    }

    /// 手動切断要求
    pub fn disconnect(&self) {
        let mut guard = self.inner.lock().unwrap();
        guard.auto_reconnect = false;
        guard.force_disconnect = true;
        guard.is_connected = false;
        guard.last_error.clear();
        guard.tx_queue.clear();
    }

    /// 拡張29bit CANフレームを送信キューへ登録 (MDD v2 / VESC / RobStride 等)
    pub fn send_extended_frame(
        &self,
        ext_id: u32,
        data: &[u8],
        channel: &str,
        is_config_frame: bool,
    ) {
        let mut guard = self.inner.lock().unwrap();
        if !guard.is_connected {
            return;
        }
        let eid = ext_id & 0x1FFF_FFFF;
        let dlc = data.len().min(8);
        let eff_channel = match channel.trim().to_ascii_lowercase().as_str() {
            "can1" => "can1",
            "can2" => "can2",
            "both" => "both",
            _ => guard.can_channel.as_str(),
        };
        let (send_to_can1, send_to_can2) = match eff_channel {
            "can2" => (false, true),
            "both" => (true, true),
            _ => (true, false),
        };

        let mut payload = [0u8; ANALYZER_EXT_TX_SIZE];
        payload[20] = 0xEE;
        if send_to_can1 {
            payload[0] = ((dlc as u8) & 0x0F) << 4;
            payload[21] |= 0x01;
            payload[22] = ((eid >> 24) & 0xFF) as u8;
            payload[23] = ((eid >> 16) & 0xFF) as u8;
            payload[24] = ((eid >> 8) & 0xFF) as u8;
            payload[25] = (eid & 0xFF) as u8;
            for i in 0..dlc {
                payload[2 + i] = data[i];
            }
        }
        if send_to_can2 {
            payload[10] = ((dlc as u8) & 0x0F) << 4;
            payload[21] |= 0x02;
            payload[26] = ((eid >> 24) & 0xFF) as u8;
            payload[27] = ((eid >> 16) & 0xFF) as u8;
            payload[28] = ((eid >> 8) & 0xFF) as u8;
            payload[29] = (eid & 0xFF) as u8;
            for i in 0..dlc {
                payload[12 + i] = data[i];
            }
        }

        let item = TxQueueItem {
            can_id: eid,
            is_extended: true,
            send_to_can1,
            send_to_can2,
            is_config_frame,
            payload,
            payload_len: ANALYZER_EXT_TX_SIZE,
            dlc: dlc as u8,
            raw_data: data[..dlc].to_vec(),
        };

        if is_config_frame {
            guard.tx_queue.retain(|existing| {
                !(existing.is_config_frame
                    && existing.is_extended
                    && existing.can_id == item.can_id
                    && existing.send_to_can1 == item.send_to_can1
                    && existing.send_to_can2 == item.send_to_can2)
            });
            for _ in 0..3 {
                guard.tx_queue.push_back(item.clone());
            }
        } else {
            for existing in guard.tx_queue.iter_mut() {
                if !existing.is_config_frame
                    && existing.is_extended
                    && existing.can_id == item.can_id
                    && existing.send_to_can1 == item.send_to_can1
                    && existing.send_to_can2 == item.send_to_can2
                {
                    existing.payload = item.payload;
                    existing.dlc = item.dlc;
                    existing.raw_data = item.raw_data;
                    return;
                }
            }
            if guard.tx_queue.len() >= 128 {
                if let Some(pos) = guard.tx_queue.iter().position(|it| !it.is_config_frame) {
                    guard.tx_queue.remove(pos);
                }
            }
            guard.tx_queue.push_back(item);
        }
    }

    /// CANフレームを送信キューへ登録
    ///
    /// is_config_frame は MDD のパラメータ/起動トリガ (Base ID + 0x00..0x03, 0x10) のときだけ true にする。
    /// 以前は CAN ID の値 (0x200 以上かつ下位バイトが 0x20 未満) で判定していたため、
    /// 0x300 の電磁弁など通常の周期フレームまで設定フレーム扱いになり、3連送と 8ms/15ms の保持待ちで
    /// 毎周期 MDD 目標値フレームの送出が遅れていた
    pub fn send_can_frame(&self, id: u16, data: &[u8], channel: &str, is_config_frame: bool) {
        let mut guard = self.inner.lock().unwrap();
        if !guard.is_connected {
            return;
        }

        let standard_id = id & 0x7FF;
        if standard_id == 0 {
            return;
        }

        let dlc = data.len().min(8);
        let eff_channel = match channel.trim().to_ascii_lowercase().as_str() {
            "can1" => "can1",
            "can2" => "can2",
            "both" => "both",
            _ => guard.can_channel.as_str(),
        };
        let (send_to_can1, send_to_can2) = match eff_channel {
            "can2" => (false, true),
            "both" => (true, true),
            _ => (true, false),
        };

        let mut payload = [0u8; ANALYZER_EXT_TX_SIZE];
        if send_to_can1 {
            payload[0] = ((standard_id >> 8) & 0xFF) as u8;
            payload[1] = (standard_id & 0xFF) as u8;
            for i in 0..dlc {
                payload[2 + i] = data[i];
            }
        }
        if send_to_can2 {
            payload[10] = ((standard_id >> 8) & 0xFF) as u8;
            payload[11] = (standard_id & 0xFF) as u8;
            for i in 0..dlc {
                payload[12 + i] = data[i];
            }
        }

        let item = TxQueueItem {
            can_id: standard_id as u32,
            is_extended: false,
            send_to_can1,
            send_to_can2,
            is_config_frame,
            payload,
            payload_len: ANALYZER_TX_SIZE,
            dlc: dlc as u8,
            raw_data: data[..dlc].to_vec(),
        };

        if is_config_frame {
            // 既に同一CAN ID・同一チャンネルの設定フレームがキューに残っている場合は古い重複分を除去して最新設定で置き換える
            guard.tx_queue.retain(|existing| {
                !(existing.is_config_frame
                    && !existing.is_extended
                    && existing.can_id == item.can_id
                    && existing.send_to_can1 == item.send_to_can1
                    && existing.send_to_can2 == item.send_to_can2)
            });
            // 設定フレーム (0x200..0x203, 0x210) はSTM32側の1msタイマーで確実に拾わせるため3回連続でキューに積む
            for _ in 0..3 {
                guard.tx_queue.push_back(item.clone());
            }
        } else {
            // 周期制御フレームは同一CAN ID・同一チャンネルの未送信フレームがあれば最新値で上書きして遅延蓄積を防ぐ
            for existing in guard.tx_queue.iter_mut() {
                if !existing.is_config_frame
                    && !existing.is_extended
                    && existing.can_id == item.can_id
                    && existing.send_to_can1 == item.send_to_can1
                    && existing.send_to_can2 == item.send_to_can2
                {
                    existing.payload = item.payload;
                    existing.dlc = item.dlc;
                    existing.raw_data = item.raw_data;
                    return;
                }
            }

            if guard.tx_queue.len() >= 64 {
                if let Some(pos) = guard.tx_queue.iter().position(|it| !it.is_config_frame) {
                    guard.tx_queue.remove(pos);
                }
            }
            guard.tx_queue.push_back(item);
        }
    }

    fn spawn_worker(&self) {
        let inner = self.inner.clone();
        let ws_tx = self.ws_tx.clone();
        let rx_tx = self.rx_tx.clone();

        std::thread::spawn(move || {
            // Windowsのデフォルトタイマー分解能(15.625ms)によるスリープ・タイムアウト遅延を防ぐため1ms分解能を要求
            #[cfg(target_os = "windows")]
            unsafe {
                timeBeginPeriod(1);
            }

            let mut stream_opt: Option<TcpStream> = None;
            let mut rx_buffer = [0u8; ANALYZER_RX_SIZE];
            let mut buffer_filled = 0usize;

            let mut last_rx_id = [0u32; 2];
            let mut last_rx_data = [[0u8; 8]; 2];
            let mut last_rx_publish_time0 = Instant::now() - Duration::from_millis(100);
            let mut last_rx_publish_time1 = Instant::now() - Duration::from_millis(100);

            let mut last_wire_send_time = Instant::now() - Duration::from_millis(100);
            let mut last_config_tx_time = Instant::now() - Duration::from_millis(100);
            let mut last_sent_config_id: Option<u32> = None;
            let mut last_reconnect_attempt = Instant::now() - Duration::from_secs(2);

            loop {
                let (force_disc, force_reconn, auto_reconn, target_ip, target_port) = {
                    let mut g = inner.lock().unwrap();
                    let fd = g.force_disconnect;
                    let fr = g.force_reconnect;
                    if fd {
                        g.force_disconnect = false;
                    }
                    (
                        fd,
                        fr,
                        g.auto_reconnect,
                        g.target_ip.clone(),
                        g.target_port,
                    )
                };

                if force_disc {
                    stream_opt = None;
                    buffer_filled = 0;
                    let status = {
                        let mut g = inner.lock().unwrap();
                        g.is_connected = false;
                        CanStatusEvent {
                            is_connected: false,
                            active_port: Self::format_active_port(
                                &g.target_ip,
                                g.target_port,
                                &g.can_channel,
                            ),
                            bitrate: 1_000_000,
                            error_message: String::new(),
                            mode: "eth".to_string(),
                        }
                    };
                    let _ = ws_tx.send(WsEvent::CanStatus { data: status });
                }

                // 再接続または自動接続処理
                if force_reconn
                    || (stream_opt.is_none()
                        && auto_reconn
                        && last_reconnect_attempt.elapsed() >= Duration::from_millis(1500))
                {
                    last_reconnect_attempt = Instant::now();
                    stream_opt = None;
                    buffer_filled = 0;
                    last_rx_id = [0, 0];

                    let addr_str = format!("{}:{}", target_ip, target_port);
                    let connect_res = addr_str
                        .parse::<SocketAddr>()
                        .map_err(|e| format!("IPアドレス形式エラー: {}", e))
                        .and_then(|addr| {
                            TcpStream::connect_timeout(&addr, Duration::from_millis(1000))
                                .map_err(|e| format!("接続エラー: {}", e))
                        });

                    match connect_res {
                        Ok(sock) => {
                            // WindowsでのSO_RCVTIMEOによる15.6msブロッキング遅延を排除するため、
                            // TCP_NODELAYを有効化した上でノンブロッキングソケットとして駆動する
                            let _ = sock.set_nodelay(true);
                            let _ = sock.set_write_timeout(Some(Duration::from_millis(1000)));
                            let _ = sock.set_nonblocking(true);

                            stream_opt = Some(sock);
                            last_sent_config_id = None;
                            let status = {
                                let mut g = inner.lock().unwrap();
                                g.is_connected = true;
                                g.force_reconnect = false;
                                g.last_error.clear();
                                CanStatusEvent {
                                    is_connected: true,
                                    active_port: Self::format_active_port(
                                        &g.target_ip,
                                        g.target_port,
                                        &g.can_channel,
                                    ),
                                    bitrate: 1_000_000,
                                    error_message: String::new(),
                                    mode: "eth".to_string(),
                                }
                            };
                            let _ = ws_tx.send(WsEvent::CanStatus { data: status });
                        }
                        Err(err_msg) => {
                            let mut g = inner.lock().unwrap();
                            g.is_connected = false;
                            if force_reconn {
                                g.force_reconnect = false;
                                g.last_error = err_msg;
                            }
                        }
                    }
                }

                // 送受信処理
                let mut disconnected_err: Option<String> = None;
                let mut did_work = false;

                if let Some(sock) = stream_opt.as_mut() {
                    // 1. 受信処理 (60バイト固定長パケットをノンブロッキングで読み取り)
                    loop {
                        let remaining = ANALYZER_RX_SIZE - buffer_filled;
                        match sock.read(&mut rx_buffer[buffer_filled..buffer_filled + remaining]) {
                            Ok(0) => {
                                disconnected_err = Some("TCP接続が切断されました".to_string());
                                break;
                            }
                            Ok(n) => {
                                did_work = true;
                                buffer_filled += n;
                                if buffer_filled >= ANALYZER_RX_SIZE {
                                    buffer_filled = 0;
                                    Self::parse_and_publish_rx(
                                        &rx_buffer,
                                        &mut last_rx_id,
                                        &mut last_rx_data,
                                        &mut last_rx_publish_time0,
                                        &mut last_rx_publish_time1,
                                        &rx_tx,
                                    );
                                }
                            }
                            Err(ref e)
                                if e.kind() == ErrorKind::WouldBlock
                                    || e.kind() == ErrorKind::TimedOut =>
                            {
                                break;
                            }
                            Err(ref e) if e.kind() == ErrorKind::Interrupted => {
                                continue;
                            }
                            Err(e) => {
                                disconnected_err = Some(format!("TCP受信エラー: {}", e));
                                break;
                            }
                        }
                    }

                    // 2. 送信 / ポーリング処理 (20バイト固定長パケット)
                    // STM32の interrupt() タイマー (1ms) に配慮し、送信間隔と設定フレーム後の保持時間を管理する
                    if disconnected_err.is_none() {
                        let now = Instant::now();
                        let since_last_send_ms =
                            now.duration_since(last_wire_send_time).as_secs_f64() * 1000.0;
                        let since_config_tx_ms =
                            now.duration_since(last_config_tx_time).as_secs_f64() * 1000.0;

                        let next_item = {
                            let mut g = inner.lock().unwrap();
                            match g.tx_queue.front() {
                                Some(front) => {
                                    // 直前に送信した設定フレームと異なるIDへ切り替わる際は、
                                    // STM32側の eth_recv_data が1ms割り込みで確実にCAN送信されるよう最低8ms保持する
                                    let need_config_hold = match last_sent_config_id {
                                        Some(prev_id) => front.can_id != prev_id,
                                        None => false,
                                    };
                                    if need_config_hold && since_config_tx_ms < 8.0 {
                                        None
                                    } else {
                                        // 設定フレーム送信または直前が設定フレームの場合は2.5ms、通常制御フレームは0.5ms（1000Hz対応）の間隔
                                        let min_interval = if front.is_config_frame
                                            || last_sent_config_id.is_some()
                                        {
                                            2.5
                                        } else {
                                            0.5
                                        };
                                        if since_last_send_ms >= min_interval {
                                            g.tx_queue.pop_front()
                                        } else {
                                            None
                                        }
                                    }
                                }
                                None => None,
                            }
                        };

                        let mut tx_payload = [0u8; ANALYZER_EXT_TX_SIZE];
                        let mut tx_payload_len = ANALYZER_TX_SIZE;
                        let mut is_config_tx = false;
                        let mut sent_can_id: Option<u32> = None;
                        let mut should_send_wire = false;
                        let mut event_to_send: Option<CanFrameEvent> = None;

                        if let Some(item) = next_item {
                            tx_payload.copy_from_slice(&item.payload);
                            tx_payload_len = item.payload_len;
                            is_config_tx = item.is_config_frame;
                            sent_can_id = Some(item.can_id);
                            should_send_wire = true;
                            event_to_send = Some(CanFrameEvent {
                                direction: "TX".to_string(),
                                channel: if item.send_to_can1 && item.send_to_can2 {
                                    "both".to_string()
                                } else if item.send_to_can2 {
                                    "can2".to_string()
                                } else {
                                    "can1".to_string()
                                },
                                id: item.can_id,
                                is_extended: item.is_extended,
                                dlc: item.dlc,
                                data: item.raw_data,
                            });
                        } else {
                            let queue_empty = inner.lock().unwrap().tx_queue.is_empty();
                            // 設定フレーム送信直後はSTM32の eth_recv_data をゼロで上書きしないよう15msの間 poll を抑制し、
                            // 通常時は 5.0ms 周期で 20B ゼロパケットを送信して 5ms 周期の CAN RX を継続させる
                            if queue_empty
                                && since_last_send_ms >= 5.0
                                && since_config_tx_ms >= 15.0
                            {
                                tx_payload = [0u8; ANALYZER_EXT_TX_SIZE];
                                tx_payload_len = ANALYZER_TX_SIZE;
                                should_send_wire = true;
                            }
                        }

                        if should_send_wire {
                                match sock.write_all(&tx_payload[..tx_payload_len]) {
                                    Ok(()) => {
                                        let _ = sock.flush();
                                        did_work = true;
                                        last_wire_send_time = now;
                                        if is_config_tx {
                                            last_config_tx_time = now;
                                            last_sent_config_id = sent_can_id;
                                        } else {
                                            last_sent_config_id = None;
                                        }
                                        if let Some(ev) = event_to_send {
                                            let _ = rx_tx.send(ev);
                                        }
                                    }
                                    Err(ref e)
                                        if e.kind() == ErrorKind::WouldBlock
                                            || e.kind() == ErrorKind::TimedOut =>
                                    {
                                        // ソケット送信バッファ空き待ち
                                    }
                                    Err(e) => {
                                        disconnected_err = Some(format!("TCP送信エラー: {}", e));
                                    }
                                }
                            }
                        }
                    }

                if let Some(err) = disconnected_err {
                    stream_opt = None;
                    buffer_filled = 0;
                    last_sent_config_id = None;
                    let status = {
                        let mut g = inner.lock().unwrap();
                        g.is_connected = false;
                        g.last_error = err;
                        CanStatusEvent {
                            is_connected: false,
                            active_port: Self::format_active_port(
                                &g.target_ip,
                                g.target_port,
                                &g.can_channel,
                            ),
                            bitrate: 1_000_000,
                            error_message: g.last_error.clone(),
                            mode: "eth".to_string(),
                        }
                    };
                    let _ = ws_tx.send(WsEvent::CanStatus { data: status });
                }

                if stream_opt.is_none() {
                    std::thread::sleep(Duration::from_millis(5));
                } else if !did_work {
                    std::thread::sleep(Duration::from_millis(1));
                }
            }
        });
    }

    fn parse_and_publish_rx(
        buf: &[u8; ANALYZER_RX_SIZE],
        last_rx_id: &mut [u32; 2],
        last_rx_data: &mut [[u8; 8]; 2],
        last_rx_publish_time0: &mut Instant,
        last_rx_publish_time1: &mut Instant,
        rx_tx: &broadcast::Sender<CanFrameEvent>,
    ) {
        let now = Instant::now();

        // モジュール単位で CAN1 / CAN2 を個別に割り当てた場合でもフィードバックを受信できるよう、
        // 60B パケットに含まれる CAN1 (0..9) と CAN2 (10..19) の両方を常に確認する
        // 1. CAN1 受信フレームの復元 (オフセット 0..9 + 拡張ID 20..22)
        {
            let can1_ext = (buf[20] & 0x80) != 0;
            let can1_id: u32 = if can1_ext {
                (((buf[20] & 0x1F) as u32) << 24)
                    | ((buf[21] as u32) << 16)
                    | ((buf[22] as u32) << 8)
                    | (buf[1] as u32)
            } else {
                ((((buf[0] as u16) << 8) | (buf[1] as u16)) & 0x7FF) as u32
            };
            if can1_id != 0 || can1_ext {
                let mut current_data = [0u8; 8];
                current_data.copy_from_slice(&buf[2..10]);

                let changed = (can1_id != last_rx_id[0]) || (current_data != last_rx_data[0]);
                let elapsed_ms = now.duration_since(*last_rx_publish_time0).as_secs_f64() * 1000.0;

                // 内容変化時または最大10ms周期でパブリッシュ
                if changed || elapsed_ms >= 9.0 {
                    last_rx_id[0] = can1_id;
                    last_rx_data[0] = current_data;
                    *last_rx_publish_time0 = now;

                    let _ = rx_tx.send(CanFrameEvent {
                        direction: "RX".to_string(),
                        channel: "can1".to_string(),
                        id: can1_id,
                        is_extended: can1_ext,
                        dlc: 8,
                        data: current_data.to_vec(),
                    });
                }
            }
        }

        // 2. CAN2 受信フレームの復元 (オフセット 10..19 + 拡張ID 40..42)
        {
            let can2_ext = (buf[40] & 0x80) != 0;
            let can2_id: u32 = if can2_ext {
                (((buf[40] & 0x1F) as u32) << 24)
                    | ((buf[41] as u32) << 16)
                    | ((buf[42] as u32) << 8)
                    | (buf[11] as u32)
            } else {
                ((((buf[10] as u16) << 8) | (buf[11] as u16)) & 0x7FF) as u32
            };
            if can2_id != 0 || can2_ext {
                let mut current_data = [0u8; 8];
                current_data.copy_from_slice(&buf[12..20]);

                let changed = (can2_id != last_rx_id[1]) || (current_data != last_rx_data[1]);
                let elapsed_ms = now.duration_since(*last_rx_publish_time1).as_secs_f64() * 1000.0;

                if changed || elapsed_ms >= 9.0 {
                    last_rx_id[1] = can2_id;
                    last_rx_data[1] = current_data;
                    *last_rx_publish_time1 = now;

                    let _ = rx_tx.send(CanFrameEvent {
                        direction: "RX".to_string(),
                        channel: "can2".to_string(),
                        id: can2_id,
                        is_extended: can2_ext,
                        dlc: 8,
                        data: current_data.to_vec(),
                    });
                }
            }
        }
    }
}
