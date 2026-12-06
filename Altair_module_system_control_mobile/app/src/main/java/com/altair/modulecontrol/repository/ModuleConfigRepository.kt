package com.altair.modulecontrol.repository

import android.content.Context
import com.altair.modulecontrol.model.MddParameters
import com.altair.modulecontrol.model.ModuleEntry
import com.altair.modulecontrol.model.ModulesConfig
import com.altair.modulecontrol.model.MotorParams
import com.altair.modulecontrol.network.NetworkMode
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File

/**
 * 接続設定の永続化モデル
 */
data class ConnectionSettings(
    val ip: String = "192.168.2.123",
    val port: Int = 5000,
    val channel: String = "can1",
    val networkMode: NetworkMode = NetworkMode.AUTO
)

/**
 * モジュール構成プリセットおよび接続設定の保存・読み込みを担うリポジトリ
 */
class ModuleConfigRepository(context: Context) {
    private val prefs = context.getSharedPreferences("altair_prefs", Context.MODE_PRIVATE)
    private val presetsDir = File(context.filesDir, "presets").apply { mkdirs() }

    private val json = Json {
        prettyPrint = true
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    fun loadConnectionSettings(): ConnectionSettings {
        val ip = prefs.getString("target_ip", "192.168.2.123") ?: "192.168.2.123"
        val port = prefs.getInt("target_port", 5000)
        val ch = prefs.getString("can_channel", "can1") ?: "can1"
        val modeName = prefs.getString("network_mode", NetworkMode.AUTO.name) ?: NetworkMode.AUTO.name
        val mode = runCatching { NetworkMode.valueOf(modeName) }.getOrDefault(NetworkMode.AUTO)
        return ConnectionSettings(ip, port, ch, mode)
    }

    fun saveConnectionSettings(settings: ConnectionSettings) {
        prefs.edit()
            .putString("target_ip", settings.ip)
            .putInt("target_port", settings.port)
            .putString("can_channel", settings.channel)
            .putString("network_mode", settings.networkMode.name)
            .apply()
    }

    fun getActivePresetName(): String {
        return prefs.getString("active_preset", "default_profile") ?: "default_profile"
    }

    fun setActivePresetName(name: String) {
        prefs.edit().putString("active_preset", name).apply()
    }

    fun listPresets(): List<String> {
        val files = presetsDir.listFiles { f -> f.isFile && f.extension == "json" }
            ?.map { it.nameWithoutExtension }
            ?.sorted()
            ?: emptyList()
        if (files.isEmpty()) {
            savePreset("default_profile", defaultConfig())
            return listOf("default_profile")
        }
        return files
    }

    fun loadPreset(name: String): ModulesConfig {
        val file = File(presetsDir, "$name.json")
        if (!file.exists()) {
            val def = defaultConfig()
            savePreset(name, def)
            return def
        }
        return runCatching {
            decodeConfig(file.readText())
        }.getOrElse { defaultConfig() }
    }

    fun savePreset(name: String, config: ModulesConfig) {
        val safeName = name.replace(Regex("[^a-zA-Z0-9_\\-]"), "_").ifBlank { "default_profile" }
        val file = File(presetsDir, "$safeName.json")
        file.writeText(encodeConfig(config))
    }

    fun deletePreset(name: String): Boolean {
        if (name == "default_profile") return false
        val file = File(presetsDir, "$name.json")
        return file.delete()
    }

    fun encodeConfig(config: ModulesConfig): String = json.encodeToString(config)

    fun decodeConfig(raw: String): ModulesConfig = json.decodeFromString(raw)

    companion object {
        fun defaultConfig(): ModulesConfig = ModulesConfig(
            controlRateHz = 100,
            modules = listOf(
                ModuleEntry(
                    name = "MDD1",
                    type = "mdd",
                    baseId = "0x200",
                    description = "走行用4chモータドライバ",
                    parameters = MddParameters(
                        m1 = MotorParams(p = 10.0, i = 0.0, d = 0.0, diameter = 100.0, direction = 1, mode = 0),
                        m2 = MotorParams(p = 10.0, i = 0.0, d = 0.0, diameter = 100.0, direction = 1, mode = 0),
                        m3 = MotorParams(p = 10.0, i = 0.0, d = 0.0, diameter = 100.0, direction = 1, mode = 0),
                        m4 = MotorParams(p = 10.0, i = 0.0, d = 0.0, diameter = 100.0, direction = 1, mode = 0)
                    )
                ),
                ModuleEntry(
                    name = "Servo1",
                    type = "servo",
                    baseId = "0x100",
                    description = "アーム制御用6chサーボ"
                ),
                ModuleEntry(
                    name = "Solenoid1",
                    type = "solenoid",
                    baseId = "0x300",
                    description = "吸引・ハンド用12ch電磁弁"
                )
            )
        )
    }
}
