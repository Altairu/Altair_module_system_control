package com.altair.modulecontrol.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.TextButton
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Cable
import androidx.compose.material.icons.filled.ListAlt
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * Bottom Navigation で 4 画面を切り替えるメイン画面
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(viewModel: MainViewModel) {
    val context = LocalContext.current
    val status by viewModel.connectionStatus.collectAsState()
    val netInfo by viewModel.networkInfo.collectAsState()
    val connSettings by viewModel.connectionSettings.collectAsState()
    val canLog by viewModel.canLog.collectAsState()
    val isPaused by viewModel.isMonitorPaused.collectAsState()
    val modulesConfig by viewModel.modulesConfig.collectAsState()
    val mddFeedback by viewModel.mddFeedbackMap.collectAsState()
    val robomasFeedback by viewModel.robomasFeedbackMap.collectAsState()
    val robostrideFeedback by viewModel.robostrideFeedbackMap.collectAsState()
    val presets by viewModel.presets.collectAsState()
    val activePreset by viewModel.activePreset.collectAsState()
    val isCheckingUpdate by viewModel.isCheckingUpdate.collectAsState()
    val updateResult by viewModel.updateState.collectAsState()
    val downloadProgress by viewModel.downloadProgress.collectAsState()
    val uiMessage by viewModel.uiMessage.collectAsState()

    var selectedTab by remember { mutableIntStateOf(0) }
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(uiMessage) {
        val msg = uiMessage
        if (msg != null) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearUiMessage()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text("Altair Module Control", fontWeight = FontWeight.Bold) },
                actions = {
                    Text(
                        text = if (status.isConnected) "● 接続中" else "● 未接続",
                        color = if (status.isConnected) Color(0xFF4ADE80) else Color(0xFFF87171),
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(end = 16.dp)
                    )
                }
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    icon = { Icon(Icons.Default.Cable, contentDescription = null) },
                    label = { Text("接続") }
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.ListAlt, contentDescription = null) },
                    label = { Text("モニター") }
                )
                NavigationBarItem(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    icon = { Icon(Icons.Default.Build, contentDescription = null) },
                    label = { Text("テスト") }
                )
                NavigationBarItem(
                    selected = selectedTab == 3,
                    onClick = { selectedTab = 3 },
                    icon = { Icon(Icons.Default.Settings, contentDescription = null) },
                    label = { Text("設定") }
                )
                NavigationBarItem(
                    selected = selectedTab == 4,
                    onClick = { selectedTab = 4 },
                    icon = { Icon(Icons.Default.MenuBook, contentDescription = null) },
                    label = { Text("Wiki") }
                )
            }
        }
    ) { innerPadding ->
        Box(modifier = Modifier.padding(innerPadding)) {
            when (selectedTab) {
                0 -> ConnectionScreen(
                    settings = connSettings,
                    status = status,
                    networkInfo = netInfo,
                    onUpdateSettings = viewModel::updateConnectionSettings,
                    onConnect = viewModel::connect,
                    onDisconnect = viewModel::disconnect
                )
                1 -> CanMonitorScreen(
                    frames = canLog,
                    isPaused = isPaused,
                    onTogglePause = viewModel::toggleMonitorPause,
                    onClear = viewModel::clearCanLog,
                    onSendRaw = viewModel::sendRawCanFrame
                )
                2 -> ModuleTestScreen(
                    modules = modulesConfig.modules,
                    mddFeedbackMap = mddFeedback,
                    robomasFeedbackMap = robomasFeedback,
                    robostrideFeedbackMap = robostrideFeedback,
                    onSendMddConfig = viewModel::sendMddConfig,
                    onSendMddTargets = viewModel::sendMddTargets,
                    onSendServoAngles = viewModel::sendServoAngles,
                    onSendSolenoidStates = viewModel::sendSolenoidStates,
                    onSetRobomasTarget = viewModel::setRobomasTarget,
                    onUpdateRobomasParams = viewModel::updateRobomasParams,
                    onResetRobomasZero = viewModel::resetRobomasZero,
                    onSetRobostrideCommand = viewModel::setRobostrideCommand,
                    onUpdateRobostrideParams = viewModel::updateRobostrideParams,
                    onResetRobostrideZero = viewModel::resetRobostrideZero,
                    onEmergencyStop = viewModel::emergencyStop
                )
                3 -> SettingsScreen(
                    config = modulesConfig,
                    presets = presets,
                    activePreset = activePreset,
                    isCheckingUpdate = isCheckingUpdate,
                    updateResult = updateResult,
                    downloadProgress = downloadProgress,
                    onSelectPreset = viewModel::selectPreset,
                    onCreatePreset = viewModel::createPreset,
                    onDeletePreset = viewModel::deletePreset,
                    onResetDefault = viewModel::resetToDefaultConfig,
                    onAddOrUpdateModule = viewModel::addOrUpdateModule,
                    onDeleteModule = viewModel::deleteModule,
                    onCheckUpdate = viewModel::checkGitHubUpdate,
                    onDismissUpdate = viewModel::dismissUpdateDialog,
                    onInstallUpdate = { url -> viewModel.downloadAndInstallUpdate(context, url) }
                )
                4 -> WikiScreen()
            }
        }
    }

    val pendingUpdate = updateResult
    if (pendingUpdate != null) {
        AlertDialog(
            onDismissRequest = viewModel::dismissUpdateDialog,
            title = { Text("アップデート確認") },
            text = {
                Column {
                    Text(pendingUpdate.message)
                    if (pendingUpdate.releaseNotes.isNotBlank()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Text(pendingUpdate.releaseNotes, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                val url = pendingUpdate.apkDownloadUrl
                if (pendingUpdate.updateAvailable && url != null) {
                    Button(onClick = {
                        viewModel.dismissUpdateDialog()
                        viewModel.downloadAndInstallUpdate(context, url)
                    }) {
                        Text("ダウンロードして更新")
                    }
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissUpdateDialog) {
                    Text("閉じる")
                }
            }
        )
    }
}
