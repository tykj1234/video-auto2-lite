package com.videoauto2.mobile

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.min

/**
 * 本机离线语音转写（全本机链路，不上传视频/音频）：
 * 抖音分享页解析播放地址 → 本机下载视频到缓存 → MediaExtractor/MediaCodec 抽音频 →
 * sherpa-onnx + SenseVoice int8 本机识别 → 返回文案；转写成功后保留视频供带入参考视频，下次下载时清理。
 */
@CapacitorPlugin(name = "LocalTranscribe")
class LocalTranscribePlugin : Plugin() {

    companion object {
        private const val MODEL_DIR_NAME = "models/sense-voice"
        private const val MODEL_FILE = "model.int8.onnx"
        private const val TOKENS_FILE = "tokens.txt"
        // 默认从 hf-mirror 下载（单文件直链，支持断点续传）；可通过 baseUrl 参数覆盖。
        private const val DEFAULT_MODEL_BASE =
            "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main"
        private const val TARGET_SAMPLE_RATE = 16000
        private const val MAX_VIDEO_BYTES = 400L * 1024 * 1024
        private const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 12; ANA-AN00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36"
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    private val cancelled = AtomicBoolean(false)
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var recognizer: OfflineRecognizer? = null

    private class CancelledException : RuntimeException("已取消")

    private class FloatBuf(initial: Int = TARGET_SAMPLE_RATE * 20) {
        private var data = FloatArray(initial)
        private var size = 0
        fun add(value: Float) {
            if (size == data.size) data = data.copyOf(data.size * 2)
            data[size++] = value
        }
        fun toArray(): FloatArray = data.copyOf(size)
    }

    private data class Segment(val startMs: Long, val endMs: Long, val text: String)

    private data class ResolvedPage(
        val candidates: List<String>,
        val author: JSONObject?,
        val awemeId: String,
        val notice: String = "",
        val descText: String = "",
        val coverUrl: String = "",
        val durationMs: Long = 0L,
        val isImage: Boolean = false,
        val videoUrl: String = "",
    )

    private data class ParsedPage(
        val candidates: List<String>,
        val author: JSONObject?,
        val notice: String,
        val descText: String,
        val coverUrl: String,
        val durationMs: Long,
        val isImage: Boolean,
    )

    private fun modelDir(): File = File(context.filesDir, MODEL_DIR_NAME)

    private fun modelFile(): File = File(modelDir(), MODEL_FILE)

    private fun tokensFile(): File = File(modelDir(), TOKENS_FILE)

    private fun isModelInstalled(): Boolean {
        val model = modelFile()
        val tokens = tokensFile()
        return model.exists() && tokens.exists() && model.length() > 50_000_000L && tokens.length() > 10_000L
    }

    private fun emitProgress(stage: String, extra: JSObject.() -> Unit = {}) {
        val data = JSObject()
        data.put("stage", stage)
        data.extra()
        mainHandler.post {
            try {
                notifyListeners("progress", data)
            } catch (_: Exception) {
                // 页面已关闭时忽略进度事件。
            }
        }
    }

    private fun rejectWith(call: PluginCall, error: Throwable) {
        val message = error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
        if (error is Exception) call.reject(message, error) else call.reject(message)
    }

    private fun checkCancelled() {
        if (cancelled.get()) throw CancelledException()
    }

    private fun runExclusive(call: PluginCall, keepText: String, task: () -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            call.reject("已有本机任务在进行中，请稍候或先取消")
            return
        }
        // 长任务（模型下载/本机转写）期间开启前台服务，切后台或锁屏也能继续跑。
        KeepAliveService.add(context, "local-transcribe", keepText)
        executor.execute {
            try {
                task()
            } catch (error: Throwable) {
                rejectWith(call, error)
            } finally {
                KeepAliveService.remove(context, "local-transcribe")
                busy.set(false)
            }
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val model = modelFile()
        val ret = JSObject()
        ret.put("installed", isModelInstalled())
        ret.put("model_size", if (model.exists()) model.length() else 0)
        ret.put("model_dir", modelDir().absolutePath)
        ret.put("busy", busy.get())
        ret.put("engine", "sherpa-onnx 2.0.4")
        ret.put("model", "SenseVoice-Small int8")
        call.resolve(ret)
    }

    @PluginMethod
    fun downloadModel(call: PluginCall) {
        val base = call.getString("baseUrl")?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() } ?: DEFAULT_MODEL_BASE
        val modelUrl = call.getString("modelUrl")?.trim()?.takeIf { it.isNotEmpty() } ?: "$base/$MODEL_FILE"
        val tokensUrl = call.getString("tokensUrl")?.trim()?.takeIf { it.isNotEmpty() } ?: "$base/$TOKENS_FILE"
        runExclusive(call, "正在下载离线语音包…") {
            cancelled.set(false)
            val dir = modelDir()
            if (!dir.exists() && !dir.mkdirs()) throw IOException("创建模型目录失败")
            emitProgress("download") {
                put("percent", 0)
                put("received", 0L)
                put("total", 0L)
                put("file", MODEL_FILE)
            }
            downloadFile(modelUrl, modelFile(), MODEL_FILE)
            emitProgress("download") {
                put("percent", 99)
                put("file", TOKENS_FILE)
            }
            downloadFile(tokensUrl, tokensFile(), TOKENS_FILE)
            val model = modelFile()
            val tokens = tokensFile()
            if (!isModelInstalled()) {
                model.delete()
                tokens.delete()
                throw IOException("离线语音包校验失败（文件不完整），请重试下载")
            }
            emitProgress("done") { put("percent", 100) }
            val ret = JSObject()
            ret.put("installed", true)
            ret.put("model_size", model.length())
            ret.put("model_dir", dir.absolutePath)
            ret.put("busy", false)
            ret.put("engine", "sherpa-onnx 2.0.4")
            ret.put("model", "SenseVoice-Small int8")
            call.resolve(ret)
        }
    }

