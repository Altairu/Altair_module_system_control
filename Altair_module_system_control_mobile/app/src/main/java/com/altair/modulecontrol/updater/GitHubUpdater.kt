package com.altair.modulecontrol.updater

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

@Serializable
data class GitHubAsset(
    val name: String,
    val browser_download_url: String,
    val size: Long = 0L
)

@Serializable
data class GitHubRelease(
    val tag_name: String,
    val body: String = "",
    val assets: List<GitHubAsset> = emptyList()
)

data class UpdateCheckResult(
    val currentVersion: String,
    val latestVersion: String,
    val updateAvailable: Boolean,
    val releaseNotes: String,
    val apkDownloadUrl: String?,
    val message: String
)

/**
 * GitHub Releases (Altairu/Altair_module_system_control) を利用した自己アップデート機能
 */
object GitHubUpdater {
    private const val RELEASES_URL =
        "https://api.github.com/repos/Altairu/Altair_module_system_control/releases"

    private val json = Json { ignoreUnknownKeys = true }

    /**
     * セマンティックバージョンを比較し、latest > current なら true を返す
     * "mobile-v0.1.0" や "0.1.0-beta" などの接頭辞・接尾辞を除去して比較する
     */
    fun isNewerVersion(current: String, latest: String): Boolean {
        val regex = Regex("(\\d+)\\.(\\d+)\\.(\\d+)")
        val parse: (String) -> List<Int> = { s ->
            val match = regex.find(s)
            if (match != null) {
                listOf(
                    match.groupValues[1].toIntOrNull() ?: 0,
                    match.groupValues[2].toIntOrNull() ?: 0,
                    match.groupValues[3].toIntOrNull() ?: 0
                )
            } else {
                listOf(0, 0, 0)
            }
        }
        val c = parse(current)
        val l = parse(latest)
        for (i in 0 until 3) {
            if (l[i] > c[i]) return true
            if (l[i] < c[i]) return false
        }
        return false
    }

    /**
     * GitHub Releases から最新リリースと APK アセットを確認する
     */
    suspend fun checkForUpdate(currentVersion: String): UpdateCheckResult =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(RELEASES_URL).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 5000
                    readTimeout = 5000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "AltairModuleControl-Android")
                }

                val code = conn.responseCode
                if (code !in 200..299) {
                    return@withContext UpdateCheckResult(
                        currentVersion = currentVersion,
                        latestVersion = currentVersion,
                        updateAvailable = false,
                        releaseNotes = "",
                        apkDownloadUrl = null,
                        message = "GitHub API エラー (HTTP $code)"
                    )
                }

                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val releases = json.decodeFromString<List<GitHubRelease>>(body)
                if (releases.isEmpty()) {
                    return@withContext UpdateCheckResult(
                        currentVersion = currentVersion,
                        latestVersion = currentVersion,
                        updateAvailable = false,
                        releaseNotes = "",
                        apkDownloadUrl = null,
                        message = "公開されているリリースはまだありません。"
                    )
                }

                // APK アセットを含む最新のモバイル版リリースのみを対象にする
                val targetRelease = releases.firstOrNull { rel ->
                    rel.assets.any { it.name.endsWith(".apk", ignoreCase = true) }
                }
                if (targetRelease == null) {
                    return@withContext UpdateCheckResult(
                        currentVersion = currentVersion,
                        latestVersion = currentVersion,
                        updateAvailable = false,
                        releaseNotes = "",
                        apkDownloadUrl = null,
                        message = "モバイル版 (APK) のリリースはまだ公開されていません。"
                    )
                }

                val latestVer = targetRelease.tag_name.trimStart('v', 'V')
                val apkAsset = targetRelease.assets.firstOrNull {
                    it.name.endsWith(".apk", ignoreCase = true)
                }
                val available = isNewerVersion(currentVersion, latestVer)

                val msg = when {
                    available && apkAsset != null ->
                        "新しいバージョン v$latestVer が利用可能です (現在: v$currentVersion)。"
                    available && apkAsset == null ->
                        "v$latestVer が公開されていますが、APK ファイルが添付されていません。"
                    else ->
                        "最新バージョン (v$currentVersion) を使用しています。"
                }

                UpdateCheckResult(
                    currentVersion = currentVersion,
                    latestVersion = latestVer,
                    updateAvailable = available,
                    releaseNotes = targetRelease.body,
                    apkDownloadUrl = apkAsset?.browser_download_url,
                    message = msg
                )
            } catch (e: Exception) {
                UpdateCheckResult(
                    currentVersion = currentVersion,
                    latestVersion = currentVersion,
                    updateAvailable = false,
                    releaseNotes = "",
                    apkDownloadUrl = null,
                    message = "アップデート確認失敗: ${e.message ?: e.javaClass.simpleName}"
                )
            }
        }

    /**
     * APK をダウンロードしてシステムインストーラーを起動する
     */
    suspend fun downloadAndInstallApk(
        context: Context,
        downloadUrl: String,
        onProgress: (Float) -> Unit
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
            val apkFile = File(updatesDir, "altair_update.apk")

            val conn = (URL(downloadUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = true
                connectTimeout = 10000
                readTimeout = 15000
                setRequestProperty("User-Agent", "AltairModuleControl-Android")
            }

            val totalBytes = conn.contentLengthLong
            conn.inputStream.use { input ->
                apkFile.outputStream().use { output ->
                    val buf = ByteArray(8192)
                    var downloaded = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n == -1) break
                        output.write(buf, 0, n)
                        downloaded += n
                        if (totalBytes > 0) {
                            onProgress((downloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f))
                        }
                    }
                }
            }
            onProgress(1f)

            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apkFile
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
        }
    }
}
