package com.altair.modulecontrol.protocol

import com.altair.modulecontrol.network.NetworkBinder
import com.altair.modulecontrol.network.NetworkMode
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.ArrayDeque

/**
 * 現在の CAN 接続状態
 */
data class CanConnectionStatus(
    val isConnected: Boolean = false,
    val activePort: String = "192.168.2.123:5000 [CAN1]",
    val errorMessage: String = "",
    val warningMessage: String = ""
)

private data class TxQueueItem(
    val canId: Long,
    val isExtended: Boolean,
    val sendToCan1: Boolean,
    val sendToCan2: Boolean,
    val isConfigFrame: Boolean,
    val payload: ByteArray,
    val dlc: Int,
    val rawData: ByteArray
)

/**
 * Ethernet-CAN (LANtoCAN: STM32 + W5500) Analyzer Mode TCP ブリッジ
 * src/eth_can_bridge.rs と同一の送信タイミング制御および再接続ロジックを実装
 */
class EthCanBridge(private val networkBinder: NetworkBinder) {
    private val lock = Any()

    private var targetIp: String = "192.168.2.123"
    private var targetPort: Int = 5000
    private var canChannel: String = "can1"
    private var networkMode: NetworkMode = NetworkMode.AUTO
    private var isConnected: Boolean = false
    private var autoReconnect: Boolean = false
    private var forceReconnect: Boolean = false
    private var forceDisconnect: Boolean = false
    private var lastError: String = ""
    private var lastWarning: String = ""
    private val txQueue = ArrayDeque<TxQueueItem>()

    private val _status = MutableStateFlow(CanConnectionStatus())
    val status: StateFlow<CanConnectionStatus> = _status.asStateFlow()

    private val _frames = MutableSharedFlow<CanFrameEvent>(extraBufferCapacity = 256)
    val frames: SharedFlow<CanFrameEvent> = _frames.asSharedFlow()

    @Volatile
    private var running = true

    private val workerThread = Thread({ runWorker() }, "EthCanBridgeWorker").apply {
        isDaemon = true
        start()
    }

    fun normalizeChannel(ch: String): String {
        return when (ch.trim().lowercase()) {
            "can2" -> "can2"
            "both" -> "both"
            else -> "can1"
        }
    }

    private fun formatActivePort(ip: String, port: Int, ch: String): String {
        val label = when (ch) {
            "can2" -> "CAN2"
            "both" -> "CAN1+2"
            else -> "CAN1"
        }
        return "$ip:$port [$label]"
    }

    private fun publishStatusLocked() {
        _status.value = CanConnectionStatus(
            isConnected = isConnected,
            activePort = formatActivePort(targetIp, targetPort, canChannel),
            errorMessage = lastError,
            warningMessage = lastWarning
        )
    }

    /**
     * CAN チャンネルを変更する
     */
    fun setCanChannel(channel: String): String {
        val normalized = normalizeChannel(channel)
        synchronized(lock) {
            canChannel = normalized
            txQueue.clear()
            publishStatusLocked()
        }
        return normalized
    }

    /**
     * 指定先へ接続要求を出す
     */
    fun connect(ip: String, port: Int, channel: String, mode: NetworkMode) {
        synchronized(lock) {
            targetIp = ip.trim()
            targetPort = port
            canChannel = normalizeChannel(channel)
            networkMode = mode
            autoReconnect = true
            forceDisconnect = false
            forceReconnect = true
            lastError = ""
            lastWarning = ""
            txQueue.clear()
            publishStatusLocked()
        }
    }

    /**
     * 手動切断
     */
    fun disconnect() {
        synchronized(lock) {
            autoReconnect = false
            forceDisconnect = true
            isConnected = false
            lastError = ""
            lastWarning = ""
            txQueue.clear()
            publishStatusLocked()
        }
    }

