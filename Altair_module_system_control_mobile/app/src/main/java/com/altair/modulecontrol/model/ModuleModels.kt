package com.altair.modulecontrol.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * モジュール構成全体 (config/modules_config.json と互換)
 */
@Serializable
data class ModulesConfig(
    @SerialName("control_rate_hz")
    val controlRateHz: Int = 100,
    val modules: List<ModuleEntry> = emptyList()
)

/**
 * 個別モジュールの定義
 */
@Serializable
data class ModuleEntry(
    val name: String,
    val type: String, // "mdd", "servo", "solenoid"
    @SerialName("base_id")
    val baseId: String,
    val description: String = "",
    val channel: String = "",
    val parameters: MddParameters? = null,
    val robomas: RobomasParams? = null,
    val robostride: RobStrideParams? = null
) {
    /**
     * 16進数文字列 ("0x200" 等) を整数 CAN ID へ変換する
     */
    fun parsedBaseId(): Int {
        val cleaned = baseId.trim().removePrefix("0x").removePrefix("0X")
        return cleaned.toIntOrNull(16) ?: 0x200
    }

    /**
     * MDD v2 の Node ID (1..254) をパースする ("1", "0x01", "0x1E010000" 形式に対応)
     */
    fun parsedMddNodeId(): Int {
        val trimmed = baseId.trim()
        val value = if (trimmed.startsWith("0x", ignoreCase = true)) {
            val raw = trimmed.substring(2).toLongOrNull(16) ?: 1L
            if ((raw ushr 24) == 0x1EL) ((raw ushr 16) and 0xFFL).toInt() else raw.toInt()
        } else {
            trimmed.toIntOrNull() ?: 1
        }
        return value.coerceIn(1, 254)
    }

    /**
     * RoboMaster のモーター ID (1..8, GM6020 は 1..7) をパースする
     */
    fun parsedRobomasMotorId(): Int {
        val trimmed = baseId.trim()
        val id = if (trimmed.startsWith("0x", ignoreCase = true)) {
            val hexVal = trimmed.substring(2).toIntOrNull(16) ?: 1
            if (hexVal >= 0x201) hexVal - 0x200 else hexVal
        } else {
            trimmed.toIntOrNull() ?: 1
        }
        val maxId = if (robomas?.motorModel == "gm6020") 7 else 8
        return id.coerceIn(1, maxId)
    }

    /**
     * RobStride のモーター ID (1..127) をパースする
     */
    fun parsedRobostrideMotorId(): Int {
        val trimmed = baseId.trim()
        val id = if (trimmed.startsWith("0x", ignoreCase = true)) {
            trimmed.substring(2).toIntOrNull(16) ?: 1
        } else {
            trimmed.toIntOrNull() ?: 1
        }
        return id.coerceIn(1, 127)
    }
}

/**
 * MDD 4ch 分のパラメータ設定
 */
@Serializable
data class MddParameters(
    val m1: MotorParams = MotorParams(),
    val m2: MotorParams = MotorParams(),
    val m3: MotorParams = MotorParams(),
    val m4: MotorParams = MotorParams()
) {
    fun getMotor(index: Int): MotorParams = when (index) {
        0 -> m1
        1 -> m2
        2 -> m3
        else -> m4
    }

    fun withMotor(index: Int, params: MotorParams): MddParameters = when (index) {
        0 -> copy(m1 = params)
        1 -> copy(m2 = params)
        2 -> copy(m3 = params)
        else -> copy(m4 = params)
    }
}

/**
 * モータ 1ch 分の PID・車輪径・回転方向・制御モード・最大PWM
 */
@Serializable
data class MotorParams(
    val p: Double = 10.0,
    val i: Double = 0.0,
    val d: Double = 0.0,
    val diameter: Double = 100.0,
    val direction: Int = 1,
    val mode: Int = 0, // 0=PWM, 1=速度, 2=角度
    @SerialName("max_pwm")
    val maxPwm: Int = 99
)

/**
 * RobStride モーターパラメータ設定
 */
@Serializable
data class RobStrideParams(
    @SerialName("motor_model")
    val motorModel: String = "rs01",
    @SerialName("control_mode")
    val controlMode: String = "speed"
)

/**
 * RobStride モーターから受信するリアルタイムフィードバック状態
 */
data class RobStrideFeedbackState(
    val positionRad: Double = 0.0,
    val positionDeg: Double = 0.0,
    val velocityRadS: Double = 0.0,
    val torqueNm: Double = 0.0,
    val temperature: Double = 0.0,
    val fault: Int = 0,
    val modeState: Int = 0,
    val online: Boolean = false
)

/**
 * RoboMaster モーターパラメータ設定
 */
@Serializable
data class RobomasParams(
    @SerialName("motor_model")
    val motorModel: String = "m3508", // "m3508", "m2006", "gm6020"
    @SerialName("control_mode")
    val controlMode: String = "current", // "current", "voltage", "speed_pid", "position_pid"
    val direction: Int = 1,
    @SerialName("max_output")
    val maxOutput: Double = 10000.0,
    @SerialName("max_speed_rpm")
    val maxSpeedRpm: Double = 3000.0,
    @SerialName("vel_kp")
    val velKp: Double = 20.0,
    @SerialName("vel_ki")
    val velKi: Double = 0.0,
    @SerialName("vel_kd")
    val velKd: Double = 0.0,
    @SerialName("pos_kp")
    val posKp: Double = 3.0,
    @SerialName("pos_ki")
    val posKi: Double = 0.0,
    @SerialName("pos_kd")
    val posKd: Double = 0.0
)

/**
 * RoboMaster モーターから受信するリアルタイムフィードバック状態
 */
data class RobomasFeedbackState(
    val rawAngle: Int = 0,
    val angleDeg: Double = 0.0,
    val speedRpm: Int = 0,
    val torqueCurrent: Int = 0,
    val temperatureC: Int = 0,
    val outputCmd: Int = 0,
    val lastUpdatedMs: Long = 0L
)
data class MddFeedbackState(
    val limitSwitches: List<Boolean> = listOf(false, false, false, false),
    val errorCode: Int = 0,
    val operationMode: Int = 0, // 0=パラメータ設定中, 1=制御実行中
    val anglesDeg: List<Double> = listOf(0.0, 0.0, 0.0, 0.0),
    val speedsRps: List<Double> = listOf(0.0, 0.0, 0.0, 0.0),
    val lastUpdatedMs: Long = 0L
) {
    fun errorLabel(): String {
        if (errorCode == 0) return "NORMAL"
        val flags = mutableListOf<String>()
        if ((errorCode and 0x01) != 0) flags.add("INIT_TIMEOUT")
        if ((errorCode and 0x02) != 0) flags.add("CAN_RX_TIMEOUT")
        if ((errorCode and 0x04) != 0) flags.add("CAN_TX_FAIL")
        return flags.joinToString(" | ").ifEmpty { "ERR(0x${errorCode.toString(16)})" }
    }
}
