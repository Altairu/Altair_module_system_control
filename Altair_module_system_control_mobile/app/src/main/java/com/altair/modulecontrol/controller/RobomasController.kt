package com.altair.modulecontrol.controller

import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.RobomasFeedbackState
import com.altair.modulecontrol.model.RobomasParams
import com.altair.modulecontrol.protocol.CanFrameEvent
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * DJI RoboMaster モーター (M3508 / M2006 / GM6020) のフィードバック解析・PID制御・フレーム集約を行うコントローラ
 */
class RobomasController {
    data class InternalState(
        var target: Double = 0.0,
        var angleInitialized: Boolean = false,
        var lastRawAngle: Int = 0,
        var totalCounts: Long = 0L,
        var feedback: RobomasFeedbackState = RobomasFeedbackState(),
        var velIntegral: Double = 0.0,
        var velPrevError: Double = 0.0,
        var posIntegral: Double = 0.0,
        var posPrevError: Double = 0.0,
        var lastPidTimeNs: Long = 0L
    )

    private val states = mutableMapOf<String, InternalState>()

    @Synchronized
    fun setTarget(moduleName: String, target: Double) {
        states.getOrPut(moduleName) { InternalState() }.target = target
    }

    @Synchronized
    fun getTarget(moduleName: String): Double = states[moduleName]?.target ?: 0.0

    @Synchronized
    fun resetZero(moduleName: String): RobomasFeedbackState {
        val st = states.getOrPut(moduleName) { InternalState() }
        st.totalCounts = 0L
        st.feedback = st.feedback.copy(angleDeg = 0.0)
        return st.feedback
    }

    @Synchronized
    fun emergencyStop() {
        states.values.forEach { st ->
            st.target = 0.0
            st.velIntegral = 0.0
            st.velPrevError = 0.0
            st.posIntegral = 0.0
            st.posPrevError = 0.0
        }
    }

    /**
     * 受信 CAN フレームから該当 RoboMaster モーターのフィードバックを更新する
     */
    @Synchronized
    fun applyFeedback(module: ModuleEntry, frame: CanFrameEvent): RobomasFeedbackState? {
        if (frame.direction != "RX" || frame.isExtended || frame.data.size < 8) return null
        val model = module.robomas?.motorModel ?: "m3508"
        val motorId = module.parsedRobomasMotorId()
        val (_, _, rxCanId) = robomasCanIds(model, motorId)
        if (frame.id.toInt() != rxCanId) return null

        val rawAngle = ((frame.data[0].toInt() and 0xFF) shl 8) or (frame.data[1].toInt() and 0xFF)
        val speedRpm = ((frame.data[2].toInt() shl 8) or (frame.data[3].toInt() and 0xFF)).toShort().toInt()
        val torqueCurrent = ((frame.data[4].toInt() shl 8) or (frame.data[5].toInt() and 0xFF)).toShort().toInt()
        val tempC = frame.data[6].toInt() and 0xFF

        val st = states.getOrPut(module.name) { InternalState() }
        if (!st.angleInitialized) {
            st.angleInitialized = true
            st.lastRawAngle = rawAngle
            st.totalCounts = rawAngle.toLong()
        } else {
            var diff = rawAngle - st.lastRawAngle
            if (diff > 4096) diff -= 8192
            if (diff < -4096) diff += 8192
            st.totalCounts += diff.toLong()
            st.lastRawAngle = rawAngle
        }

        val angleDeg = st.totalCounts * 360.0 / 8192.0
        st.feedback = st.feedback.copy(
            rawAngle = rawAngle,
            angleDeg = angleDeg,
            speedRpm = speedRpm,
            torqueCurrent = torqueCurrent,
            temperatureC = tempC,
            lastUpdatedMs = frame.timestampMs
        )
        return st.feedback
    }

    /**
     * 制御モードに応じた出力指令値 (int16) を計算する
     */
    @Synchronized
    fun computeOutput(module: ModuleEntry, nowNs: Long = System.nanoTime()): Int {
        val param = module.robomas ?: RobomasParams()
        val st = states.getOrPut(module.name) { InternalState() }
        val dt = if (st.lastPidTimeNs == 0L) {
            0.02
        } else {
            ((nowNs - st.lastPidTimeNs) / 1_000_000_000.0).coerceIn(0.0005, 0.1)
        }
        st.lastPidTimeNs = nowNs

        val out = computeOutputCore(param, st, dt)
        st.feedback = st.feedback.copy(outputCmd = out)
        return out
    }

