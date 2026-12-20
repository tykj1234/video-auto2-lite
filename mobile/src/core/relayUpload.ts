// 从 server/app/generators/relay_upload.py 迁移：本地素材 → 预签名直传 → 公网 file_url。
// 协议：POST {base}/v1/files/upload-url → PUT upload_url 字节；过期用 /v1/files/read-url 续签。
import { httpRequest } from './http'
import { getActiveProvider } from './providers'
import { normalizeBaseUrl } from './relayClient'
import type { StoredMedia } from './uploads'

const CACHE_KEY = 'video2:relayUploads:v1'
const URL_TTL_MS = 23 * 3600 * 1000
const FILE_ID_TTL_MS = 6 * 24 * 3600 * 1000
const MAX_IMAGE = 10 * 1024 * 1024
const MAX_VIDEO = 50 * 1024 * 1024
const MAX_AUDIO = 15 * 1024 * 1024

const ALLOWED_IMAGES = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff'])
const ALLOWED_VIDEOS = new Set(['.mp4', '.mov'])
const ALLOWED_AUDIOS = new Set(['.mp3', '.wav'])

export class RelayUploadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RelayUploadError'
  }
}

interface UploadCacheEntry {
  file_id: string
  url: string
  at: number
  uploaded_at: number
  name: string
  size: number
}

type UploadCache = Record<string, UploadCacheEntry>

function mapError(status: number, body: string): string {
  const low = String(body || '').toLowerCase()
  if (status === 413 || low.includes('request_too_large')) {
    return '请求体超过供应商 80MB 上限，请减少素材或压缩后重试'
  }
  if (low.includes('upstream_rejected')) {
    return '上游拒绝接收：请求体超过上游大小限制，请压缩素材或减少参考文件'
  }
  if (low.includes('unsupported_file_type')) return '供应商不接受当前图片格式'
  if (low.includes('file_too_large')) return '参考素材超过供应商大小上限，请压缩后重试'
  if (low.includes('upload_quota_exceeded') || status === 429) return '供应商今日直传配额已用完，请明天再试'
  if (low.includes('storage_unavailable') || status === 503) return '供应商文件存储暂不可用，请稍后重试'
  if (status === 401 || status === 403) return '供应商 API Key 无权上传文件或已失效'
  return `供应商文件上传失败 HTTP ${status}: ${String(body || '').slice(0, 200)}`
}

function loadCache(): UploadCache {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as UploadCache)
      : {}
  } catch {
    return {}
  }
}

