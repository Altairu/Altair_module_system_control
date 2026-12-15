package com.altair.modulecontrol.controller

import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.RobStrideFeedbackState
import com.altair.modulecontrol.protocol.CanFrameEvent
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.roundToInt

/**
 * RobStride モーター (RS00〜RS06) のコマンド生成・フィードバック解析を行うコントローラ
 */
class RobStrideController {
    companion object {
        const val HOST_ID = 0xFD
        const val IDX_RUN_MODE = 0x7005
        const val IDX_IQ_REF = 0x7006
        const val IDX_SPD_REF = 0x700A
        const val IDX_LOC_REF = 0x7016
        const val IDX_LIMIT_SPD = 0x7017
        const val IDX_LIMIT_CUR = 0x7018

        fun getLimits(model: String): Triple<Double, Double, Double> = when (model.lowercase()) {
            "rs00" -> Triple(33.0, 14.0, 16.0)
            "rs02" -> Triple(44.0, 17.0, 23.0)
            "rs03" -> Triple(20.0, 60.0, 43.0)
            "rs04" -> Triple(15.0, 120.0, 90.0)
            "rs05" -> Triple(50.0, 5.5, 11.0)
            "rs06" -> Triple(50.0, 36.0, 50.0)
            else -> Triple(44.0, 17.0, 23.0) // rs01 既定
        }

        fun runModeValue(mode: String): Int = when (mode.lowercase()) {
            "mit" -> 0
            "pp" -> 1
            "speed" -> 2
            "current" -> 3
            "position", "csp" -> 5
            else -> 2
        }

        private fun floatToU16(v: Double, min: Double, max: Double): Int {
            val c = v.coerceIn(min, max)
            return (((c - min) * 65535.0) / (max - min)).roundToInt() and 0xFFFF
        }

        private fun u16ToFloat(v: Int, min: Double, max: Double): Double {
            return min + ((v and 0xFFFF).toDouble() / 65535.0) * (max - min)
        }

        fun encodeParamU8(motorId: Int, index: Int, value: Int): Pair<Long, ByteArray> {
            val cid = (18L shl 24) or (HOST_ID.toLong() shl 8) or (motorId and 0xFF).toLong()
            val data = ByteArray(8)
            data[0] = (index and 0xFF).toByte()
            data[1] = ((index shr 8) and 0xFF).toByte()
            data[4] = (value and 0xFF).toByte()
            return cid to data
        }

        fun encodeParamF32(motorId: Int, index: Int, value: Float): Pair<Long, ByteArray> {
            val cid = (18L shl 24) or (HOST_ID.toLong() shl 8) or (motorId and 0xFF).toLong()
            val buf = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
            buf.putShort(index.toShort())
            buf.putShort(0)
            buf.putFloat(value)
            return cid to buf.array()
        }

        fun encodeEnable(motorId: Int): Pair<Long, ByteArray> {
            val cid = (3L shl 24) or (HOST_ID.toLong() shl 8) or (motorId and 0xFF).toLong()
            return cid to ByteArray(8)
        }

        fun encodeStop(motorId: Int): Pair<Long, ByteArray> {
            val cid = (4L shl 24) or (HOST_ID.toLong() shl 8) or (motorId and 0xFF).toLong()
            return cid to ByteArray(8)
        }

        fun encodeZero(motorId: Int): Pair<Long, ByteArray> {
            val cid = (6L shl 24) or (HOST_ID.toLong() shl 8) or (motorId and 0xFF).toLong()
            val data = ByteArray(8)
            data[0] = 1
            return cid to data
        }

        fun encodeMit(
            motorId: Int,
            model: String,
            posRad: Double,
            velRadS: Double,
            kp: Double,
            kd: Double,
            torqueNm: Double
        ): Pair<Long, ByteArray> {
            val (vMax, tMax, _) = getLimits(model)
            val posU16 = floatToU16(posRad, -4.0 * PI, 4.0 * PI)
            val velU16 = floatToU16(velRadS, -vMax, vMax)
            val kpU16 = floatToU16(kp, 0.0, 500.0)
            val kdU16 = floatToU16(kd, 0.0, 5.0)
            val trqU16 = floatToU16(torqueNm, -tMax, tMax)
            val cid = (1L shl 24) or (trqU16.toLong() shl 8) or (motorId and 0xFF).toLong()
            val buf = ByteBuffer.allocate(8).order(ByteOrder.BIG_ENDIAN)
            buf.putShort(posU16.toShort())
            buf.putShort(velU16.toShort())
            buf.putShort(kpU16.toShort())
            buf.putShort(kdU16.toShort())
            return cid to buf.array()
        }
    }

    private val states = mutableMapOf<String, RobStrideFeedbackState>()

    @Synchronized
    fun applyFeedback(module: ModuleEntry, frame: CanFrameEvent): RobStrideFeedbackState? {
        if (frame.direction != "RX" || !frame.isExtended || frame.data.size < 8) return null
        val commType = ((frame.id shr 24) and 0x1FL).toInt()
        if (commType != 2) return null
        val rxMotorId = ((frame.id shr 8) and 0xFFL).toInt()
        if (rxMotorId != module.parsedRobostrideMotorId()) return null

        val fault = ((frame.id shr 16) and 0x3FL).toInt()
        val modeState = ((frame.id shr 22) and 0x03L).toInt()
        val model = module.robostride?.motorModel ?: "rs01"
        val (vMax, tMax, _) = getLimits(model)

        val posU16 = ((frame.data[0].toInt() and 0xFF) shl 8) or (frame.data[1].toInt() and 0xFF)
        val velU16 = ((frame.data[2].toInt() and 0xFF) shl 8) or (frame.data[3].toInt() and 0xFF)
        val trqU16 = ((frame.data[4].toInt() and 0xFF) shl 8) or (frame.data[5].toInt() and 0xFF)
        val tmpU16 = ((frame.data[6].toInt() and 0xFF) shl 8) or (frame.data[7].toInt() and 0xFF)

        val posRad = u16ToFloat(posU16, -4.0 * PI, 4.0 * PI)
        val fb = RobStrideFeedbackState(
            positionRad = posRad,
            positionDeg = Math.toDegrees(posRad),
            velocityRadS = u16ToFloat(velU16, -vMax, vMax),
            torqueNm = u16ToFloat(trqU16, -tMax, tMax),
            temperature = tmpU16.toDouble() / 10.0,
            fault = fault,
            modeState = modeState,
            online = true
        )
        states[module.name] = fb
        return fb
    }
}