    /**
     * 複数 RoboMaster モーターの出力を送信 CAN ID ごとに 8 バイトフレームへ集約する
     */
    fun buildAggregatedFrames(
        modules: List<ModuleEntry>,
        outputs: Map<String, Int>
    ): Map<Pair<String, Int>, ByteArray> {
        val frames = mutableMapOf<Pair<String, Int>, ByteArray>()
        for (mod in modules) {
            if (mod.type.lowercase() != "robomas") continue
            val model = mod.robomas?.motorModel ?: "m3508"
            val motorId = mod.parsedRobomasMotorId()
            val (txId, slot, _) = robomasCanIds(model, motorId)
            val key = mod.channel to txId
            val buf = frames.getOrPut(key) { ByteArray(8) }
            val cmd = outputs[mod.name] ?: 0
            buf[slot * 2] = ((cmd ushr 8) and 0xFF).toByte()
            buf[slot * 2 + 1] = (cmd and 0xFF).toByte()
        }
        return frames
    }

    companion object {
        /**
         * モデルとモーター ID から (送信 CAN ID, スロット番号 0..3, 受信 CAN ID) を返す
         */
        fun robomasCanIds(model: String, motorId: Int): Triple<Int, Int, Int> {
            val id = motorId.coerceIn(1, if (model == "gm6020") 7 else 8)
            return if (model == "gm6020") {
                if (id <= 4) {
                    Triple(0x1FF, id - 1, 0x204 + id)
                } else {
                    Triple(0x2FF, id - 5, 0x204 + id)
                }
            } else if (id <= 4) {
                Triple(0x200, id - 1, 0x200 + id)
            } else {
                Triple(0x1FF, id - 5, 0x200 + id)
            }
        }

        fun computeOutputCore(param: RobomasParams, st: InternalState, dt: Double): Int {
            val dir = if (param.direction < 0) -1.0 else 1.0
            val target = st.target * dir
            val hardLimit = if (param.motorModel == "gm6020" && param.controlMode != "current") {
                30000.0
            } else {
                16384.0
            }
            val maxOut = abs(param.maxOutput).coerceIn(0.0, hardLimit)

            val rawOut = when (param.controlMode) {
                "current", "voltage" -> {
                    st.velIntegral = 0.0
                    st.posIntegral = 0.0
                    target.coerceIn(-maxOut, maxOut)
                }
                "speed_pid" -> {
                    st.posIntegral = 0.0
                    val err = target - st.feedback.speedRpm.toDouble()
                    val deriv = (err - st.velPrevError) / dt
                    st.velPrevError = err
                    if (abs(param.velKi) > 1e-9) {
                        val maxI = maxOut / abs(param.velKi)
                        st.velIntegral = (st.velIntegral + err * dt).coerceIn(-maxI, maxI)
                    } else {
                        st.velIntegral = 0.0
                    }
                    (param.velKp * err + param.velKi * st.velIntegral + param.velKd * deriv)
                        .coerceIn(-maxOut, maxOut)
                }
                "position_pid" -> {
                    val posErr = target - st.feedback.angleDeg
                    val posDeriv = (posErr - st.posPrevError) / dt
                    st.posPrevError = posErr
                    val maxSpd = abs(param.maxSpeedRpm).coerceAtLeast(1.0)
                    if (abs(param.posKi) > 1e-9) {
                        val maxPi = maxSpd / abs(param.posKi)
                        st.posIntegral = (st.posIntegral + posErr * dt).coerceIn(-maxPi, maxPi)
                    } else {
                        st.posIntegral = 0.0
                    }
                    val targetRpm = (param.posKp * posErr + param.posKi * st.posIntegral + param.posKd * posDeriv)
                        .coerceIn(-maxSpd, maxSpd)

                    val velErr = targetRpm - st.feedback.speedRpm.toDouble()
                    val velDeriv = (velErr - st.velPrevError) / dt
                    st.velPrevError = velErr
                    if (abs(param.velKi) > 1e-9) {
                        val maxI = maxOut / abs(param.velKi)
                        st.velIntegral = (st.velIntegral + velErr * dt).coerceIn(-maxI, maxI)
                    } else {
                        st.velIntegral = 0.0
                    }
                    (param.velKp * velErr + param.velKi * st.velIntegral + param.velKd * velDeriv)
                        .coerceIn(-maxOut, maxOut)
                }
                else -> 0.0
            }
            return rawOut.roundToInt().coerceIn(-hardLimit.toInt(), hardLimit.toInt())
        }
    }
}
