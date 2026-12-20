// 从 server/app/generators/newapi_generator.py 迁移：供应商视频提交、轮询、下载。
// 支持 ark_content / newapi_flat / yuxi_flat 三种协议与 -jy 剪映渠道。
import { httpRequest } from './http'
import { getActiveProvider } from './providers'
import { normalizeBaseUrl } from './relayClient'
import { mergeResolutions, resolutionTwin } from '../../../client/src/shared/modelResolution'
import {
  DEFAULT_MODEL,
  REF_IMAGE_CAP,
  isVideoModel,
  specFor,
  type CatalogModelEntry,
  type ModelSpec,
} from './models'
import {
  modelsForBase,
  refImageCapForModel,
  resolutionDurationOptions,
} from './catalog'
import { loadStoredMedia, type StoredMedia } from './uploads'
import { uploadAudioMedia, uploadImageMedia, uploadVideoMedia, RelayUploadError } from './relayUpload'
import {
  RefAudioError,
  audioCanStandalone,
  audioLimits,
  buildAudioItems,
  buildVideoItems,
  policyForRefVideo,
  relayRefAudioCap,
  type ContentItem,
} from './refMedia'

const POLL_INTERVAL = 6000
const POLL_TIMEOUT_SEC = 23 * 60 * 1000
const SUBMIT_TIMEOUT = 180000
const DOWNLOAD_TIMEOUT = 900000

const DONE_MARKERS = ['completed', 'succeeded', 'success', 'done']
const FAILED_MARKERS = ['failed', 'failure', 'fail', 'error', 'cancelled', 'canceled', 'expired']

const RATIO_WH: Record<string, [number, number]> = {
  '9:16': [9, 16],
  '16:9': [16, 9],
  '1:1': [1, 1],
  '3:4': [3, 4],
  '4:3': [4, 3],
  '2:3': [2, 3],
  '3:2': [3, 2],
}

const SHORT_SIDE: Record<string, number> = {
  '480p': 480,
  '512p': 512,
  '720p': 720,
  '768p': 768,
  '1080p': 1080,
  '1088p': 1088,
  '1440p': 1440,
  '2k': 1440,
  '4k': 2160,
}

const RESOLUTION_ALIASES: Record<string, string> = {
  '480': '480p',
  '512': '512p',
  '720': '720p',
  '768': '768p',
  '1080': '1080p',
  '2k': '2k',
  '4k': '4k',
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function parseJson(text: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(text))
  } catch {
    return {}
  }
}

export function clampResolution(resolution: string, allowed?: string[]): string {
  let list = (allowed && allowed.length ? allowed : ['720p'])
    .map((item) => String(item || '').trim().toLowerCase())
    .filter(Boolean)
  if (!list.length) list = ['720p']
  const raw = String(resolution || '').trim().toLowerCase()
  const normalized = RESOLUTION_ALIASES[raw] || raw
  if (list.includes(normalized)) return normalized
  const twin = resolutionTwin(normalized)
  if (twin && list.includes(twin)) return twin
  return list.includes('720p') ? '720p' : list[0]
}

export function sizeFor(
  aspectRatio: string,
  resolution: string,
  fallbackW?: number,
  fallbackH?: number,
): [number, number] {
  const text = String(resolution || '').trim().toLowerCase()
  if (text.includes('x')) {
    const parts = text.split('x')
    if (parts.length === 2 && parts.every((part) => /^\d+$/.test(part.trim()))) {
      const w = Number(parts[0])
      const h = Number(parts[1])
      if (w > 0 && h > 0) return [w, h]
    }
  }
  const [rw, rh] = RATIO_WH[String(aspectRatio || '').trim()] || [9, 16]
  const short = SHORT_SIDE[text] || 0
  if (short) {
    if (rw <= rh) return [short, Math.round((short * rh) / rw / 2) * 2]
    return [Math.round((short * rw) / rh / 2) * 2, short]
  }
  if (fallbackW && fallbackH) return [Math.trunc(fallbackW), Math.trunc(fallbackH)]
  return [720, 1280]
}

