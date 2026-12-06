package com.altair.modulecontrol.ui

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.altair.modulecontrol.BuildConfig
import com.altair.modulecontrol.controller.ModuleController
import com.altair.modulecontrol.controller.RobomasController
import com.altair.modulecontrol.model.MddFeedbackState
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.ModulesConfig
import com.altair.modulecontrol.model.RobomasFeedbackState
import com.altair.modulecontrol.model.RobomasParams
import com.altair.modulecontrol.network.NetworkBinder
import com.altair.modulecontrol.network.NetworkInterfaceInfo
import com.altair.modulecontrol.network.NetworkMode
import com.altair.modulecontrol.protocol.CanConnectionStatus
import com.altair.modulecontrol.protocol.CanFrameEvent
import com.altair.modulecontrol.protocol.EthCanBridge
import com.altair.modulecontrol.repository.ConnectionSettings
import com.altair.modulecontrol.repository.ModuleConfigRepository
import com.altair.modulecontrol.updater.GitHubUpdater
import com.altair.modulecontrol.updater.UpdateCheckResult
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * アプリ全体の状態と各画面の操作を統括する ViewModel
 */
class MainViewModel(application: Application) : AndroidViewModel(application) {
    private val networkBinder = NetworkBinder(application)
    private val bridge = EthCanBridge(networkBinder)
    private val repository = ModuleConfigRepository(application)
    private val controller = ModuleController(bridge)
    private val robomasController = RobomasController()

    val connectionStatus: StateFlow<CanConnectionStatus> = bridge.status
    val networkInfo: StateFlow<NetworkInterfaceInfo> = networkBinder.interfaceInfo

    private val _connectionSettings = MutableStateFlow(repository.loadConnectionSettings())
    val connectionSettings: StateFlow<ConnectionSettings> = _connectionSettings.asStateFlow()

    private val _canLog = MutableStateFlow<List<CanFrameEvent>>(emptyList())
    val canLog: StateFlow<List<CanFrameEvent>> = _canLog.asStateFlow()

    private val _isMonitorPaused = MutableStateFlow(false)
    val isMonitorPaused: StateFlow<Boolean> = _isMonitorPaused.asStateFlow()

    private val _presets = MutableStateFlow(repository.listPresets())
    val presets: StateFlow<List<String>> = _presets.asStateFlow()

    private val _activePreset = MutableStateFlow(repository.getActivePresetName())
    val activePreset: StateFlow<String> = _activePreset.asStateFlow()

    private val _modulesConfig = MutableStateFlow(repository.loadPreset(_activePreset.value))
    val modulesConfig: StateFlow<ModulesConfig> = _modulesConfig.asStateFlow()

    private val _mddFeedbackMap = MutableStateFlow<Map<String, MddFeedbackState>>(emptyMap())
    val mddFeedbackMap: StateFlow<Map<String, MddFeedbackState>> = _mddFeedbackMap.asStateFlow()

    private val _robomasFeedbackMap = MutableStateFlow<Map<String, RobomasFeedbackState>>(emptyMap())
    val robomasFeedbackMap: StateFlow<Map<String, RobomasFeedbackState>> = _robomasFeedbackMap.asStateFlow()

    private val _updateState = MutableStateFlow<UpdateCheckResult?>(null)
    val updateState: StateFlow<UpdateCheckResult?> = _updateState.asStateFlow()

    private val _isCheckingUpdate = MutableStateFlow(false)
    val isCheckingUpdate: StateFlow<Boolean> = _isCheckingUpdate.asStateFlow()

    private val _downloadProgress = MutableStateFlow<Float?>(null)
    val downloadProgress: StateFlow<Float?> = _downloadProgress.asStateFlow()

    private val _uiMessage = MutableStateFlow<String?>(null)
    val uiMessage: StateFlow<String?> = _uiMessage.asStateFlow()

