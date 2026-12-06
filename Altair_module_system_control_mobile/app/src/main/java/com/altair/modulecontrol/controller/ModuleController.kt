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
     * MDD PID パラメータ設定フレーム (8B, int16 LE x 4) を生成する
     */
    fun buildMddPidPayload(params: MotorParams): ByteArray {
        val pRaw = (params.p * 1000.0).roundToInt().coerceIn(-32768, 32767)
        val iRaw = (params.i * 1000.0).roundToInt().coerceIn(-32768, 32767)
        val dRaw = (params.d * 1000.0).roundToInt().coerceIn(-32768, 32767)
        val sign = if (params.direction < 0) -1 else 1
        val diaRaw = (kotlin.math.abs(params.diameter).roundToInt() * sign).coerceIn(-32768, 32767)

        return ByteArray(8).apply {
            writeInt16Le(this, 0, pRaw)
            writeInt16Le(this, 2, iRaw)
            writeInt16Le(this, 4, dRaw)
            writeInt16Le(this, 6, diaRaw)
        }
    }

    /**
     * MDD 4ch 制御モード設定フレーム (4B, uint8 x 4) を生成する
     */
    fun buildMddModePayload(params: MddParameters): ByteArray {
        return byteArrayOf(
            (params.m1.mode and 0xFF).toByte(),
            (params.m2.mode and 0xFF).toByte(),
            (params.m3.mode and 0xFF).toByte(),
            (params.m4.mode and 0xFF).toByte()
        )
    }

    /**
     * MDD 4ch 目標値指令フレーム (8B, int16 LE x 4, 物理値 * 10) を生成する
     */
    fun buildMddTargetPayload(targets: List<Double>): ByteArray {
        return ByteArray(8).apply {
            for (ch in 0 until 4) {
                val v = targets.getOrElse(ch) { 0.0 }
                val raw = (v * 10.0).roundToInt().coerceIn(-32768, 32767)
                writeInt16Le(this, ch * 2, raw)
            }
        }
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
        val baseId = module.parsedBaseId()
        for (i in 0 until 4) {
            val payload = buildMddPidPayload(params.getMotor(i))
            bridge?.sendCanFrame(baseId + i, payload, module.channel, isConfigFrame = true)
        }
        val modePayload = buildMddModePayload(params)
        bridge?.sendCanFrame(baseId + 0x10, modePayload, module.channel, isConfigFrame = true)
    }

    fun sendMddTargets(module: ModuleEntry, targets: List<Double>) {
        val baseId = module.parsedBaseId()
        val payload = buildMddTargetPayload(targets)
        bridge?.sendCanFrame(baseId + 0x20, payload, module.channel, isConfigFrame = false)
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
     * 受信した CAN フレームから MDD フィードバック状態を更新する
     */
    fun applyMddFeedback(
        current: MddFeedbackState,
        baseId: Int,
        frame: CanFrameEvent
    ): MddFeedbackState? {
        if (frame.direction != "RX" || frame.isExtended || frame.data.size < 8) return null
        val id = frame.id.toInt()
        return when (id) {
            baseId + 0x30 -> {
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
            baseId + 0x40 -> {
                val angles = List(4) { idx -> readInt16Le(frame.data, idx * 2) * 0.1 }
                current.copy(anglesDeg = angles, lastUpdatedMs = frame.timestampMs)
            }
            baseId + 0x50 -> {
                val speeds = List(4) { idx -> readInt16Le(frame.data, idx * 2) * 0.01 }
                current.copy(speedsRps = speeds, lastUpdatedMs = frame.timestampMs)
            }
            else -> null
        }
    }

    companion object {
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