export function arkBindRefs(prompt: string): string {
  return String(prompt || '').replace(/(?<!@)图片\s*(\d{1,2})/g, '@图片$1')
}

function unwrap(body: Record<string, unknown>): Record<string, unknown> {
  const data = body.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>
    if ('status' in record || 'task_id' in record || 'url' in record) return record
  }
  return body
}

function parseError(status: number, text: string): { code: string; message: string } {
  const body = parseJson(text)
  const err = body.error
  if (err && typeof err === 'object' && !Array.isArray(err)) {
    const rec = err as Record<string, unknown>
    return { code: String(rec.code || ''), message: String(rec.message || '') }
  }
  if (typeof err === 'string') return { code: '', message: err }
  let message = String(body.message || '')
  if (!message) message = String(text || '').slice(0, 300)
  return { code: String(body.code || ''), message }
}

function formatSubmitError(status: number, text: string, modelId: string): string {
  const { code, message } = parseError(status, text)
  const lowCode = code.toLowerCase()
  const lowMsg = message.toLowerCase()
  if (status === 413) {
    if (lowCode.includes('upstream_rejected') || lowMsg.includes('upstream_rejected')) {
      return '上游拒绝请求体：超过上游接收上限。请压缩参考图片/音频/视频，或减少参考素材数量后重试'
    }
    return '请求体超过供应商 80MB 上限。参考素材请先走 upload-url，不要把大文件 Base64 塞进 JSON'
  }
  if (lowCode.includes('insufficient_quota')) {
    return '供应商租户余额不足：请给当前租户充值，或先改用更低分辨率/更短时长；这不是上游余额问题'
  }
  if (lowCode.includes('model_not_allowed')) {
    return `供应商未启用模型 ${modelId}：请在后台模型/供应商映射里启用它，或改用已启用的模型`
  }
  if (lowCode.includes('key_pending')) return '供应商 API Key 待平台审核：请在后台批准该 Key 后再试'
  if (lowCode.includes('key_disabled') || lowCode.includes('key_expired')) {
    return '供应商 API Key 已禁用或过期：请在门户重新创建/续期'
  }
  if (lowCode.includes('tenant_suspended')) return '供应商租户已被停用：请联系平台管理员'
  if (lowCode.includes('ip_not_allowed') || lowCode.includes('region_mismatch')) {
    return '供应商拦截了当前来源 IP/地区：请检查 Key 的 IP 白名单或地区锁定'
  }
  if (message.includes('PrivacyInformation') || lowMsg.includes('privacy information') || message.includes('真人') || message.includes('隐私')) {
    return '上游触发真人内容墙（PrivacyInformation）：参考图包含未授权的真人形象。供应商链路需要上游素材库的真人授权资产（asset://）；建议换用 Seedream 生成的形象图（30 天内）。'
  }
  if (lowCode.includes('insufficient_user_quota') || message.includes('额度不足') || lowMsg.includes('quota')) {
    return '供应商账户额度不足（站点剩余额度 ¥0）：请到站点充值后再试；额度未恢复前该渠道全部模型都不可用'
  }
  if (status === 401 || lowMsg.includes('invalid token')) return '供应商 API Key 无效或已过期，请在设置页更新 Key'
  if (lowCode.includes('model_not_found') || lowMsg.includes('no available channel')) {
    return `供应商未开通模型 ${modelId}（或该模型在当前分组无可用渠道）；请在设置页检查模型 id / 分组`
  }
  if (lowMsg.includes('prompt is required') || lowCode === 'prompt') return '提示词为空：请先生成提示词或手动填写'
  if (lowCode.includes('invalid_request') && message) return `供应商请求参数被拒：${message.slice(0, 300)}`
  return `供应商接口错误 HTTP ${status}: ${code} ${message.slice(0, 300)}`.trim()
}

function looksLikeAudioRejection(status: number, text: string): boolean {
  const { message } = parseError(status, text)
  const combined = `${message} ${text}`.toLowerCase()
  return ['audio', '音频', 'reference_audio', 'audio_url'].some((marker) => combined.includes(marker))
}