function saveCache(cache: UploadCache): void {
  try {
    const now = Date.now()
    const pruned: UploadCache = {}
    for (const [key, value] of Object.entries(cache)) {
      const uploadedAt = Number(value?.uploaded_at || value?.at || 0)
      if (now - uploadedAt < FILE_ID_TTL_MS) pruned[key] = value
    }
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(pruned))
  } catch {
    // 缓存写不进去不影响上传。
  }
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const payload = JSON.parse(text) as unknown
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function renewUrl(fileId: string, base: string, key: string): Promise<string | null> {
  let response: { status: number; text: string }
  try {
    response = await httpRequest({
      url: `${base}/v1/files/read-url`,
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: { file_id: fileId },
      timeoutMs: 20000,
    })
  } catch (error) {
    throw new RelayUploadError(`供应商文件 URL 续签失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status === 200) {
    const payload = parseJsonRecord(response.text) || {}
    return String(payload.file_url || '') || null
  }
  if (response.status === 404 || response.status === 410) return null
  throw new RelayUploadError(mapError(response.status, response.text.slice(0, 300)))
}

async function uploadBytes(
  referenceId: string,
  filename: string,
  contentType: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const provider = getActiveProvider()
  const apiKey = String(provider?.api_key || '').trim()
  if (!apiKey) throw new RelayUploadError('未配置供应商 API Key，无法上传参考素材')
  const base = normalizeBaseUrl(String(provider?.base_url || ''))
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
  const cacheKey = `${base}|${referenceId}`
  const cache = loadCache()
  const cached = cache[cacheKey]
  if (cached) {
    const now = Date.now()
    if (cached.url && now - Number(cached.at || 0) < URL_TTL_MS) return cached.url
    const fileId = String(cached.file_id || '')
    const uploadedAt = Number(cached.uploaded_at || cached.at || 0)
    if (fileId && now - uploadedAt < FILE_ID_TTL_MS) {
      const renewed = await renewUrl(fileId, base, apiKey)
      if (renewed) {
        cache[cacheKey] = { ...cached, url: renewed, at: now }
        saveCache(cache)
        return renewed
      }
    }
  }

  let uploadUrl = ''
  let fileUrl = ''
  let fileId = ''
  let uploadHeaders: Record<string, string> = {}
  try {
    const response = await httpRequest({
      url: `${base}/v1/files/upload-url`,
      method: 'POST',
      headers,
      body: { filename, size: bytes.length, content_type: contentType },
      timeoutMs: 60000,
    })
    if (response.status !== 200) {
      throw new RelayUploadError(mapError(response.status, response.text.slice(0, 400)))
    }
    const payload = parseJsonRecord(response.text)
    if (!payload) throw new RelayUploadError('供应商上传响应格式异常')
    uploadUrl = String(payload.upload_url || '')
    fileUrl = String(payload.file_url || '')
    fileId = String(payload.file_id || '')
    if (!uploadUrl || !fileUrl) throw new RelayUploadError('供应商未返回 upload_url/file_url')
    const rawHeaders = payload.upload_headers
    if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
      for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
        uploadHeaders[String(key)] = String(value)
      }
    }
  } catch (error) {
    if (error instanceof RelayUploadError) throw error
    throw new RelayUploadError(`供应商文件上传网络失败：${error instanceof Error ? error.message : String(error)}`)
  }

  const declared = uploadHeaders['Content-Length'] ?? uploadHeaders['content-length']
  if (declared !== undefined && String(declared) !== String(bytes.length)) {
    throw new RelayUploadError(`供应商签名 Content-Length 与文件大小不一致：${declared} != ${bytes.length}`)
  }
  if (!uploadHeaders['Content-Type'] && !uploadHeaders['content-type']) {
    uploadHeaders['Content-Type'] = contentType
  }
  uploadHeaders['Content-Length'] = String(bytes.length)

  try {
    const put = await httpRequest({
      url: uploadUrl,
      method: 'PUT',
      headers: uploadHeaders,
      rawBody: bytes,
      timeoutMs: 300000,
    })
    if (put.status !== 200 && put.status !== 201 && put.status !== 204) {
      throw new RelayUploadError(mapError(put.status, put.text.slice(0, 400)))
    }
  } catch (error) {
    if (error instanceof RelayUploadError) throw error
    throw new RelayUploadError(`供应商文件上传网络失败：${error instanceof Error ? error.message : String(error)}`)
  }

  const now = Date.now()
  cache[cacheKey] = {
    file_id: fileId,
    url: fileUrl,
    at: now,
    uploaded_at: now,
    name: filename,
    size: bytes.length,
  }
  saveCache(cache)
  return fileUrl
}

function assertAllowed(media: StoredMedia, kind: 'image' | 'video' | 'audio'): void {
  const suffix = String(media.suffix || '').toLowerCase()
  if (kind === 'image') {
    if (!ALLOWED_IMAGES.has(suffix)) throw new RelayUploadError('参考图仅支持 jpg/jpeg/png/webp/bmp/gif/tif')
    if (media.size > MAX_IMAGE) throw new RelayUploadError('参考图超过 10MB 上限，请压缩后重试')
    return
  }
  if (kind === 'video') {
    if (!ALLOWED_VIDEOS.has(suffix)) throw new RelayUploadError(`参考视频格式不支持：${suffix}`)
    if (media.size > MAX_VIDEO) throw new RelayUploadError('参考视频超过 50MB 上限，请压缩后重试')
    return
  }
  if (!ALLOWED_AUDIOS.has(suffix)) throw new RelayUploadError(`参考音频格式不支持：${suffix}`)
  if (media.size > MAX_AUDIO) throw new RelayUploadError('参考音频超过 15MB 上限，请压缩后重试')
}

function uploadMedia(media: StoredMedia, kind: 'image' | 'video' | 'audio'): Promise<string> {
  assertAllowed(media, kind)
  const filename = `${media.referenceId}${media.suffix}`
  return uploadBytes(media.referenceId, filename, media.contentType, media.data)
}

export function uploadImageMedia(media: StoredMedia): Promise<string> {
  return uploadMedia(media, 'image')
}

export function uploadVideoMedia(media: StoredMedia): Promise<string> {
  return uploadMedia(media, 'video')
}

export function uploadAudioMedia(media: StoredMedia): Promise<string> {
  return uploadMedia(media, 'audio')
}
