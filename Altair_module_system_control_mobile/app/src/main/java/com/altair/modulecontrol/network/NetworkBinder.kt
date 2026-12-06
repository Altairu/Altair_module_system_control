package com.altair.modulecontrol.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.net.Inet4Address
import java.net.Socket

/**
 * 接続に使用するネットワークインターフェースの選択モード
 */
enum class NetworkMode(val label: String) {
    AUTO("自動 (USB Ethernet優先)"),
    WIFI_ONLY("Wi-Fi 固定"),
    ETHERNET_ONLY("USB-C Ethernet 固定")
}

/**
 * 検出されている Wi-Fi / Ethernet インターフェースの状態
 */
data class NetworkInterfaceInfo(
    val wifiAvailable: Boolean = false,
    val wifiIp: String? = null,
    val ethernetAvailable: Boolean = false,
    val ethernetIp: String? = null
)

/**
 * Wi-Fi および USB-C Ethernet ネットワークを監視し、
 * インターネット非接続ネットワークでもモバイルデータ通信へ逃げないよう
 * 対象 Network の SocketFactory 経由でソケットを生成するバインダ
 */
class NetworkBinder(context: Context) {
    private val connectivityManager =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    private val _interfaceInfo = MutableStateFlow(NetworkInterfaceInfo())
    val interfaceInfo: StateFlow<NetworkInterfaceInfo> = _interfaceInfo.asStateFlow()

    @Volatile
    private var wifiNetwork: Network? = null

    @Volatile
    private var ethernetNetwork: Network? = null

    private val wifiCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            wifiNetwork = network
            updateInfo()
        }

        override fun onLost(network: Network) {
            if (wifiNetwork == network) {
                wifiNetwork = null
            }
            updateInfo()
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
            if (wifiNetwork == network) {
                updateInfo()
            }
        }
    }

    private val ethernetCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            ethernetNetwork = network
            updateInfo()
        }

        override fun onLost(network: Network) {
            if (ethernetNetwork == network) {
                ethernetNetwork = null
            }
            updateInfo()
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
            if (ethernetNetwork == network) {
                updateInfo()
            }
        }
    }

    init {
        val wifiReq = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        val ethReq = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .build()

        runCatching { connectivityManager.registerNetworkCallback(wifiReq, wifiCallback) }
        runCatching { connectivityManager.registerNetworkCallback(ethReq, ethernetCallback) }
        updateInfo()
    }

    /**
     * 監視コールバックを解除する
     */
    fun release() {
        runCatching { connectivityManager.unregisterNetworkCallback(wifiCallback) }
        runCatching { connectivityManager.unregisterNetworkCallback(ethernetCallback) }
    }

    /**
     * 指定されたモードに応じて対象インターフェースにバインドされた Socket を生成する
     */
    fun createBoundSocket(mode: NetworkMode): Pair<Socket, String?> {
        val targetNetwork: Network? = when (mode) {
            NetworkMode.AUTO -> ethernetNetwork ?: wifiNetwork
            NetworkMode.WIFI_ONLY -> wifiNetwork
            NetworkMode.ETHERNET_ONLY -> ethernetNetwork
        }

        if (targetNetwork != null) {
            return runCatching {
                val sock = targetNetwork.socketFactory.createSocket()
                sock to null
            }.getOrElse { e ->
                Socket() to "ソケットバインド失敗 (${e.message})、通常ソケットで接続を試行します"
            }
        }

        val warning = when (mode) {
            NetworkMode.WIFI_ONLY -> "Wi-Fi ネットワークが検出されていません"
            NetworkMode.ETHERNET_ONLY -> "USB-C Ethernet が検出されていません"
            NetworkMode.AUTO -> "Wi-Fi / Ethernet が未検出のため通常ソケットを使用します"
        }
        return Socket() to warning
    }

    private fun extractIpv4(network: Network?): String? {
        network ?: return null
        val lp = runCatching { connectivityManager.getLinkProperties(network) }.getOrNull() ?: return null
        return lp.linkAddresses
            .mapNotNull { it.address as? Inet4Address }
            .firstOrNull()
            ?.hostAddress
    }

    private fun updateInfo() {
        _interfaceInfo.value = NetworkInterfaceInfo(
            wifiAvailable = wifiNetwork != null,
            wifiIp = extractIpv4(wifiNetwork),
            ethernetAvailable = ethernetNetwork != null,
            ethernetIp = extractIpv4(ethernetNetwork)
        )
    }
}
