package com.altair.modulecontrol.controller

import com.altair.modulecontrol.model.MddFeedbackState
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.MotorParams
import com.altair.modulecontrol.protocol.CanFrameEvent
import com.altair.modulecontrol.protocol.EthCanBridge
import kotlin.math.roundToInt

/**
 * docs/can_specification.md に準拠した各モジュールの CAN ペイロード生成・解析コントローラ
 */
class ModuleController(private val bridge: EthCanBridge? = null) {

    /**
     * MDD v2 PID P/I パラメータ設定フレーム (8B, float LE x 2) を生成する
     */
    fun buildMddPidPiPayload(params: MotorParams): ByteArray {
        return ByteArray(8).apply {
            writeFloat32Le(this, 0, params.p.toFloat())
            writeFloat32Le(this, 4, params.i.toFloat())
        }
    }

    /**
     * MDD v2 PID D/出力設定フレーム (8B: Kd float, dir int8, max_pwm uint8) を生成する
     */
    fun buildMddPidDPayload(params: MotorParams): ByteArray {
        val dirByte = if (params.direction < 0) (-1).toByte() else 1.toByte()
        val maxPwmByte = params.maxPwm.coerceIn(0, 99).toByte()
        return ByteArray(8).apply {
            writeFloat32Le(this, 0, params.d.toFloat())
            this[4] = dirByte
            this[5] = maxPwmByte
        }
    }

    /**
     * MDD v2 4ch 制御モード + enable 設定フレーム (8B) を生成する
     */
    fun buildMddModePayload(params: MddParameters, enable: Boolean = true): ByteArray {
        return byteArrayOf(
            params.m1.mode.coerceIn(0, 2).toByte(),
            params.m2.mode.coerceIn(0, 2).toByte(),
            params.m3.mode.coerceIn(0, 2).toByte(),
            params.m4.mode.coerceIn(0, 2).toByte(),
            if (enable) 1.toByte() else 0.toByte(),
            0, 0, 0
        )
    }

    /**
     * MDD v2 制御コマンドフレーム (8B: cmd_type, ch_mask, preset float LE) を生成する
     */
    fun buildMddCommandPayload(cmdType: Int, chMask: Int, presetDeg: Float = 0f): ByteArray {
        return ByteArray(8).apply {
            this[0] = (cmdType and 0xFF).toByte()
            this[1] = (chMask and 0x0F).toByte()
            writeFloat32Le(this, 2, presetDeg)
        }
    }

    /**
     * MDD v2 目標値指令フレームペア (SUB=0: M1/M2, SUB=1: M3/M4, 各 8B float LE x 2) を生成する
     */
    fun buildMddTargetPayloads(targets: List<Double>): Pair<ByteArray, ByteArray> {
        val p01 = ByteArray(8).apply {
            writeFloat32Le(this, 0, targets.getOrElse(0) { 0.0 }.toFloat())
            writeFloat32Le(this, 4, targets.getOrElse(1) { 0.0 }.toFloat())
        }
        val p23 = ByteArray(8).apply {
            writeFloat32Le(this, 0, targets.getOrElse(2) { 0.0 }.toFloat())
            writeFloat32Le(this, 4, targets.getOrElse(3) { 0.0 }.toFloat())
        }
        return p01 to p23
    }

    /**
     * Servo 6ch 角度指令フレーム (6B, uint8 0..180) を生成する
     */
    fun buildServoPayload(angles: List<Int>): ByteArray {
        return ByteArray(6) { idx ->
            angles.getOrElse(idx) { 90 }.coerceIn(0, 180).toByte()
        }
    }

    /**
     * Solenoid 12ch ON/OFF ビットマップフレーム (2B) を生成する
     */
    fun buildSolenoidPayload(states: List<Boolean>): ByteArray {
        var b0 = 0
        var b1 = 0
        for (i in 0 until 8) {
            if (states.getOrElse(i) { false }) {
                b0 = b0 or (1 shl i)
            }
        }
        for (i in 0 until 4) {
            if (states.getOrElse(8 + i) { false }) {
                b1 = b1 or (1 shl i)
            }
        }
        return byteArrayOf(b0.toByte(), b1.toByte())
    }