    init {
        viewModelScope.launch {
            bridge.frames.collect { frame ->
                if (!_isMonitorPaused.value) {
                    val current = _canLog.value
                    val next = (listOf(frame) + current).take(200)
                    _canLog.value = next
                }

                // MDD フィードバックの更新
                if (frame.direction == "RX" && !frame.isExtended) {
                    val mdds = _modulesConfig.value.modules.filter { it.type == "mdd" }
                    if (mdds.isNotEmpty()) {
                        val map = _mddFeedbackMap.value.toMutableMap()
                        var changed = false
                        for (mdd in mdds) {
                            val prev = map[mdd.name] ?: MddFeedbackState()
                            val updated = controller.applyMddFeedback(prev, mdd.parsedBaseId(), frame)
                            if (updated != null) {
                                map[mdd.name] = updated
                                changed = true
                            }
                        }
                        if (changed) {
                            _mddFeedbackMap.value = map
                        }
                    }

                    val robomasMods = _modulesConfig.value.modules.filter { it.type.lowercase() == "robomas" }
                    if (robomasMods.isNotEmpty()) {
                        val map = _robomasFeedbackMap.value.toMutableMap()
                        var changed = false
                        for (rm in robomasMods) {
                            val updated = robomasController.applyFeedback(rm, frame)
                            if (updated != null) {
                                map[rm.name] = updated
                                changed = true
                            }
                        }
                        if (changed) {
                            _robomasFeedbackMap.value = map
                        }
                    }
                }
            }
        }

        // RoboMaster 50Hz 制御ループ
        viewModelScope.launch {
            while (true) {
                delay(20)
                if (!connectionStatus.value.isConnected) continue
                val robomasMods = _modulesConfig.value.modules.filter { it.type.lowercase() == "robomas" }
                if (robomasMods.isEmpty()) continue

                val nowNs = System.nanoTime()
                val outputs = mutableMapOf<String, Int>()
                val fbMap = _robomasFeedbackMap.value.toMutableMap()
                for (rm in robomasMods) {
                    val out = robomasController.computeOutput(rm, nowNs)
                    outputs[rm.name] = out
                    fbMap[rm.name] = (fbMap[rm.name] ?: RobomasFeedbackState()).copy(outputCmd = out)
                }
                _robomasFeedbackMap.value = fbMap

                val frames = robomasController.buildAggregatedFrames(robomasMods, outputs)
                for ((key, payload) in frames) {
                    bridge.sendCanFrame(key.second, payload, key.first, isConfigFrame = false)
                }
            }
        }

        // アプリ起動時に自動でアップデートを確認する
        checkGitHubUpdate(silentIfLatest = true)
    }

    override fun onCleared() {
        super.onCleared()
        bridge.shutdown()
        networkBinder.release()
    }

    fun clearUiMessage() {
        _uiMessage.value = null
    }

    fun updateConnectionSettings(ip: String, port: Int, channel: String, mode: NetworkMode) {
        val next = ConnectionSettings(ip, port, channel, mode)
        _connectionSettings.value = next
        repository.saveConnectionSettings(next)
        bridge.setCanChannel(channel)
    }

    fun connect() {
        val s = _connectionSettings.value
        bridge.connect(s.ip, s.port, s.channel, s.networkMode)
    }

    fun disconnect() {
        bridge.disconnect()
    }

    fun toggleMonitorPause() {
        _isMonitorPaused.value = !_isMonitorPaused.value
    }

    fun clearCanLog() {
        _canLog.value = emptyList()
    }

    fun sendRawCanFrame(id: Int, data: ByteArray, isExtended: Boolean, channel: String) {
        if (isExtended) {
            bridge.sendExtendedFrame(id.toLong() and 0x1FFF_FFFFL, data, channel)
        } else {
            bridge.sendCanFrame(id, data, channel, isConfigFrame = false)
        }
    }

    fun sendMddConfig(module: ModuleEntry, params: MddParameters) {
        controller.sendMddConfig(module, params)
        // 設定変更を現在のプリセットにも反映
        val updatedModules = _modulesConfig.value.modules.map {
            if (it.name == module.name) it.copy(parameters = params) else it
        }
        saveCurrentConfig(_modulesConfig.value.copy(modules = updatedModules))
        _uiMessage.value = "${module.name} の PID / モード設定を送信しました"
    }