    /**
     * 標準 11bit CAN フレームを送信キューへ登録する
     */
    fun sendCanFrame(
        id: Int,
        data: ByteArray,
        channel: String = "",
        isConfigFrame: Boolean = false
    ) {
        val standardId = id and 0x7FF
        if (standardId == 0) return

        val dlc = minOf(data.size, 8)
        val raw = data.copyOf(dlc)

        synchronized(lock) {
            if (!isConnected) return
            val effChannel = if (channel.isBlank()) canChannel else normalizeChannel(channel)
            val sendCan1 = effChannel == "can1" || effChannel == "both"
            val sendCan2 = effChannel == "can2" || effChannel == "both"
            val payload = EthCanProtocol.encodeStandardTx(standardId, raw, sendCan1, sendCan2)

            val item = TxQueueItem(
                canId = standardId.toLong(),
                isExtended = false,
                sendToCan1 = sendCan1,
                sendToCan2 = sendCan2,
                isConfigFrame = isConfigFrame,
                payload = payload,
                dlc = dlc,
                rawData = raw
            )

            if (isConfigFrame) {
                val iter = txQueue.iterator()
                while (iter.hasNext()) {
                    val existing = iter.next()
                    if (existing.isConfigFrame &&
                        existing.canId == item.canId &&
                        existing.sendToCan1 == item.sendToCan1 &&
                        existing.sendToCan2 == item.sendToCan2
                    ) {
                        iter.remove()
                    }
                }
                // STM32 側の 1ms 割り込みで確実に拾わせるため 3 回連続で積む
                repeat(3) { txQueue.addLast(item) }
            } else {
                // 周期制御フレームは同一 ID/ch の未送信分を最新値で上書きして遅延蓄積を防ぐ
                val existing = txQueue.firstOrNull {
                    !it.isConfigFrame &&
                        it.canId == item.canId &&
                        it.sendToCan1 == item.sendToCan1 &&
                        it.sendToCan2 == item.sendToCan2
                }
                if (existing != null) {
                    txQueue.remove(existing)
                    txQueue.addLast(item)
                    return
                }
                if (txQueue.size >= 64) {
                    val oldestNormal = txQueue.firstOrNull { !it.isConfigFrame }
                    if (oldestNormal != null) {
                        txQueue.remove(oldestNormal)
                    }
                }
                txQueue.addLast(item)
            }
        }
    }

    /**
     * 拡張 29bit CAN フレームを送信キューへ登録する
     */
    fun sendExtendedFrame(extId: Long, data: ByteArray, channel: String = "") {
        val eid = extId and 0x1FFF_FFFFL
        val dlc = minOf(data.size, 8)
        val raw = data.copyOf(dlc)

        synchronized(lock) {
            if (!isConnected) return
            val effChannel = if (channel.isBlank()) canChannel else normalizeChannel(channel)
            val sendCan1 = effChannel == "can1" || effChannel == "both"
            val sendCan2 = effChannel == "can2" || effChannel == "both"
            val payload = EthCanProtocol.encodeExtendedTx(eid, raw, sendCan1, sendCan2)

            if (txQueue.size >= 128) {
                txQueue.removeFirst()
            }
            txQueue.addLast(
                TxQueueItem(
                    canId = eid,
                    isExtended = true,
                    sendToCan1 = sendCan1,
                    sendToCan2 = sendCan2,
                    isConfigFrame = false,
                    payload = payload,
                    dlc = dlc,
                    rawData = raw
                )
            )
        }
    }

    fun shutdown() {
        running = false
        workerThread.interrupt()
    }

