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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.altair.modulecontrol.BuildConfig
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.ModulesConfig
import com.altair.modulecontrol.model.RobomasParams
import com.altair.modulecontrol.model.RobStrideParams
import com.altair.modulecontrol.updater.UpdateCheckResult

/**
 * モジュール設定、プリセット管理、および GitHub アップデート確認画面
 */
@Composable
fun SettingsScreen(
    config: ModulesConfig,
    presets: List<String>,
    activePreset: String,
    isCheckingUpdate: Boolean,
    updateResult: UpdateCheckResult?,
    downloadProgress: Float?,
    onSelectPreset: (String) -> Unit,
    onCreatePreset: (String) -> Unit,
    onDeletePreset: (String) -> Unit,
    onResetDefault: () -> Unit,
    onAddOrUpdateModule: (ModuleEntry, String?) -> Unit,
    onDeleteModule: (String) -> Unit,
    onCheckUpdate: () -> Unit,
    onDismissUpdate: () -> Unit,
    onInstallUpdate: (String) -> Unit
) {
    val context = LocalContext.current
    var newPresetName by remember { mutableStateOf("") }
    var editingModule by remember { mutableStateOf<ModuleEntry?>(null) }
    var showAddDialog by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // アプリ情報と GitHub アップデート
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("アプリ情報 / アップデート", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Text("現在のバージョン: v${BuildConfig.VERSION_NAME}")
                Button(
                    onClick = onCheckUpdate,
                    enabled = !isCheckingUpdate,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(if (isCheckingUpdate) "確認中..." else "GitHub からアップデートを確認")
                }
                if (downloadProgress != null) {
                    Text("APK ダウンロード中... ${(downloadProgress * 100).toInt()}%")
                    LinearProgressIndicator(progress = { downloadProgress }, modifier = Modifier.fillMaxWidth())
                }
            }
        }

        // プリセット管理
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("プリセット管理", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    presets.forEach { preset ->
                        FilterChip(
                            selected = preset == activePreset,
                            onClick = { onSelectPreset(preset) },
                            label = { Text(preset) }
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = newPresetName,
                        onValueChange = { newPresetName = it },
                        label = { Text("新規プリセット名") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    Button(onClick = {
                        onCreatePreset(newPresetName)
                        newPresetName = ""
                    }) {
                        Text("保存")
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onResetDefault) {
                        Text("デフォルトに戻す")
                    }
                    if (activePreset != "default_profile") {
                        OutlinedButton(onClick = { onDeletePreset(activePreset) }) {
                            Text("このプリセットを削除")
                        }
                    }
                }
            }
        }

        // モジュール一覧
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("登録モジュール", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Button(onClick = { showAddDialog = true }) {
                        Text("追加")
                    }
                }

                config.modules.forEach { mod ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("${mod.name} (${mod.type.uppercase()})", fontWeight = FontWeight.Bold)
                                Text("Base ID: ${mod.baseId}", style = MaterialTheme.typography.bodySmall)
                                if (mod.description.isNotBlank()) {
                                    Text(mod.description, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                TextButton(onClick = { editingModule = mod }) {
                                    Text("編集")
                                }
                                TextButton(onClick = { onDeleteModule(mod.name) }) {
                                    Text("削除", color = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showAddDialog || editingModule != null) {
        ModuleEditDialog(
            initial = editingModule,
            onDismiss = {
                showAddDialog = false
                editingModule = null
            },
            onSave = { entry ->
                onAddOrUpdateModule(entry, editingModule?.name)
                showAddDialog = false
                editingModule = null
            }
        )
    }

    if (updateResult != null) {
        AlertDialog(
            onDismissRequest = onDismissUpdate,
            title = { Text("アップデート確認") },
            text = {
                Column {
                    Text(updateResult.message)
                    if (updateResult.releaseNotes.isNotBlank()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(updateResult.releaseNotes, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                val url = updateResult.apkDownloadUrl
                if (updateResult.updateAvailable && url != null) {
                    Button(onClick = {
                        onDismissUpdate()
                        onInstallUpdate(url)
                    }) {
                        Text("ダウンロードして更新")
                    }
                }
            },
            dismissButton = {
                TextButton(onClick = onDismissUpdate) {
                    Text("閉じる")
                }
            }
        )
    }
}

@Composable
private fun ModuleEditDialog(
    initial: ModuleEntry?,
    onDismiss: () -> Unit,
    onSave: (ModuleEntry) -> Unit
) {
    var name by remember { mutableStateOf(initial?.name ?: "") }
    var type by remember { mutableStateOf(initial?.type ?: "mdd") }
    var baseId by remember { mutableStateOf(initial?.baseId ?: "0x200") }
    var description by remember { mutableStateOf(initial?.description ?: "") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "モジュール追加" else "モジュール編集") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("名前") }, singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("mdd", "servo", "solenoid", "robomas", "robostride").forEach { t ->
                        FilterChip(
                            selected = type == t,
                            onClick = {
                                type = t
                                if (initial == null && (t == "robomas" || t == "robostride")) baseId = "1"
                            },
                            label = {
                                Text(
                                    when (t) {
                                        "robomas" -> "RM"
                                        "robostride" -> "RS"
                                        else -> t.uppercase()
                                    }
                                )
                            }
                        )
                    }
                }
                OutlinedTextField(
                    value = baseId,
                    onValueChange = { baseId = it },
                    label = {
                        Text(
                            when (type) {
                                "robomas" -> "モーター ID (1〜8)"
                                "robostride" -> "モーター ID (1〜127)"
                                else -> "Base ID (Hex)"
                            }
                        )
                    },
                    singleLine = true
                )
                OutlinedTextField(value = description, onValueChange = { description = it }, label = { Text("説明") }, singleLine = true)
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (name.isBlank()) return@Button
                    val params = if (type == "mdd") (initial?.parameters ?: MddParameters()) else null
                    val rmParams = if (type == "robomas") (initial?.robomas ?: RobomasParams()) else null
                    val rsParams = if (type == "robostride") (initial?.robostride ?: RobStrideParams()) else null
                    onSave(
                        ModuleEntry(
                            name = name.trim(),
                            type = type,
                            baseId = baseId.trim(),
                            description = description.trim(),
                            parameters = params,
                            robomas = rmParams,
                            robostride = rsParams
                        )
                    )
                }
            ) {
                Text("保存")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル")
            }
        }
    )
}
