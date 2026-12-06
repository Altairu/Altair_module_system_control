package com.altair.modulecontrol.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.altair.modulecontrol.protocol.CanFrameEvent

/**
 * CAN バスの送受信フレームをリアルタイム監視し、任意フレームを単発送信できる画面
 */
@Composable
fun CanMonitorScreen(
    frames: List<CanFrameEvent>,
    isPaused: Boolean,
    onTogglePause: () -> Unit,
    onClear: () -> Unit,
    onSendRaw: (Int, ByteArray, Boolean, String) -> Unit
) {
    var idFilter by remember { mutableStateOf("") }
    var channelFilter by remember { mutableStateOf("all") }
    var txIdText by remember { mutableStateOf("0x100") }
    var txDataText by remember { mutableStateOf("5A 5A 5A 5A 5A 5A") }
    var txExtended by remember { mutableStateOf(false) }

    val filtered = remember(frames, idFilter, channelFilter) {
        val fId = idFilter.trim().removePrefix("0x").removePrefix("0X").lowercase()
        frames.filter { ev ->
            val chOk = channelFilter == "all" || ev.channel == channelFilter
            val idHex = ev.id.toString(16).lowercase()
            val idOk = fId.isEmpty() || idHex.contains(fId)
            chOk && idOk
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        // フィルタ & コントロール
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth()
        ) {
            OutlinedTextField(
                value = idFilter,
                onValueChange = { idFilter = it },
                label = { Text("IDフィルタ (Hex)") },
                singleLine = true,
                modifier = Modifier.weight(1f)
            )
            OutlinedButton(onClick = onTogglePause) {
                Text(if (isPaused) "再開" else "一時停止")
            }
            OutlinedButton(onClick = onClear) {
                Text("クリア")
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("all" to "すべて", "can1" to "CAN1", "can2" to "CAN2").forEach { (ch, label) ->
                FilterChip(
                    selected = channelFilter == ch,
                    onClick = { channelFilter = ch },
                    label = { Text(label) }
                )
            }
        }

        // 任意フレーム送信パネル
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("単発送信", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = txIdText,
                        onValueChange = { txIdText = it },
                        label = { Text("CAN ID") },
                        singleLine = true,
                        modifier = Modifier.weight(0.4f)
                    )
                    OutlinedTextField(
                        value = txDataText,
                        onValueChange = { txDataText = it },
                        label = { Text("Data (Hex)") },
                        singleLine = true,
                        modifier = Modifier.weight(0.6f)
                    )
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = txExtended, onCheckedChange = { txExtended = it })
                        Text("拡張29bit", style = MaterialTheme.typography.bodySmall)
                    }
                    Button(onClick = {
                        val idVal = txIdText.trim().removePrefix("0x").removePrefix("0X").toIntOrNull(16) ?: return@Button
                        val bytes = txDataText.trim()
                            .split(Regex("[\\s,]+"))
                            .filter { it.isNotEmpty() }
                            .take(8)
                            .mapNotNull { it.toIntOrNull(16)?.toByte() }
                            .toByteArray()
                        onSendRaw(idVal, bytes, txExtended, "")
                    }) {
                        Text("送信")
                    }
                }
            }
        }

        // フレーム一覧
        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            items(filtered) { ev ->
                val hexData = ev.data.joinToString(" ") { "%02X".format(it) }
                val idStr = "0x%03X".format(ev.id)
                val dirColor = if (ev.direction == "TX") Color(0xFF38BDF8) else Color(0xFF4ADE80)
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "${ev.direction} [${ev.channel.uppercase()}] $idStr",
                            color = dirColor,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = hexData,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp
                        )
                    }
                }
            }
        }
    }
}