function extractTaskId(body: Record<string, unknown>): string {
  const data = unwrap(body)
  for (const key of ['task_id', 'id', 'taskId']) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function extractErrorText(body: Record<string, unknown>): string {
  const data = unwrap(body)
  const err = data.error
  if (err && typeof err === 'object' && !Array.isArray(err)) {
    const rec = err as Record<string, unknown>
    return String(rec.message || rec.code || JSON.stringify(rec))
  }
  if (typeof err === 'string') return err
  for (const key of ['fail_reason', 'failReason', 'error_message', 'message']) {
    const value = data[key]
    if (value) return String(value).slice(0, 300)
  }
  return String(data.status ?? JSON.stringify(data)).slice(0, 300)
}

function extractVideoUrl(bodyInput: Record<string, unknown>, baseUrl: string): string {
  const body = unwrap(bodyInput)
  const candidates: unknown[] = []
  const pushValue = (value: unknown): void => {
    if (typeof value === 'string') candidates.push(value)
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const rec = value as Record<string, unknown>
      candidates.push(rec.url || rec.uri || rec.video_url || rec.result_url || '')
    }
  }
  for (const key of ['url', 'video_url', 'output', 'result_url', 'resultUrl', 'fail_reason', 'download_url', 'downloadUrl', 'file_url', 'fileUrl', 'video']) {
    pushValue(body[key])
  }
  const meta = body.metadata
  if (meta && typeof meta === 'object') {
    const rec = meta as Record<string, unknown>
    candidates.push(rec.url || rec.result_url || '')
  }
  const result = body.result
  if (result && typeof result === 'object') {
    const rec = result as Record<string, unknown>
    candidates.push(rec.url || rec.video_url || rec.result_url || '')
  }
  const content = body.content
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const rec = content as Record<string, unknown>
    candidates.push(rec.video_url || rec.url || '')
  }
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (rec.type === 'video_url' || rec.type === 'video') {
        pushValue(rec.video_url ?? rec.url)
      }
    }
  }
  const data = body.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>
    for (const key of ['url', 'video_url', 'result_url', 'resultUrl', 'download_url', 'downloadUrl', 'output_url', 'file_url', 'fail_reason']) {
      pushValue(rec[key])
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const url = candidate.trim()
    if (!url) continue
    if (url.startsWith('/') && baseUrl) return `${baseUrl.replace(/\/+$/, '')}${url}`
    if (url.startsWith('http://') || url.startsWith('https://')) return url
  }
  return ''
}

function sameHost(url: string, baseUrl: string): boolean {
  try {
    return new URL(url).host.toLowerCase() === new URL(baseUrl).host.toLowerCase()
  } catch {
    return false
  }
}

export interface GenerateVideoParams {
  prompt: string
  referenceImageIds?: string[]
  referenceVideoIds?: string[]
  referenceAudioIds?: string[]
  width?: number
  height?: number
  durationSec?: number
  aspectRatio?: string
  resolution?: string
  model?: string
  onTaskId?: (taskId: string) => void
  onStatus?: (status: string) => void
  pollIntervalMs?: number
  pollTimeoutMs?: number
}

export interface VideoOutput {
  bytes: ArrayBuffer
  ext: 'mp4'
  usage: Record<string, unknown> | null
}

export interface QueryTaskResult {
  status: string
  output?: VideoOutput | null
  video_url?: string
  error?: string
  usage?: Record<string, unknown> | null
}