    private fun runWorker() {
        var socket: Socket? = null
        val rxBuffer = ByteArray(EthCanProtocol.ANALYZER_RX_SIZE)
        var bufferFilled = 0

        val lastRxId = LongArray(2)
        val lastRxData = Array(2) { ByteArray(8) }
        val lastRxPublishNs = LongArray(2)

        var lastWireSendNs = 0L
        var lastConfigTxNs = 0L
        var lastSentConfigId: Long? = null
        var lastReconnectAttemptMs = 0L

        while (running) {
            var doDisconnect: Boolean
            var doReconnect: Boolean
            var autoReconn: Boolean
            var ip: String
            var port: Int
            var mode: NetworkMode

            synchronized(lock) {
                doDisconnect = forceDisconnect
                doReconnect = forceReconnect
                if (forceDisconnect) forceDisconnect = false
                autoReconn = autoReconnect
                ip = targetIp
                port = targetPort
                mode = networkMode
            }

            if (doDisconnect) {
                runCatching { socket?.close() }
                socket = null
                bufferFilled = 0
                synchronized(lock) {
                    isConnected = false
                    publishStatusLocked()
                }
            }

            val nowMs = System.currentTimeMillis()
            if (doReconnect || (socket == null && autoReconn && nowMs - lastReconnectAttemptMs >= 1500L)) {
                lastReconnectAttemptMs = nowMs
                runCatching { socket?.close() }
                socket = null
                bufferFilled = 0
                lastRxId[0] = 0L
                lastRxId[1] = 0L

                val (candidate, warning) = networkBinder.createBoundSocket(mode)
                try {
                    candidate.connect(InetSocketAddress(ip, port), 1000)
                    candidate.tcpNoDelay = true
                    candidate.soTimeout = 2
                    socket = candidate
                    lastSentConfigId = null
                    synchronized(lock) {
                        isConnected = true
                        forceReconnect = false
                        lastError = ""
                        lastWarning = warning ?: ""
                        publishStatusLocked()
                    }
                } catch (e: Exception) {
                    runCatching { candidate.close() }
                    synchronized(lock) {
                        isConnected = false
                        if (doReconnect) {
                            forceReconnect = false
                            lastError = "接続エラー: ${e.message ?: e.javaClass.simpleName}"
                            lastWarning = warning ?: ""
                            publishStatusLocked()
                        }
                    }
                }
            }

            val activeSock = socket
            var disconnectedErr: String? = null
            var didWork = false

            if (activeSock != null) {
                // 1. 受信処理 (60 バイト固定長パケット)
                try {
                    val input = activeSock.getInputStream()
                    while (true) {
                        val remaining = EthCanProtocol.ANALYZER_RX_SIZE - bufferFilled
                        val readBytes = input.read(rxBuffer, bufferFilled, remaining)
                        if (readBytes == -1) {
                            disconnectedErr = "TCP接続が切断されました"
                            break
                        }
                        if (readBytes > 0) {
                            didWork = true
                            bufferFilled += readBytes
                            if (bufferFilled >= EthCanProtocol.ANALYZER_RX_SIZE) {
                                bufferFilled = 0
                                val decoded = EthCanProtocol.decodeRxPacket(rxBuffer, System.currentTimeMillis())
                                val nowNs = System.nanoTime()
                                for (frame in decoded) {
                                    val idx = if (frame.channel == "can2") 1 else 0
                                    val changed = frame.id != lastRxId[idx] || !frame.data.contentEquals(lastRxData[idx])
                                    val elapsedMs = (nowNs - lastRxPublishNs[idx]) / 1_000_000.0
                                    if (changed || elapsedMs >= 9.0) {
                                        lastRxId[idx] = frame.id
                                        lastRxData[idx] = frame.data
                                        lastRxPublishNs[idx] = nowNs
                                        _frames.tryEmit(frame)
                                    }
                                }
                            }
                        }
                    }
                } catch (_: SocketTimeoutException) {
                    // ポーリングタイムアウトは正常
                } catch (e: IOException) {
                    disconnectedErr = "TCP受信エラー: ${e.message ?: "IOException"}"
                }

                // 2. 送信 / ポーリング処理
                if (disconnectedErr == null) {
                    val nowNs = System.nanoTime()
                    val sinceLastSendMs = (nowNs - lastWireSendNs) / 1_000_000.0
                    val sinceConfigTxMs = (nowNs - lastConfigTxNs) / 1_000_000.0

                    var nextItem: TxQueueItem? = null
                    var queueEmpty = false

                    synchronized(lock) {
                        val front = txQueue.firstOrNull()
                        if (front != null) {
                            val needConfigHold = lastSentConfigId != null && front.canId != lastSentConfigId
                            if (!needConfigHold || sinceConfigTxMs >= 8.0) {
                                val minInterval = if (front.isConfigFrame || lastSentConfigId != null) 2.5 else 0.5
                                if (sinceLastSendMs >= minInterval) {
                                    nextItem = txQueue.removeFirst()
                                }
                            }
                        } else {
                            queueEmpty = true
                        }
                    }

                    var wirePayload: ByteArray? = null
                    var isConfigTx = false
                    var sentCanId: Long? = null
                    var txEvent: CanFrameEvent? = null

                    val item = nextItem
                    if (item != null) {
                        wirePayload = item.payload
                        isConfigTx = item.isConfigFrame
                        sentCanId = item.canId
                        val ch = when {
                            item.sendToCan1 && item.sendToCan2 -> "both"
                            item.sendToCan2 -> "can2"
                            else -> "can1"
                        }
                        txEvent = CanFrameEvent(
                            direction = "TX",
                            channel = ch,
                            id = item.canId,
                            isExtended = item.isExtended,
                            dlc = item.dlc,
                            data = item.rawData
                        )
                    } else if (queueEmpty && sinceLastSendMs >= 5.0 && sinceConfigTxMs >= 15.0) {
                        wirePayload = ByteArray(EthCanProtocol.ANALYZER_TX_SIZE)
                    }

                    if (wirePayload != null) {
                        try {
                            val out = activeSock.getOutputStream()
                            out.write(wirePayload)
                            out.flush()
                            didWork = true
                            lastWireSendNs = nowNs
                            if (isConfigTx) {
                                lastConfigTxNs = nowNs
                                lastSentConfigId = sentCanId
                            } else {
                                lastSentConfigId = null
                            }
                            if (txEvent != null) {
                                _frames.tryEmit(txEvent)
                            }
                        } catch (e: IOException) {
                            disconnectedErr = "TCP送信エラー: ${e.message ?: "IOException"}"
                        }
                    }
                }
            }

            if (disconnectedErr != null) {
                runCatching { socket?.close() }
                socket = null
                bufferFilled = 0
                lastSentConfigId = null
                synchronized(lock) {
                    isConnected = false
                    lastError = disconnectedErr
                    publishStatusLocked()
                }
            }

            try {
                if (socket == null) {
                    Thread.sleep(10)
                } else if (!didWork) {
                    Thread.sleep(1)
                }
            } catch (_: InterruptedException) {
                break
            }
        }

        runCatching { socket?.close() }
    }
}