    @PluginMethod
    fun deleteModel(call: PluginCall) {
        if (busy.get()) {
            call.reject("正在转写或下载中，请先取消或等待完成")
            return
        }
        executor.execute {
            try {
                releaseRecognizer()
                val dir = modelDir()
                if (dir.exists()) dir.deleteRecursively()
                val ret = JSObject()
                ret.put("ok", true)
                call.resolve(ret)
            } catch (error: Throwable) {
                rejectWith(call, error)
            }
        }
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        cancelled.set(true)
        val ret = JSObject()
        ret.put("ok", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun transcribe(call: PluginCall) {
        val url = call.getString("url")?.trim() ?: ""
        val awemeId = call.getString("awemeId")?.trim() ?: ""
        if (url.isEmpty() && awemeId.isEmpty()) {
            call.reject("缺少作品链接")
            return
        }
        if (!isModelInstalled()) {
            call.reject("离线语音包未安装，请先在监控设置中下载（约 240MB）")
            return
        }
        runExclusive(call, "正在本机转写口播文案…") {
            cancelled.set(false)
            val totalStart = System.currentTimeMillis()
            var videoFile: File? = null
            var keepVideo = false
            try {
                emitProgress("resolving")
                val page = resolvePage(url, awemeId)
                if (page.candidates.isEmpty()) {
                    if (page.notice.isNotEmpty()) {
                        throw IOException("该作品无法访问：${page.notice}，请换一条作品或手动粘贴文案")
                    }
                    throw IOException("解析视频地址失败（抖音页面可能已更新或需要验证），请在抖音内复制口播文案后粘贴")
                }

                emitProgress("downloading") { put("percent", 0) }
                val downloadStart = System.currentTimeMillis()
                val downloaded = downloadVideo(page.candidates)
                videoFile = downloaded
                val downloadMs = System.currentTimeMillis() - downloadStart
                val videoBytes = downloaded.length()
                val (videoDuration, videoWidth, videoHeight) = probeVideo(downloaded)

                emitProgress("extracting") { put("percent", 0) }
                val extractStart = System.currentTimeMillis()
                val samples = extractAudio(downloaded) { pct ->
                    emitProgress("extracting") { put("percent", pct) }
                }
                val extractMs = System.currentTimeMillis() - extractStart
                if (samples.isEmpty()) {
                    throw IOException("该作品没有可识别的音轨（可能是图文或纯音乐），请手动粘贴口播文案")
                }

                emitProgress("transcribing") { put("percent", 0); put("chunk", 0); put("chunks", 0) }
                val asrStart = System.currentTimeMillis()
                val rec = ensureRecognizer()
                val modelLoadMs = recognizerLoadMs
                val (text, segments) = recognize(rec, samples) { index, total ->
                    val pct = if (total > 0) (index * 100 / total) else 100
                    emitProgress("transcribing") {
                        put("percent", pct)
                        put("chunk", index)
                        put("chunks", total)
                    }
                }
                val asrMs = System.currentTimeMillis() - asrStart
                if (text.isBlank()) {
                    throw IOException("没有识别到口播内容（可能是纯音乐或无人声），请手动粘贴文案")
                }
                val ret = JSObject()
                ret.put("text", text)
                ret.put("duration_ms", samples.size * 1000L / TARGET_SAMPLE_RATE)
                val segArr = JSONArray()
                for (seg in segments) {
                    segArr.put(JSObject().put("start_ms", seg.startMs).put("end_ms", seg.endMs).put("text", seg.text))
                }
                ret.put("segments", segArr)
                ret.put("elapsed_ms", System.currentTimeMillis() - totalStart)
                ret.put("video_bytes", videoBytes)
                ret.put("video_path", downloaded.name)
                ret.put("video_name", downloaded.name)
                ret.put("video_duration_sec", videoDuration)
                ret.put("video_width", videoWidth)
                ret.put("video_height", videoHeight)
                ret.put("audio_ms", samples.size * 1000L / TARGET_SAMPLE_RATE)
                ret.put("extract_ms", extractMs)
                ret.put("asr_ms", asrMs)
                ret.put("model_load_ms", modelLoadMs)
                ret.put("download_ms", downloadMs)
                ret.put("author", page.author ?: JSONObject.NULL)
                // 成功后保留原视频，供「带入参考视频」直接复用；下一次下载/转写前会清理旧的。
                keepVideo = true
                emitProgress("done") { put("percent", 100) }
                call.resolve(ret)
            } finally {
                if (!keepVideo) {
                    try {
                        videoFile?.delete()
                    } catch (_: Exception) {
                        // 忽略临时文件清理失败。
                    }
                }
            }
        }
    }

    @PluginMethod
    fun downloadVideo(call: PluginCall) {
        val url = call.getString("url")?.trim() ?: ""
        val awemeId = call.getString("awemeId")?.trim() ?: ""
        if (url.isEmpty() && awemeId.isEmpty()) {
            call.reject("缺少作品链接")
            return
        }
        runExclusive(call, "正在下载原视频…") {
            cancelled.set(false)
            val totalStart = System.currentTimeMillis()
            emitProgress("resolving")
            val page = resolvePage(url, awemeId)
            if (page.candidates.isEmpty()) {
                if (page.notice.isNotEmpty()) {
                    throw IOException("该作品无法访问：${page.notice}，请换一条作品")
                }
                throw IOException("解析视频地址失败（抖音页面可能已更新或需要验证），请稍后重试")
            }
            emitProgress("downloading") { put("percent", 0) }
            val video = downloadVideo(page.candidates)
            val (duration, width, height) = probeVideo(video)
            emitProgress("done") { put("percent", 100) }
            val ret = JSObject()
            ret.put("video_path", video.name)
            ret.put("video_name", video.name)
            ret.put("video_bytes", video.length())
            ret.put("duration_sec", duration)
            ret.put("width", width)
            ret.put("height", height)
            ret.put("elapsed_ms", System.currentTimeMillis() - totalStart)
            ret.put("author", page.author ?: JSONObject.NULL)
            call.resolve(ret)
        }
    }

    /** 读取视频时长（秒）与宽高；失败返回 (0, 0, 0)，由界面决定是否继续。 */
    private fun probeVideo(file: File): Triple<Double, Int, Int> {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            Triple(durationMs / 1000.0, width, height)
        } catch (_: Exception) {
            Triple(0.0, 0, 0)
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
                // 忽略释放失败。
            }
        }
    }

