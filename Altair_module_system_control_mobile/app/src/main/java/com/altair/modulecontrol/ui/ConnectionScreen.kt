package com.altair.modulecontrol.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.altair.modulecontrol.network.NetworkInterfaceInfo
import com.altair.modulecontrol.network.NetworkMode
import com.altair.modulecontrol.protocol.CanConnectionStatus
import com.altair.modulecontrol.repository.ConnectionSettings

/**
 * 接続設定、ネットワークインターフェース選択、接続状態の管理画面
 */
@Composable
fun ConnectionScreen(
    settings: ConnectionSettings,
    status: CanConnectionStatus,
    networkInfo: NetworkInterfaceInfo,
    onUpdateSettings: (String, Int, String, NetworkMode) -> Unit,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit
) {
    var ipText by remember(settings.ip) { mutableStateOf(settings.ip) }
    var portText by remember(settings.port) { mutableStateOf(settings.port.toString()) }
    var selectedChannel by remember(settings.channel) { mutableStateOf(settings.channel) }
    var selectedMode by remember(settings.networkMode) { mutableStateOf(settings.networkMode) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // 接続ステータスカード
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("接続ステータス", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text(
                        text = if (status.isConnected) "接続中" else "未接続",
                        color = if (status.isConnected) Color(0xFF4ADE80) else Color(0xFFF87171),
                        fontWeight = FontWeight.Bold
                    )
                }
                Spacer(modifier = Modifier.height(6.dp))
                Text("対象: ${status.activePort}", style = MaterialTheme.typography.bodyMedium)
                if (status.errorMessage.isNotBlank()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(status.errorMessage, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
                if (status.warningMessage.isNotBlank()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(status.warningMessage, color = Color(0xFFFBBF24), style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        // ネットワークインターフェース検出状況
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("ネットワークインターフェース", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    "Wi-Fi: " + if (networkInfo.wifiAvailable) "有効 (${networkInfo.wifiIp ?: "IP取得中"})" else "未接続",
                    color = if (networkInfo.wifiAvailable) Color(0xFF4ADE80) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f)
                )
                Text(
                    "USB-C Ethernet: " + if (networkInfo.ethernetAvailable) "有効 (${networkInfo.ethernetIp ?: "IP取得中"})" else "未検出",
                    color = if (networkInfo.ethernetAvailable) Color(0xFF4ADE80) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f)
                )
                Spacer(modifier = Modifier.height(8.dp))
                NetworkMode.entries.forEach { mode ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        RadioButton(
                            selected = selectedMode == mode,
                            onClick = {
                                selectedMode = mode
                                onUpdateSettings(ipText, portText.toIntOrNull() ?: 5000, selectedChannel, mode)
                            }
                        )
                        Text(mode.label, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }

        // CAN-Ethernet 接続先設定
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("CAN to Ethernet 接続先", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

                OutlinedTextField(
                    value = ipText,
                    onValueChange = { ipText = it },
                    label = { Text("IP アドレス") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = portText,
                    onValueChange = { portText = it.filter { ch -> ch.isDigit() } },
                    label = { Text("TCP ポート") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                Text("CAN チャンネル", style = MaterialTheme.typography.bodyMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("can1" to "CAN1", "can2" to "CAN2", "both" to "CAN1+2").forEach { (ch, label) ->
                        FilterChip(
                            selected = selectedChannel == ch,
                            onClick = {
                                selectedChannel = ch
                                onUpdateSettings(ipText, portText.toIntOrNull() ?: 5000, ch, selectedMode)
                            },
                            label = { Text(label) }
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    Button(
                        onClick = {
                            onUpdateSettings(ipText, portText.toIntOrNull() ?: 5000, selectedChannel, selectedMode)
                            onConnect()
                        },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("接続")
                    }
                    OutlinedButton(
                        onClick = onDisconnect,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("切断")
                    }
                }
            }
        }

        // USB-C 直結時の案内
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text("USB-C イーサネット直結時のヒント", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    "ルーターを介さず CAN to イーサネット基板と直結する場合は、DHCP サーバーがないため Android の「設定 > ネットワークとインターネット > イーサネット」から固定 IP (例: 192.168.2.10 / サブネット 255.255.255.0) を設定してください。",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}
