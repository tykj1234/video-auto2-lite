package com.videoauto2.mobile

import android.content.Intent
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 安卓端导出运行日志：读取本应用进程的 logcat，写入缓存目录后调起系统分享面板，
 * 可保存为文本文件或发送给开发者排查；应用私有目录无法用文件管理器直接打开，故用分享代替。
 */
@CapacitorPlugin(name = "LogExport")
class LogExportPlugin : Plugin() {
    @PluginMethod
    fun exportLogs(call: PluginCall) {
        try {
            val pid = android.os.Process.myPid()
            val process = Runtime.getRuntime().exec(arrayOf("logcat", "-d", "-v", "time", "-t", "3000", "--pid=$pid"))
            val output = process.inputStream.bufferedReader().use { it.readText() }
            process.waitFor()
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
            val filename = "wolong-log-$stamp.txt"
            val file = File(context.cacheDir, filename)
            file.writeText(output.ifBlank { "（暂无日志输出）" })
            val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, "卧龙AI 运行日志")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(intent, "导出/分享日志")
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(chooser)
            val result = JSObject()
            result.put("file", file.absolutePath)
            result.put("name", filename)
            result.put("size", file.length())
            call.resolve(result)
        } catch (error: Exception) {
            call.reject("导出日志失败：${error.message}", error)
        }
    }
}
