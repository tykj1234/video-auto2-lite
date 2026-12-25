package com.videoauto2.mobile

import android.content.ContentValues
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 保存图片到系统相册（用于下载二维码等）：前端传 base64 data URL，写入 Pictures/卧龙AI。
 * Android 10+ 走 MediaStore（不需要存储权限）；更老的系统直接写公共图片目录，失败时提示。
 */
@CapacitorPlugin(name = "SaveImage")
class SaveImagePlugin : Plugin() {
    @PluginMethod
    fun saveImage(call: PluginCall) {
        val dataUrl = call.getString("dataUrl") ?: ""
        val rawName = call.getString("name") ?: "wolong-qr"
        try {
            val comma = dataUrl.indexOf(",")
            if (comma <= 0) throw IllegalArgumentException("图片数据不正确")
            val header = dataUrl.substring(0, comma)
            val mime = when {
                header.contains("image/png") -> "image/png"
                header.contains("image/jpeg") -> "image/jpeg"
                else -> "image/webp"
            }
            val ext = when (mime) {
                "image/png" -> "png"
                "image/jpeg" -> "jpg"
                else -> "webp"
            }
            val bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT)
            if (bytes.isEmpty()) throw IllegalArgumentException("图片数据为空")
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
            val fileName = "$rawName-$stamp.$ext"
            val savedPath: String
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                    put(MediaStore.Images.Media.MIME_TYPE, mime)
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/卧龙AI")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("无法写入相册")
                try {
                    resolver.openOutputStream(uri)?.use { it.write(bytes) }
                        ?: throw IllegalStateException("无法写入相册")
                } catch (error: Exception) {
                    resolver.delete(uri, null, null)
                    throw error
                }
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                savedPath = Environment.DIRECTORY_PICTURES + "/卧龙AI/$fileName"
            } else {
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "卧龙AI")
                if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("无法创建相册目录")
                val file = File(dir, fileName)
                FileOutputStream(file).use { it.write(bytes) }
                savedPath = file.absolutePath
            }
            val result = JSObject()
            result.put("ok", true)
            result.put("path", savedPath)
            call.resolve(result)
        } catch (error: Exception) {
            call.reject("保存图片失败：${error.message}", error)
        }
    }
}