    // ---------- 模型下载 ----------

    private fun openConnection(urlStr: String, accept: String): HttpURLConnection {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = true
        conn.connectTimeout = 20000
        conn.readTimeout = 45000
        conn.setRequestProperty("User-Agent", USER_AGENT)
        conn.setRequestProperty("Accept", accept)
        return conn
    }

    private fun downloadFile(urlStr: String, dest: File, label: String) {
        val part = File(dest.absolutePath + ".part")
        var existing = if (part.exists()) part.length() else 0L
        val conn = openConnection(urlStr, "*/*")
        conn.setRequestProperty("Accept-Encoding", "identity")
        if (existing > 0) conn.setRequestProperty("Range", "bytes=$existing-")
        try {
            val code = conn.responseCode
            if (code != 200 && code != 206) {
                throw IOException("下载离线语音包失败（HTTP $code），请检查网络后重试")
            }
            val append = code == 206 && existing > 0
            if (!append) existing = 0L
            val contentLength = conn.contentLengthLong
            val total = if (contentLength > 0) existing + contentLength else 0L
            var lastEmit = 0L
            conn.inputStream.use { input ->
                FileOutputStream(part, append).use { out ->
                    val buf = ByteArray(256 * 1024)
                    var received = existing
                    while (true) {
                        checkCancelled()
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        received += n
                        val now = System.currentTimeMillis()
                        if (now - lastEmit > 200) {
                            lastEmit = now
                            emitProgress("download") {
                                put("file", label)
                                put("received", received)
                                put("total", total)
                                put("percent", if (total > 0) ((received * 100 / total).toInt()).coerceIn(0, 100) else 0)
                            }
                        }
                    }
                    out.flush()
                    emitProgress("download") {
                        put("file", label)
                        put("received", received)
                        put("total", total)
                        put("percent", if (total > 0) ((received * 100 / total).toInt()).coerceIn(0, 100) else 100)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
        if (dest.exists()) dest.delete()
        if (!part.renameTo(dest)) {
            part.copyTo(dest, overwrite = true)
            part.delete()
        }
    }

    // ---------- 解析抖音分享页 ----------

    private fun httpGetText(urlStr: String): Pair<String, String> {
        val conn = openConnection(urlStr, "text/html,application/xhtml+xml,application/json,*/*")
        conn.setRequestProperty("Referer", "https://www.douyin.com/")
        conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9")
        try {
            val code = conn.responseCode
            if (code != 200) throw IOException("打开分享页失败（HTTP $code）")
            val finalUrl = conn.url.toString()
            val input = BufferedInputStream(conn.inputStream)
            val out = ByteArrayOutputStream()
            val buf = ByteArray(32 * 1024)
            var total = 0
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                total += n
                if (total > 5 * 1024 * 1024) break
            }
            input.close()
            return finalUrl to String(out.toByteArray(), Charsets.UTF_8)
        } finally {
            conn.disconnect()
        }
    }

    private fun parseRouterData(html: String): JSONObject? {
        val marker = html.indexOf("_ROUTER_DATA")
        if (marker < 0) return null
        val eq = html.indexOf('=', marker)
        if (eq < 0) return null
        val start = html.indexOf('{', eq)
        if (start < 0) return null
        val end = html.indexOf("</script>", start)
        var text = html.substring(start, if (end > 0) end else html.length).trim()
        while (text.endsWith(";") || text.endsWith(" ")) text = text.dropLast(1).trim()
        return try {
            JSONObject(text)
        } catch (_: Exception) {
            null
        }
    }

    private fun findVideoItem(router: JSONObject): JSONObject? {
        val loader = router.optJSONObject("loaderData") ?: return null
        val keys = loader.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val page = loader.optJSONObject(key) ?: continue
            val info = page.optJSONObject("videoInfoRes") ?: page.optJSONObject("noteInfoRes") ?: continue
            val list = info.optJSONArray("item_list") ?: continue
            if (list.length() > 0) {
                val item = list.optJSONObject(0)
                if (item != null) return item
            }
        }
        return null
    }

    /** 作品被删除/仅自己可见时，分享页 filter_list 里会带提示文案。 */
    private fun extractFilterNotice(router: JSONObject): String {
        val loader = router.optJSONObject("loaderData") ?: return ""
        val keys = loader.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val page = loader.optJSONObject(key) ?: continue
            val info = page.optJSONObject("videoInfoRes") ?: page.optJSONObject("noteInfoRes") ?: continue
            val filters = info.optJSONArray("filter_list") ?: continue
            for (i in 0 until filters.length()) {
                val filter = filters.optJSONObject(i) ?: continue
                val notice = filter.optString("notice", "")
                if (notice.isNotEmpty()) return notice
                val detail = filter.optString("detail_msg", "")
                if (detail.isNotEmpty()) return detail
            }
        }
        return ""
    }

    private fun extractAuthor(item: JSONObject): JSONObject? {
        val author = item.optJSONObject("author") ?: return null
        val out = JSObject()
        val uniqueId = author.optString("unique_id", "")
        if (uniqueId.isNotEmpty() && uniqueId != "0") out.put("unique_id", uniqueId)
        val shortId = author.optString("short_id", "")
        if (shortId.isNotEmpty() && shortId != "0") out.put("short_id", shortId)
        val uid = author.optString("uid", "")
        if (uid.isNotEmpty()) out.put("platform_uid", uid)
        val secUid = author.optString("sec_uid", "")
        if (secUid.isNotEmpty()) out.put("sec_uid", secUid)
        val nickname = author.optString("nickname", "")
        if (nickname.isNotEmpty()) out.put("nickname", nickname)
        val avatar = author.optJSONObject("avatar_thumb")?.optJSONArray("url_list")?.optString(0, "") ?: ""
        if (avatar.isNotEmpty()) out.put("avatar_url", avatar)
        out.put("follower_count", author.optInt("follower_count", 0))
        return out
    }

    private fun parsePageHtml(html: String): ParsedPage {
        val candidates = LinkedHashSet<String>()
        var author: JSONObject? = null
        var notice = ""
        var descText = ""
        var coverUrl = ""
        var durationMs = 0L
        var isImage = false
        val router = if (html.isNotEmpty()) parseRouterData(html) else null
        if (router != null) notice = extractFilterNotice(router)
        val item = if (router != null) findVideoItem(router) else null
        if (item != null) {
            author = extractAuthor(item)
            descText = item.optString("desc", "")
            val video = item.optJSONObject("video")
            coverUrl = video?.optJSONObject("cover")?.optJSONArray("url_list")?.optString(0, "") ?: ""
            durationMs = video?.optLong("duration", 0L) ?: 0L
            val images = item.optJSONArray("images")
            isImage = images != null && images.length() > 0
            val playAddr = video?.optJSONObject("play_addr")
            val urlList = playAddr?.optJSONArray("url_list")
            if (urlList != null) {
                for (i in 0 until urlList.length()) {
                    val raw = urlList.optString(i, "")
                    if (raw.isNotEmpty()) candidates.add(raw.replace("playwm", "play"))
                }
            }
            val downloadList = video?.optJSONObject("download_addr")?.optJSONArray("url_list")
            if (downloadList != null) {
                for (i in 0 until downloadList.length()) {
                    val raw = downloadList.optString(i, "")
                    if (raw.isNotEmpty()) candidates.add(raw.replace("playwm", "play"))
                }
            }
            val uri = playAddr?.optString("uri", "") ?: ""
            if (uri.isNotEmpty()) {
                candidates.add("https://aweme.snssdk.com/aweme/v1/play/?video_id=$uri&ratio=720p&line=0")
                candidates.add("https://www.iesdouyin.com/aweme/v1/play/?video_id=$uri&ratio=720p&line=0")
            }
        }
        // 兜底：直接从 HTML 里抓 play_addr.url_list。
        if (candidates.isEmpty() && html.isNotEmpty()) {
            val regex = Regex("\"play_addr\"\\s*:\\s*\\{[^}]*\"url_list\"\\s*:\\s*\\[\\s*\"([^\"]+)\"")
            regex.find(html)?.groupValues?.getOrNull(1)?.let { if (it.isNotEmpty()) candidates.add(it.replace("playwm", "play")) }
        }
        return ParsedPage(candidates.toList(), author, notice, descText, coverUrl, durationMs, isImage)
    }

    private fun resolvePage(url: String, awemeId: String): ResolvedPage {
        var pageUrl = url
        if (pageUrl.isEmpty() && awemeId.isNotEmpty()) {
            pageUrl = "https://www.iesdouyin.com/share/video/$awemeId/"
        }
        // 已经是直链（mp4 / 播放接口）时直接下载，不再请求分享页。
        if (pageUrl.contains(".mp4") || pageUrl.contains("/aweme/v1/play") || pageUrl.contains("douyinvod.com")) {
            return ResolvedPage(listOf(pageUrl), null, awemeId, videoUrl = pageUrl)
        }
        var finalUrl = pageUrl
        var html = ""
        var firstError: Exception? = null
        try {
            val result = httpGetText(pageUrl)
            finalUrl = result.first
            html = result.second
        } catch (error: Exception) {
            firstError = error
        }
        var resolvedAwemeId = awemeId
        val idMatch = Regex("/(?:video|note|slides)/(\\d{10,25})").find(finalUrl)
            ?: Regex("/(?:video|note|slides)/(\\d{10,25})").find(pageUrl)
            ?: Regex("[?&](?:modal_id|aweme_id|vid)=(\\d{10,25})").find(pageUrl)
        if (idMatch != null) resolvedAwemeId = idMatch.groupValues[1]

        var parsed = parsePageHtml(html)
        // www.douyin.com/video/<id> 页面可能不再带 _ROUTER_DATA；换 iesdouyin 分享页再解析一次。
        if (parsed.candidates.isEmpty() && parsed.author == null && resolvedAwemeId.isNotEmpty() && !pageUrl.contains("iesdouyin.com/share/video/")) {
            try {
                val fb = httpGetText("https://www.iesdouyin.com/share/video/$resolvedAwemeId/")
                val fbParsed = parsePageHtml(fb.second)
                if (fbParsed.candidates.isNotEmpty() || fbParsed.author != null) {
                    finalUrl = fb.first
                    html = fb.second
                    parsed = fbParsed
                    firstError = null
                }
            } catch (_: Exception) {
                // 兜底页失败时保留原始错误。
            }
        }
        val error = firstError
        if (error != null && parsed.candidates.isEmpty() && parsed.author == null) throw error
        val canonicalUrl = if (resolvedAwemeId.isNotEmpty()) "https://www.douyin.com/video/$resolvedAwemeId" else finalUrl
        return ResolvedPage(
            parsed.candidates, parsed.author, resolvedAwemeId, parsed.notice,
            parsed.descText, parsed.coverUrl, parsed.durationMs, parsed.isImage, canonicalUrl,
        )
    }

    @PluginMethod
    fun resolveLink(call: PluginCall) {
        val url = call.getString("url")?.trim() ?: ""
        val awemeId = call.getString("awemeId")?.trim() ?: ""
        if (url.isEmpty() && awemeId.isEmpty()) {
            call.reject("缺少作品链接")
            return
        }
        runExclusive(call, "正在本机解析链接…") {
            val page = resolvePage(url, awemeId)
            if (page.candidates.isEmpty() && page.author == null) {
                if (page.notice.isNotEmpty()) throw IOException("该作品无法访问：${page.notice}")
                throw IOException("本机解析失败（抖音页面可能已更新或需要验证）")
            }
            val ret = JSObject()
            ret.put("aweme_id", page.awemeId)
            ret.put("desc_text", page.descText)
            ret.put("cover_url", page.coverUrl)
            ret.put("video_url", page.videoUrl)
            ret.put("duration_ms", page.durationMs)
            ret.put("is_image", page.isImage)
            ret.put("author", page.author ?: JSONObject.NULL)
            call.resolve(ret)
        }
    }

    // ---------- 下载视频 ----------

    private fun downloadVideo(candidates: List<String>): File {
        val cacheDir = context.cacheDir
        // 清理上次残留的临时视频。
        cacheDir.listFiles()?.filter { it.name.startsWith("peer_video_") }?.forEach { it.delete() }
        var lastError = "下载视频失败"
        for (candidate in candidates) {
            val temp = File(cacheDir, "peer_video_${System.currentTimeMillis()}.mp4")
            var conn: HttpURLConnection? = null
            try {
                emitProgress("downloading") { put("percent", 0) }
                conn = openConnection(candidate, "*/*")
                conn.setRequestProperty("Referer", "https://www.douyin.com/")
                val code = conn.responseCode
                if (code != 200) {
                    lastError = "下载视频失败（HTTP $code）"
                    conn.disconnect()
                    continue
                }
                val contentType = (conn.contentType ?: "").lowercase()
                if (contentType.contains("text/html") || contentType.contains("application/json")) {
                    lastError = "视频地址返回了网页（可能已失效）"
                    conn.disconnect()
                    continue
                }
                val total = conn.contentLengthLong
                if (total in 1..100_000) {
                    lastError = "视频地址返回的内容过小"
                    conn.disconnect()
                    continue
                }
                var received = 0L
                var lastEmit = 0L
                var isHtml = false
                conn.inputStream.use { input ->
                    FileOutputStream(temp).use { out ->
                        val buf = ByteArray(256 * 1024)
                        while (true) {
                            checkCancelled()
                            val n = input.read(buf)
                            if (n < 0) break
                            if (received == 0L && n > 16) {
                                val head = String(buf, 0, min(n, 64), Charsets.UTF_8).trim().lowercase()
                                if (head.startsWith("<!doctype") || head.startsWith("<html")) {
                                    isHtml = true
                                    break
                                }
                            }
                            out.write(buf, 0, n)
                            received += n
                            if (received > MAX_VIDEO_BYTES) throw IOException("视频文件过大（超过 400MB），已停止下载")
                            val now = System.currentTimeMillis()
                            if (now - lastEmit > 250) {
                                lastEmit = now
                                emitProgress("downloading") {
                                    put("received", received)
                                    put("total", total)
                                    put("percent", if (total > 0) ((received * 100 / total).toInt()).coerceIn(0, 99) else 0)
                                }
                            }
                        }
                        out.flush()
                    }
                }
                conn.disconnect()
                if (isHtml || received < 100_000 || (total > 0 && received != total)) {
                    lastError = "视频下载不完整"
                    temp.delete()
                    continue
                }
                emitProgress("downloading") {
                    put("received", received)
                    put("total", total)
                    put("percent", 100)
                }
                return temp
            } catch (error: CancelledException) {
                temp.delete()
                throw error
            } catch (error: Exception) {
                lastError = error.message ?: "下载视频失败"
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
                temp.delete()
            }
        }
        throw IOException("下载视频失败：$lastError（请在抖音中确认视频可播放后重试，或手动粘贴口播文案）")
    }

    // ---------- 抽音频 ----------

    private fun extractAudio(videoFile: File, onProgress: (Int) -> Unit): FloatArray {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            extractor.setDataSource(videoFile.absolutePath)
            var trackIndex = -1
            var format: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("audio/")) {
                    trackIndex = i
                    format = f
                    break
                }
            }
            if (trackIndex < 0 || format == null) return FloatArray(0)
            extractor.selectTrack(trackIndex)
            val mime = format.getString(MediaFormat.KEY_MIME)!!
            val sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            val channelCount = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
            val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(format, null, null, 0)
            codec.start()
            val info = MediaCodec.BufferInfo()
            val pcm = FloatBuf()
            var inputDone = false
            var outputDone = false
            var lastReport = 0L
            var loops = 0
            while (!outputDone) {
                checkCancelled()
                loops += 1
                if (loops > 2_000_000) break
                if (!inputDone) {
                    val inIdx = codec.dequeueInputBuffer(10_000)
                    if (inIdx >= 0) {
                        val inBuf = codec.getInputBuffer(inIdx)!!
                        inBuf.clear()
                        val sampleSize = extractor.readSampleData(inBuf, 0)
                        if (sampleSize < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            val pts = extractor.sampleTime
                            codec.queueInputBuffer(inIdx, 0, sampleSize, pts, 0)
                            extractor.advance()
                        }
                    }
                }
                val outIdx = codec.dequeueOutputBuffer(info, 10_000)
                if (outIdx >= 0) {
                    if (info.size > 0) {
                        val outBuf = codec.getOutputBuffer(outIdx)!!
                        outBuf.position(info.offset)
                        outBuf.limit(info.offset + info.size)
                        val encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                            format.getInteger(MediaFormat.KEY_PCM_ENCODING)
                        } else {
                            AudioFormat.ENCODING_PCM_16BIT
                        }
                        if (encoding == AudioFormat.ENCODING_PCM_FLOAT) {
                            val fb = outBuf.order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
                            val n = fb.remaining()
                            var i = 0
                            while (i + channelCount <= n) {
                                var sum = 0f
                                for (c in 0 until channelCount) sum += fb.get(i + c)
                                pcm.add(sum / channelCount)
                                i += channelCount
                            }
                        } else {
                            val sb = outBuf.order(java.nio.ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                            val n = sb.remaining()
                            var i = 0
                            while (i + channelCount <= n) {
                                var sum = 0f
                                for (c in 0 until channelCount) sum += sb.get(i + c) / 32768f
                                pcm.add(sum / channelCount)
                                i += channelCount
                            }
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
                    if (durationUs > 0 && info.presentationTimeUs > 0) {
                        val now = System.currentTimeMillis()
                        if (now - lastReport > 300) {
                            lastReport = now
                            val pct = ((info.presentationTimeUs.toDouble() / durationUs) * 100).toInt().coerceIn(0, 99)
                            onProgress(pct)
                        }
                    }
                }
            }
            onProgress(100)
            return resampleTo16k(pcm.toArray(), sampleRate)
        } finally {
            try {
                codec?.stop()
            } catch (_: Exception) {
            }
            try {
                codec?.release()
            } catch (_: Exception) {
            }
            try {
                extractor.release()
            } catch (_: Exception) {
            }
        }
    }

