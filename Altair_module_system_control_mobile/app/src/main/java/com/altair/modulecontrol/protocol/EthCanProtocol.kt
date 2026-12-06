package com.altair.modulecontrol.protocol

/**
 * 送受信 CAN フレームイベント
 */
data class CanFrameEvent(
    val direction: String, // "TX" または "RX"
    val channel: String,   // "can1", "can2", "both"
    val id: Long,
    val isExtended: Boolean,
    val dlc: Int,
    val data: ByteArray,
    val timestampMs: Long = System.currentTimeMillis()
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is CanFrameEvent) return false
        return direction == other.direction &&
            channel == other.channel &&
            id == other.id &&
            isExtended == other.isExtended &&
            dlc == other.dlc &&
            data.contentEquals(other.data)
    }

    override fun hashCode(): Int {
        var result = direction.hashCode()
        result = 31 * result + channel.hashCode()
        result = 31 * result + id.hashCode()
        result = 31 * result + isExtended.hashCode()
        result = 31 * result + dlc
        result = 31 * result + data.contentHashCode()
        return result
    }
}

/**
 * Ethernet-CAN (LANtoCAN: STM32 + W5500) Analyzer Mode バイナリプロトコル
 * デスクトップ版 src/eth_can_bridge.rs と同一仕様
 */
object EthCanProtocol {
    const val ANALYZER_RX_SIZE = 60
    const val ANALYZER_TX_SIZE = 20
    const val ANALYZER_EXT_TX_SIZE = 30

    /**
     * 標準 11bit CAN フレームを 20 バイト固定長パケットへエンコードする
     */
    fun encodeStandardTx(
        id: Int,
        data: ByteArray,
        sendCan1: Boolean,
        sendCan2: Boolean
    ): ByteArray {
        val standardId = id and 0x7FF
        val dlc = minOf(data.size, 8)
        val payload = ByteArray(ANALYZER_TX_SIZE)

        if (sendCan1) {
            payload[0] = ((standardId ushr 8) and 0xFF).toByte()
            payload[1] = (standardId and 0xFF).toByte()
            for (i in 0 until dlc) {
                payload[2 + i] = data[i]
            }
        }
        if (sendCan2) {
            payload[10] = ((standardId ushr 8) and 0xFF).toByte()
            payload[11] = (standardId and 0xFF).toByte()
            for (i in 0 until dlc) {
                payload[12 + i] = data[i]
            }
        }
        return payload
    }

    /**
     * 拡張 29bit CAN フレームを 30 バイト固定長パケットへエンコードする
     */
    fun encodeExtendedTx(
        extId: Long,
        data: ByteArray,
        sendCan1: Boolean,
        sendCan2: Boolean
    ): ByteArray {
        val eid = extId and 0x1FFF_FFFFL
        val dlc = minOf(data.size, 8)
        val payload = ByteArray(ANALYZER_EXT_TX_SIZE)
        payload[20] = 0xEE.toByte()

        if (sendCan1) {
            payload[0] = ((dlc and 0x0F) shl 4).toByte()
            payload[21] = (payload[21].toInt() or 0x01).toByte()
            payload[22] = ((eid ushr 24) and 0xFF).toByte()
            payload[23] = ((eid ushr 16) and 0xFF).toByte()
            payload[24] = ((eid ushr 8) and 0xFF).toByte()
            payload[25] = (eid and 0xFF).toByte()
            for (i in 0 until dlc) {
                payload[2 + i] = data[i]
            }
        }
        if (sendCan2) {
            payload[10] = ((dlc and 0x0F) shl 4).toByte()
            payload[21] = (payload[21].toInt() or 0x02).toByte()
            payload[26] = ((eid ushr 24) and 0xFF).toByte()
            payload[27] = ((eid ushr 16) and 0xFF).toByte()
            payload[28] = ((eid ushr 8) and 0xFF).toByte()
            payload[29] = (eid and 0xFF).toByte()
            for (i in 0 until dlc) {
                payload[12 + i] = data[i]
            }
        }
        return payload
    }

    /**
     * 60 バイト受信パケットから CAN1 / CAN2 の受信フレームを復元する
     */
    fun decodeRxPacket(buf: ByteArray, timestampMs: Long = System.currentTimeMillis()): List<CanFrameEvent> {
        if (buf.size < ANALYZER_RX_SIZE) return emptyList()
        val frames = ArrayList<CanFrameEvent>(2)

        // 1. CAN1 受信フレーム (オフセット 0..9 + 拡張ID 20..22)
        val can1Ext = (buf[20].toInt() and 0x80) != 0
        val can1Id: Long = if (can1Ext) {
            (((buf[20].toInt() and 0x1F).toLong()) shl 24) or
                (((buf[21].toInt() and 0xFF).toLong()) shl 16) or
                (((buf[22].toInt() and 0xFF).toLong()) shl 8) or
                ((buf[1].toInt() and 0xFF).toLong())
        } else {
            ((((buf[0].toInt() and 0xFF) shl 8) or (buf[1].toInt() and 0xFF)) and 0x7FF).toLong()
        }
        if (can1Id != 0L || can1Ext) {
            frames.add(
                CanFrameEvent(
                    direction = "RX",
                    channel = "can1",
                    id = can1Id,
                    isExtended = can1Ext,
                    dlc = 8,
                    data = buf.copyOfRange(2, 10),
                    timestampMs = timestampMs
                )
            )
        }

        // 2. CAN2 受信フレーム (オフセット 10..19 + 拡張ID 40..42)
        val can2Ext = (buf[40].toInt() and 0x80) != 0
        val can2Id: Long = if (can2Ext) {
            (((buf[40].toInt() and 0x1F).toLong()) shl 24) or
                (((buf[41].toInt() and 0xFF).toLong()) shl 16) or
                (((buf[42].toInt() and 0xFF).toLong()) shl 8) or
                ((buf[11].toInt() and 0xFF).toLong())
        } else {
            ((((buf[10].toInt() and 0xFF) shl 8) or (buf[11].toInt() and 0xFF)) and 0x7FF).toLong()
        }
        if (can2Id != 0L || can2Ext) {
            frames.add(
                CanFrameEvent(
                    direction = "RX",
                    channel = "can2",
                    id = can2Id,
                    isExtended = can2Ext,
                    dlc = 8,
                    data = buf.copyOfRange(12, 20),
                    timestampMs = timestampMs
                )
            )
        }

        return frames
    }
}