    fun sendMddTargets(module: ModuleEntry, targets: List<Double>) {
        controller.sendMddTargets(module, targets)
    }

    fun sendServoAngles(module: ModuleEntry, angles: List<Int>) {
        controller.sendServoAngles(module, angles)
    }

    fun sendSolenoidStates(module: ModuleEntry, states: List<Boolean>) {
        controller.sendSolenoidStates(module, states)
    }

    fun emergencyStop() {
        controller.emergencyStop(_modulesConfig.value.modules)
        robomasController.emergencyStop()
        _uiMessage.value = "非常停止: 全 MDD / RoboMaster の目標値を 0 に送信しました"
    }

    fun setRobomasTarget(moduleName: String, target: Double) {
        robomasController.setTarget(moduleName, target)
    }

    fun resetRobomasZero(moduleName: String) {
        val updated = robomasController.resetZero(moduleName)
        val map = _robomasFeedbackMap.value.toMutableMap()
        map[moduleName] = updated
        _robomasFeedbackMap.value = map
    }

    fun updateRobomasParams(module: ModuleEntry, params: RobomasParams) {
        val updatedModules = _modulesConfig.value.modules.map {
            if (it.name == module.name) it.copy(robomas = params) else it
        }
        saveCurrentConfig(_modulesConfig.value.copy(modules = updatedModules))
        _uiMessage.value = "${module.name} の RoboMaster 設定を保存しました"
    }

    fun selectPreset(name: String) {
        repository.setActivePresetName(name)
        _activePreset.value = name
        _modulesConfig.value = repository.loadPreset(name)
    }

    fun createPreset(name: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        repository.savePreset(trimmed, _modulesConfig.value)
        _presets.value = repository.listPresets()
        selectPreset(trimmed)
    }

    fun deletePreset(name: String) {
        if (repository.deletePreset(name)) {
            _presets.value = repository.listPresets()
            if (_activePreset.value == name) {
                selectPreset("default_profile")
            }
        }
    }

    fun resetToDefaultConfig() {
        val def = ModuleConfigRepository.defaultConfig()
        saveCurrentConfig(def)
        _uiMessage.value = "モジュール構成をデフォルトに戻しました"
    }

    fun addOrUpdateModule(entry: ModuleEntry, originalName: String? = null) {
        val list = _modulesConfig.value.modules.toMutableList()
        val idx = if (originalName != null) list.indexOfFirst { it.name == originalName } else -1
        if (idx >= 0) {
            list[idx] = entry
        } else {
            list.add(entry)
        }
        saveCurrentConfig(_modulesConfig.value.copy(modules = list))
    }

    fun deleteModule(name: String) {
        val list = _modulesConfig.value.modules.filterNot { it.name == name }
        saveCurrentConfig(_modulesConfig.value.copy(modules = list))
    }

    private fun saveCurrentConfig(config: ModulesConfig) {
        _modulesConfig.value = config
        repository.savePreset(_activePreset.value, config)
    }

    fun checkGitHubUpdate(silentIfLatest: Boolean = false) {
        viewModelScope.launch {
            _isCheckingUpdate.value = true
            val result = GitHubUpdater.checkForUpdate(BuildConfig.VERSION_NAME)
            if (!silentIfLatest || (result.updateAvailable && result.apkDownloadUrl != null)) {
                _updateState.value = result
            }
            _isCheckingUpdate.value = false
        }
    }

    fun dismissUpdateDialog() {
        _updateState.value = null
    }

    fun downloadAndInstallUpdate(context: Context, url: String) {
        viewModelScope.launch {
            _downloadProgress.value = 0f
            val res = GitHubUpdater.downloadAndInstallApk(context, url) { p ->
                _downloadProgress.value = p
            }
            _downloadProgress.value = null
            res.onFailure { e ->
                _uiMessage.value = "APK ダウンロード失敗: ${e.message}"
            }
        }
    }
}