    private fun resampleTo16k(input: FloatArray, srcRate: Int): FloatArray {
        if (input.isEmpty() || srcRate <= 0 || srcRate == TARGET_SAMPLE_RATE) return input
        val ratio = srcRate.toDouble() / TARGET_SAMPLE_RATE
        val outLen = (input.size / ratio).toInt().coerceAtLeast(1)
        val out = FloatArray(outLen)
        for (i in 0 until outLen) {
            val pos = i * ratio
            val idx = pos.toInt()
            val frac = (pos - idx).toFloat()
            val a = input[idx.coerceAtMost(input.size - 1)]
            val b = input[(idx + 1).coerceAtMost(input.size - 1)]
            out[i] = a + (b - a) * frac
        }
        return out
    }

    // ---------- 本机识别 ----------

    private var recognizerLoadMs = 0L

    private fun releaseRecognizer() {
        try {
            recognizer?.release()
        } catch (_: Exception) {
        }
        recognizer = null
    }

    private fun ensureRecognizer(): OfflineRecognizer {
        recognizer?.let { return it }
        if (!isModelInstalled()) throw IOException("离线语音包未安装或文件不完整，请重新下载")
        val loadStart = System.currentTimeMillis()
        val config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = TARGET_SAMPLE_RATE, featureDim = 80),
            modelConfig = OfflineModelConfig(
                senseVoice = OfflineSenseVoiceModelConfig(
                    model = modelFile().absolutePath,
                    language = "auto",
                    useInverseTextNormalization = true,
                ),
                tokens = tokensFile().absolutePath,
                numThreads = Runtime.getRuntime().availableProcessors().coerceIn(2, 4),
                provider = "cpu",
                debug = false,
            ),
            decodingMethod = "greedy_search",
        )
        val created = OfflineRecognizer(assetManager = null, config = config)
        recognizer = created
        recognizerLoadMs = System.currentTimeMillis() - loadStart
        return created
    }

    private fun splitChunks(samples: FloatArray): List<IntRange> {
        val maxLen = 25 * TARGET_SAMPLE_RATE
        val hardLen = 28 * TARGET_SAMPLE_RATE
        if (samples.size <= hardLen) return listOf(0 until samples.size)
        val chunks = ArrayList<IntRange>()
        var start = 0
        while (start < samples.size) {
            val remaining = samples.size - start
            if (remaining <= hardLen) {
                chunks.add(start until samples.size)
                break
            }
            val target = start + maxLen
            val winStart = maxOf(start + maxLen - TARGET_SAMPLE_RATE * 2, start + 1)
            val winEnd = minOf(start + maxLen + TARGET_SAMPLE_RATE * 2, samples.size - 1)
            var bestPos = target.coerceAtMost(samples.size - 1)
            var bestEnergy = Float.MAX_VALUE
            val step = 1600 // 100ms
            var pos = winStart
            while (pos + step <= winEnd) {
                var energy = 0f
                for (i in pos until pos + step) energy += abs(samples[i])
                if (energy < bestEnergy) {
                    bestEnergy = energy
                    bestPos = pos + step / 2
                }
                pos += step
            }
            val end = bestPos.coerceIn(start + TARGET_SAMPLE_RATE, samples.size)
            chunks.add(start until end)
            start = end
        }
        return chunks
    }

    private fun cleanText(raw: String): String = raw.replace(Regex("\\s+"), " ").trim()

    private fun recognize(
        rec: OfflineRecognizer,
        samples: FloatArray,
        onProgress: (Int, Int) -> Unit,
    ): Pair<String, List<Segment>> {
        val chunks = splitChunks(samples)
        val segments = ArrayList<Segment>()
        val builder = StringBuilder()
        for ((index, range) in chunks.withIndex()) {
            checkCancelled()
            val chunk = samples.copyOfRange(range.first, range.last + 1)
            val stream = rec.createStream()
            try {
                stream.acceptWaveform(chunk, TARGET_SAMPLE_RATE)
                rec.decode(stream)
                val result = rec.getResult(stream)
                val text = cleanText(result.text)
                if (text.isNotEmpty()) {
                    segments.add(
                        Segment(
                            startMs = range.first * 1000L / TARGET_SAMPLE_RATE,
                            endMs = (range.last + 1) * 1000L / TARGET_SAMPLE_RATE,
                            text = text,
                        ),
                    )
                    if (builder.isNotEmpty()) {
                        val lastChar = builder.last()
                        val firstChar = text.first()
                        val punct = "，。！？；：、,.!?;:"
                        if (!punct.contains(lastChar) && !punct.contains(firstChar)) builder.append('，')
                    }
                    builder.append(text)
                }
            } finally {
                try {
                    stream.release()
                } catch (_: Exception) {
                }
            }
            onProgress(index + 1, chunks.size)
        }
        return builder.toString().trim() to segments
    }
}
