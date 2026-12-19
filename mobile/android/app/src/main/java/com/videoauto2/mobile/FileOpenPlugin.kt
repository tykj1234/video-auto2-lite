package com.videoauto2.mobile

import android.content.Intent
import androidx.core.content.FileProvider
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/**
 * 安卓端「打开下载的视频」：下载的成片保存在应用 cacheDir，点击按钮时用系统播放器打开。
 * 应用私有缓存目录无法用文件管理器直接浏览，所以移动端按钮文案为「打开视频」。
 */
@CapacitorPlugin(name = "FileOpen")
class FileOpenPlugin : Plugin() {
    @PluginMethod
    fun openDownloaded(call: PluginCall) {
        val raw = call.getString("name") ?: ""
        val match = Regex("([A-Za-z0-9_.-]+\\.mp4)").find(raw)
        val filename = match?.groupValues?.get(1) ?: raw.trim()
        if (filename.isEmpty()) {
            call.reject("文件名无效")
            return
        }
        val file = File(context.cacheDir, filename)
        if (!file.exists()) {
            call.reject("视频文件已不存在，请重新下载")
            return
        }
        try {
            val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "video/mp4")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(Intent.createChooser(intent, "打开视频"))
            call.resolve()
        } catch (error: Exception) {
            call.reject("没有可用的视频播放器：${error.message}", error)
        }
    }
}