async function downloadVideo(url: string, base: string, apiKey: string): Promise<ArrayBuffer> {
  const headers: Record<string, string> = {}
  if (sameHost(url, base)) headers.Authorization = `Bearer ${apiKey}`
  const response = await httpRequest({
    url,
    method: 'GET',
    headers,
    timeoutMs: DOWNLOAD_TIMEOUT,
    responseKind: 'bytes',
  })
  if (response.status >= 400) {
    throw new Error(`[供应商] 成片下载失败 HTTP ${response.status}: ${url.slice(0, 160)}`)
  }
  const contentType = String(response.headers['content-type'] || '').toLowerCase()
  if (contentType.includes('json')) {
    throw new Error(`[供应商] 成片地址返回 JSON 而非视频: ${response.text.slice(0, 300)}`)
  }
  if (!response.bytes) throw new Error('[供应商] 成片下载返回空数据')
  return response.bytes
}

export class MobileVideoGenerator {
  lastUsage: Record<string, unknown> | null = null
  lastTaskId = ''
  lastVideoUrl = ''

  async generateSingleVideo(params: GenerateVideoParams): Promise<VideoOutput> {
    const provider = getActiveProvider()
    const apiKey = String(provider?.api_key || '').trim()
    if (!apiKey) {
      throw new Error('[供应商] 未配置 API Key：请在「设置 → 供应商」填写')
    }
    const base = normalizeBaseUrl(String(provider?.base_url || ''))
    const refMode = String(provider?.ref_mode || 'multi').trim().toLowerCase() || 'multi'
    const modelId = String(params.model || '').trim() || DEFAULT_MODEL
    if (!isVideoModel(modelId)) {
      throw new Error(`[供应商] 模型 ${modelId} 是图片/素材模型，不能用于视频生成；请在下拉里选 Seedance / 万相 视频模型`)
    }
    const spec: ModelSpec = { ...specFor(modelId) }
    let paramStyle = spec.param_style || 'newapi_flat'
    if (!['newapi_flat', 'ark_content', 'yuxi_flat'].includes(paramStyle)) {
      throw new Error(`[供应商] 模型 ${modelId} 配置为参数风格 ${paramStyle}，当前生成器尚未实现`)
    }

    const imageMedia: StoredMedia[] = []
    for (const id of params.referenceImageIds || []) {
      const media = await loadStoredMedia(id)
      if (!media) throw new Error(`参考图不存在：${id}`)
      imageMedia.push(media)
    }
    const videoMedia: StoredMedia[] = []
    for (const id of params.referenceVideoIds || []) {
      const media = await loadStoredMedia(id)
      if (!media) throw new Error(`参考视频不存在：${id}`)
      videoMedia.push(media)
    }
    const audioMedia: StoredMedia[] = []
    for (const id of params.referenceAudioIds || []) {
      const media = await loadStoredMedia(id)
      if (!media) throw new Error(`参考音频不存在：${id}`)
      audioMedia.push(media)
    }

    let videoItems: ContentItem[] = []
    if (videoMedia.length) {
      const policy = policyForRefVideo(modelId)
      if (!policy) {
        throw new Error(`[供应商] 模型 ${modelId} 暂不支持参考视频；请在供应商 /v1/models 中确认 capabilities.ref_video_cap 后再试`)
      }
      const built = await buildVideoItems(videoMedia, policy, uploadVideoMedia)
      videoItems = built.items
    }

    const isMega = modelId.startsWith('m-')
    const isYuxi = modelId.startsWith('yx-')
    const isJy = modelId.endsWith('-jy')
    let audioItems: ContentItem[] = []
    let audioUrls: string[] = []
    if (audioMedia.length) {
      const audioCap = relayRefAudioCap(modelId)
      if (audioCap <= 0) {
        throw new Error(`[供应商] 模型 ${modelId} 未声明参考音频能力（capabilities.ref_audio_cap）`)
      }
      const standalone = audioCanStandalone(modelId)
      if (!imageMedia.length && !videoMedia.length && !standalone) {
        throw new Error('[供应商] 参考音频必须搭配至少一张参考图或参考视频')
      }
      try {
        const limits = audioLimits(modelId)
        const built = await buildAudioItems(audioMedia, uploadAudioMedia, {
          requireImage: !standalone,
          hasImage: Boolean(imageMedia.length || videoMedia.length),
          maxFiles: audioCap,
          maxTotalSec: limits.maxTotalSec,
          maxPerFileSec: limits.maxPerFileSec,
        })
        audioItems = built.items
        if (isMega || isYuxi) audioUrls = built.meta.urls
      } catch (error) {
        if (error instanceof RefAudioError) throw new Error(`[供应商] 参考音频准备失败：${error.message}`)
        throw error
      }
    }

    const entry: CatalogModelEntry = modelsForBase(base)[modelId] || {}
    const dynamicCaps = asRecord(entry.capabilities)
    const dynamicPricing = asRecord(entry.pricing)
    const styleMap: Record<string, string> = {
      m_flat: 'newapi_flat',
      channel2_flat: 'yuxi_flat',
      ark_content: 'ark_content',
    }
    const catalogStyle = String(entry.video_api_style || '').trim().toLowerCase()
    if (catalogStyle && styleMap[catalogStyle]) paramStyle = styleMap[catalogStyle]
    if (videoItems.length && paramStyle !== 'ark_content') {
      throw new Error(`[供应商] 模型 ${modelId} 的协议（${paramStyle}）暂不支持参考视频载荷`)
    }
    if (audioItems.length && paramStyle !== 'ark_content' && !isMega && !isYuxi) {
      throw new Error(`[供应商] 模型 ${modelId} 的协议（${paramStyle}）暂不支持参考音频载荷`)
    }

    const catalogSubmitPath = String(entry.submit_path || '').trim()
    if (catalogSubmitPath.startsWith('/')) spec.submit_path = catalogSubmitPath
    const submitPath = String(spec.submit_path || '/v2/video/generations')

    const priceRes = asRecord(dynamicPricing.by_resolution)
    const capRes = Array.isArray(dynamicCaps.resolutions) ? dynamicCaps.resolutions : []
    let allowedRes = mergeResolutions(
      Object.keys(priceRes),
      capRes.map((value) => String(value)),
    )
    if (!allowedRes.length) allowedRes = mergeResolutions(spec.resolutions || ['720p'], [])
    const resValue = clampResolution(String(params.resolution || '720p'), allowedRes)
    const [w, h] = sizeFor(String(params.aspectRatio || '9:16'), resValue, params.width, params.height)

    const durations = resolutionDurationOptions(
      modelId,
      resValue,
      base,
      (spec.durations || [5, 10]).map((value) => Math.trunc(value)),
    )
    const durRaw = Math.round(Number(params.durationSec || 0))
    const dur = Number.isFinite(durRaw) ? durRaw : durations[0]
    if (!durations.includes(dur)) {
      throw new Error(`[供应商] 模型 ${modelId} 不支持 ${dur} 秒；可选时长：${durations.join('、')}`)
    }

    // 参考图上限：上游动态能力优先，single 模式强制 1 张。
    let cap = refMode === 'single'
      ? REF_IMAGE_CAP
      : refImageCapForModel(modelId, base, Number(spec.ref_image_cap || REF_IMAGE_CAP))
    if (refMode === 'single') cap = Math.min(cap, REF_IMAGE_CAP)
    const refs = imageMedia.slice(0, cap)

    let imageUrl = ''
    let contentRefs: string[] = []
    const metadata: Record<string, unknown> = {}
    if (refs.length) {
      let urls: string[]
      try {
        urls = await Promise.all(refs.map((media) => uploadImageMedia(media)))
      } catch (error) {
        const detail = error instanceof RelayUploadError ? error.message : String(error instanceof Error ? error.message : error)
        if (isJy) throw new Error(`[供应商] 剪映渠道参考图转公网 URL 失败：${detail}`)
        throw new Error(`[供应商] 参考图上传失败：${detail}`)
      }
      if (!urls.length) {
        if (isJy) {
          throw new Error('[供应商] 剪映渠道参考图全部上传失败（图床不可用），已终止提交')
        }
        throw new Error('[供应商] 参考图上传未返回 file_url，已终止提交')
      }
      imageUrl = urls[0]
      if (urls.length > 1) contentRefs = urls
      if (!isMega && !isYuxi && !isJy && refMode === 'multi' && urls.length > 1) {
        metadata.reference_images = urls
      }
    }

    const prompt = String(params.prompt || '')
    const aspectRatio = String(params.aspectRatio || '9:16')
    let payload: Record<string, unknown>
    if (paramStyle === 'ark_content') {
      const arkImages: ContentItem[] = []
      const allUrls = Array.from(new Set([imageUrl, ...contentRefs].filter(Boolean)))
      for (const url of allUrls) {
        arkImages.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
      }
      payload = {
        model: modelId,
        content: [
          { type: 'text', text: arkBindRefs(prompt) },
          ...arkImages,
          ...videoItems,
          ...audioItems,
        ],
        duration: dur,
        ratio: aspectRatio,
        resolution: String(params.resolution || '720p').toLowerCase(),
      }
    } else if (paramStyle === 'yuxi_flat' || isYuxi) {
      payload = {
        model: modelId,
        prompt,
        seconds: dur,
        resolution: resValue,
        aspect_ratio: aspectRatio || '16:9',
      }
      const imageUrls = Array.from(new Set([imageUrl, ...contentRefs].filter(Boolean)))
      if (imageUrls.length) payload.image_urls = imageUrls
      if (audioUrls.length) payload.audio_urls = audioUrls
    } else if (isMega) {
      payload = {
        model: modelId,
        prompt,
        duration: dur,
        resolution: resValue,
        ratio: aspectRatio,
      }
      const referenceImages = Array.from(new Set([imageUrl, ...contentRefs].filter(Boolean)))
      if (referenceImages.length) payload.reference_images = referenceImages
      if (audioUrls.length) payload.reference_audios = audioUrls
    } else {
      payload = {
        model: modelId,
        prompt,
        duration: dur,
        width: w,
        height: h,
        n: 1,
      }
      if (contentRefs.length) {
        payload.content = contentRefs.map((url) => ({ type: 'image_url', image_url: { url } }))
      } else if (imageUrl) {
        payload.image = imageUrl
      }
      if (Object.keys(metadata).length) payload.metadata = metadata
    }

    const headers = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    }
    const submitUrl = `${base}${submitPath}`
    let response: { status: number; text: string } | null = null
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await httpRequest({
          url: submitUrl,
          method: 'POST',
          headers,
          body: payload,
          timeoutMs: SUBMIT_TIMEOUT,
        })
        break
      } catch (error) {
        lastError = error
        if (attempt < 2) await sleep(3000 * 2 ** attempt)
      }
    }
    if (!response) {
      throw new Error(`[供应商] 提交失败（网络异常，已重试 2 次）: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
    }
    if (response.status >= 400) {
      let detail = formatSubmitError(response.status, response.text, modelId)
      if (audioItems.length && looksLikeAudioRejection(response.status, response.text)) {
        detail += '\n本次提交包含参考音频。该供应商/渠道可能未开放 Seedance 音频能力；请移除参考音频，或换用已确认支持音频的模型后重试。'
      }
      throw new Error(detail)
    }
    const submitBody = parseJson(response.text)
    const taskId = extractTaskId(submitBody)
    if (!taskId) throw new Error(`[供应商] 提交未返回 task_id: ${response.text.slice(0, 300)}`)
    this.lastTaskId = taskId
    params.onTaskId?.(taskId)
    this.lastUsage = { provider: 'newapi', model: modelId, duration: dur, ref_mode: refMode }

    const pollInterval = params.pollIntervalMs ?? POLL_INTERVAL
    const deadline = Date.now() + (params.pollTimeoutMs ?? POLL_TIMEOUT_SEC)
    const pollUrl = `${base}${submitPath}/${encodeURIComponent(taskId)}`
    let lastStatus = ''
    while (Date.now() < deadline) {
      await sleep(pollInterval)
      let poll: { status: number; text: string }
      try {
        poll = await httpRequest({ url: pollUrl, method: 'GET', headers, timeoutMs: SUBMIT_TIMEOUT })
      } catch {
        continue
      }
      if (poll.status === 429 || poll.status >= 500) continue
      if (poll.status >= 400) {
        throw new Error(`[供应商] 查询任务失败 HTTP ${poll.status}: ${poll.text.slice(0, 300)}`)
      }
      const data = unwrap(parseJson(poll.text))
      const status = String(data.status || '').toLowerCase()
      if (status && status !== lastStatus) {
        lastStatus = status
        params.onStatus?.(status)
      }
      if (DONE_MARKERS.includes(status)) {
        const usage = asRecord(data.usage)
        if (Object.keys(usage).length) {
          const baseUsage = this.lastUsage || {}
          this.lastUsage = {
            ...baseUsage,
            total_tokens: Number(usage.total_tokens || 0),
            completion_tokens: Number(usage.completion_tokens || 0),
            total_seconds: Number(data.duration || dur || 0),
          }
        }
        const url = extractVideoUrl(data, base)
        if (!url) throw new Error(`[供应商] 任务完成但无视频地址: ${JSON.stringify(data).slice(0, 300)}`)
        this.lastVideoUrl = url
        await sleep(1000)
        const bytes = await downloadVideo(url, base, apiKey)
        return { bytes, ext: 'mp4', usage: this.lastUsage }
      }
      if (FAILED_MARKERS.includes(status)) {
        throw new Error(`[供应商] 任务失败: ${extractErrorText(data)}`)
      }
    }
    throw new Error(`[供应商] 轮询超时（${Math.round(POLL_TIMEOUT_SEC / 60000)} 分钟）task=${taskId}；任务可能仍在上游运行，请勿直接重试以免重复扣费`)
  }

  async queryExistingTask(
    providerTaskId: string,
    modelId = '',
    download = true,
  ): Promise<QueryTaskResult> {
    const provider = getActiveProvider()
    const apiKey = String(provider?.api_key || '').trim()
    if (!apiKey) throw new Error('[供应商] 未配置 API Key，无法核对上游任务')
    const base = normalizeBaseUrl(String(provider?.base_url || ''))
    const spec = modelId ? specFor(modelId) : null
    const entry = modelId ? modelsForBase(base)[modelId] : undefined
    const catalogPath = String(entry?.submit_path || '').trim()
    const submitPath = catalogPath.startsWith('/')
      ? catalogPath
      : String(spec?.submit_path || '/v2/video/generations')
    const headers = { Authorization: `Bearer ${apiKey}` }
    const response = await httpRequest({
      url: `${base}${submitPath}/${encodeURIComponent(providerTaskId)}`,
      method: 'GET',
      headers,
      timeoutMs: SUBMIT_TIMEOUT,
    })
    if (response.status >= 400) {
      throw new Error(`[供应商] 查询上游任务失败 HTTP ${response.status}: ${response.text.slice(0, 300)}`)
    }
    const data = unwrap(parseJson(response.text))
    const status = String(data.status || '').toLowerCase()
    if (DONE_MARKERS.includes(status)) {
      const usage = asRecord(data.usage)
      if (Object.keys(usage).length) {
        this.lastUsage = {
          total_tokens: Number(usage.total_tokens || 0),
          completion_tokens: Number(usage.completion_tokens || 0),
          total_seconds: Number(data.duration || 0),
        }
      }
      const url = extractVideoUrl(data, base)
      if (!url) throw new Error('[供应商] 上游任务已完成，但没有视频地址')
      this.lastVideoUrl = url
      if (!download) {
        return { status: 'succeeded', output: null, video_url: url, usage: this.lastUsage }
      }
      const bytes = await downloadVideo(url, base, apiKey)
      return {
        status: 'succeeded',
        output: { bytes, ext: 'mp4', usage: this.lastUsage },
        video_url: url,
        usage: this.lastUsage,
      }
    }
    if (FAILED_MARKERS.includes(status)) {
      return { status: 'failed', error: extractErrorText(data), usage: {} }
    }
    return { status: status || 'unknown', usage: {} }
  }
}
