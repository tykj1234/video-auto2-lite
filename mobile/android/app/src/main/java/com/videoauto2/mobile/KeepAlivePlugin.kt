package com.videoauto2.mobile

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray

/** 后台保活插件：供 JS 在长任务（同步、AI 改写、视频生成）进行中开启/关闭前台服务。 */
@CapacitorPlugin(name = "KeepAlive")
class KeepAlivePlugin : Plugin() {

    @PluginMethod
    fun start(call: PluginCall) {
        val key = call.getString("key")?.trim()?.takeIf { it.isNotEmpty() } ?: "default"
        val text = call.getString("text")?.trim()?.takeIf { it.isNotEmpty() } ?: "正在后台处理任务…"
        KeepAliveService.add(context, key, text)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val key = call.getString("key")?.trim()?.takeIf { it.isNotEmpty() } ?: "default"
        KeepAliveService.remove(context, key)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(JSObject().put("keys", JSONArray(KeepAliveService.keys())))
    }
}