    fun sendMddConfig(module: ModuleEntry, params: MddParameters) {
        val nodeId = module.parsedMddNodeId()
        for (i in 0 until 4) {
            val mp = params.getMotor(i)
            bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_PARAM_PI, i), buildMddPidPiPayload(mp), module.channel)
            bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_PARAM_D, i), buildMddPidDPayload(mp), module.channel)
        }
        val modePayload = buildMddModePayload(params, enable = true)
        bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_MODE, 0), modePayload, module.channel)
    }

    fun sendMddTargets(module: ModuleEntry, targets: List<Double>) {
        val nodeId = module.parsedMddNodeId()
        val (p01, p23) = buildMddTargetPayloads(targets)
        bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_TARGET, 0), p01, module.channel)
        bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_TARGET, 1), p23, module.channel)
    }

    fun sendMddCommand(module: ModuleEntry, cmdType: Int, chMask: Int, presetDeg: Float = 0f) {
        val nodeId = module.parsedMddNodeId()
        val payload = buildMddCommandPayload(cmdType, chMask, presetDeg)
        bridge?.sendExtendedFrame(mddCanId(nodeId, MDD_MSG_COMMAND, 0), payload, module.channel)
    }

    fun sendServoAngles(module: ModuleEntry, angles: List<Int>) {
        val baseId = module.parsedBaseId()
        val payload = buildServoPayload(angles)
        bridge?.sendCanFrame(baseId, payload, module.channel, isConfigFrame = false)
    }

    fun sendSolenoidStates(module: ModuleEntry, states: List<Boolean>) {
        val baseId = module.parsedBaseId()
        val payload = buildSolenoidPayload(states)
        bridge?.sendCanFrame(baseId, payload, module.channel, isConfigFrame = false)
    }

    /**
     * 登録されている全 MDD モジュールの目標値を 0 にして非常停止する
     */
    fun emergencyStop(modules: List<ModuleEntry>) {
        val zeros = listOf(0.0, 0.0, 0.0, 0.0)
        modules.filter { it.type == "mdd" }.forEach { mdd ->
            sendMddTargets(mdd, zeros)
        }
    }

    /**
     * 受信した CAN フレーム (29bit 拡張ID MDD v2) から MDD フィードバック状態を更新する
     */
    fun applyMddFeedback(
        current: MddFeedbackState,
        nodeId: Int,
        frame: CanFrameEvent
    ): MddFeedbackState? {
        if (frame.direction != "RX" || !frame.isExtended || frame.data.size < 8) return null
        val id = frame.id
        if (((id ushr 24) and 0x1FL) != MDD_CAN_PREFIX.toLong()) return null
        if (((id ushr 16) and 0xFFL).toInt() != nodeId) return null
        val msgType = ((id ushr 8) and 0xFFL).toInt()
        val subId = (id and 0xFFL).toInt()
        return when {
            msgType == MDD_MSG_STATUS && subId == 0 -> {
                val limits = List(4) { idx -> (frame.data[idx].toInt() and 0xFF) != 0 }
                val err = frame.data[4].toInt() and 0xFF
                val opMode = frame.data[5].toInt() and 0xFF
                current.copy(
                    limitSwitches = limits,
                    errorCode = err,
                    operationMode = opMode,
                    lastUpdatedMs = frame.timestampMs
                )
            }
            msgType == MDD_MSG_DEG && subId in 0..1 -> {
                val angles = current.anglesDeg.toMutableList()
                val ch0 = subId * 2
                angles[ch0] = readFloat32Le(frame.data, 0).toDouble()
                angles[ch0 + 1] = readFloat32Le(frame.data, 4).toDouble()
                current.copy(anglesDeg = angles, lastUpdatedMs = frame.timestampMs)
            }
            msgType == MDD_MSG_RPS && subId in 0..1 -> {
                val speeds = current.speedsRps.toMutableList()
                val ch0 = subId * 2
                speeds[ch0] = readFloat32Le(frame.data, 0).toDouble()
                speeds[ch0 + 1] = readFloat32Le(frame.data, 4).toDouble()
                current.copy(speedsRps = speeds, lastUpdatedMs = frame.timestampMs)
            }
            else -> null
        }
    }

    companion object {
        const val MDD_CAN_PREFIX = 0x1E
        const val MDD_MSG_PARAM_PI = 0x01
        const val MDD_MSG_PARAM_D = 0x02
        const val MDD_MSG_MODE = 0x03
        const val MDD_MSG_COMMAND = 0x04
        const val MDD_MSG_TARGET = 0x10
        const val MDD_MSG_STATUS = 0x20
        const val MDD_MSG_DEG = 0x21
        const val MDD_MSG_RPS = 0x22

        const val MDD_CMD_ENC_RESET = 0x01
        const val MDD_CMD_PID_RESET = 0x02
        const val MDD_CMD_ALL_RESET = 0x03
        const val MDD_CMD_ESTOP = 0x04

        fun mddCanId(nodeId: Int, msgType: Int, subId: Int): Long {
            return (MDD_CAN_PREFIX.toLong() shl 24) or
                ((nodeId.toLong() and 0xFFL) shl 16) or
                ((msgType.toLong() and 0xFFL) shl 8) or
                (subId.toLong() and 0xFFL)
        }

        fun writeFloat32Le(buf: ByteArray, offset: Int, value: Float) {
            val bits = java.lang.Float.floatToIntBits(value)
            buf[offset] = (bits and 0xFF).toByte()
            buf[offset + 1] = ((bits ushr 8) and 0xFF).toByte()
            buf[offset + 2] = ((bits ushr 16) and 0xFF).toByte()
            buf[offset + 3] = ((bits ushr 24) and 0xFF).toByte()
        }

        fun readFloat32Le(buf: ByteArray, offset: Int): Float {
            val bits = (buf[offset].toInt() and 0xFF) or
                ((buf[offset + 1].toInt() and 0xFF) shl 8) or
                ((buf[offset + 2].toInt() and 0xFF) shl 16) or
                ((buf[offset + 3].toInt() and 0xFF) shl 24)
            return java.lang.Float.intBitsToFloat(bits)
        }

        fun writeInt16Le(buf: ByteArray, offset: Int, value: Int) {
            buf[offset] = (value and 0xFF).toByte()
            buf[offset + 1] = ((value ushr 8) and 0xFF).toByte()
        }

        fun readInt16Le(buf: ByteArray, offset: Int): Int {
            val lo = buf[offset].toInt() and 0xFF
            val hi = buf[offset + 1].toInt()
            return (hi shl 8) or lo
        }
    }
}
