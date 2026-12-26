import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { clientLog } from './logger'
import type { SettingsStore } from './settings'
import type {
  GeneratorInfo,
  ProviderMutationResult,
  ProviderPayload,
  ProviderProfilesResult,
  ReferenceImage,
  RelayBalanceResult,
  RelayModelsResult,
  RelayRedeemResult,
  RelaySettings,
  RelayTestResult,
  VideoTask,
  WorkerSettings,
} from '../shared/types'
import type { RelayCatalog, RelayProxyResult } from '../shared/peerTypes'
import type {
  LocalAsrJobSnapshot,
  LocalModelStatus,
  LocalResolvedWork,
} from '../shared/peerTranscribe'

// 服务端 422 的字段名是英文字段，翻成中文后用户才知道该改哪里。
const FIELD_LABELS: Record<string, string> = {
  base_url: '供应商地址',
  api_key: 'API Key',
  provider_name: '供应商名称',
  provider_type: '供应商类型',
  model_ids: '模型列表',
  ref_mode: '参考模式',
  prompt: '提示词',
  model: '模型',
  concurrency: '并发数',
}

function validationError(item: { loc?: unknown[]; msg?: string; type?: string }): string {
  const field = (item.loc || []).filter((part) => part !== 'body').join('.')
  const label = FIELD_LABELS[field] || field
  if (item.type === 'string_too_short' || item.type === 'too_short') return `${label}不能为空`
  if (item.type === 'missing') return `缺少${label}`
  return label ? `${label}：${item.msg || '格式不正确'}` : item.msg || '格式不正确'
}

function responseError(status: number, text: string): Error {
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.detail === 'string') return new Error(parsed.detail)
    if (Array.isArray(parsed?.detail)) {
      const messages = parsed.detail
        .map((item: { loc?: unknown[]; msg?: string; type?: string }) => validationError(item))
        .filter(Boolean)
      if (messages.length > 0) return new Error(messages.join('；'))
    }
  } catch {
    // 非 JSON 错误体按原文返回。
  }
  return new Error(text || `HTTP ${status}`)
}

const UPLOAD_RULES = {
  image: {
    extensions: new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff']),
    // 10MB 以上由服务端自动压缩；这里只拦截极端大文件，避免内存占用。
    maxBytes: 100 * 1024 * 1024,
    label: '参考图',
  },
  video: {
    extensions: new Set(['.mp4', '.mov']),
    maxBytes: 50 * 1024 * 1024,
    label: '参考视频',
  },
  audio: {
    extensions: new Set(['.mp3', '.wav']),
    maxBytes: 15 * 1024 * 1024,
    label: '参考音频',
  },
} as const

async function validateUpload(filePath: string, kind: keyof typeof UPLOAD_RULES) {
  const rule = UPLOAD_RULES[kind]
  const suffix = extname(filePath).toLowerCase()
  if (!rule.extensions.has(suffix)) {
    throw new Error(`${rule.label}格式不支持：${suffix || '无扩展名'}`)
  }
  const info = await stat(filePath)
  if (!info.isFile()) throw new Error(`${rule.label}不是文件：${filePath}`)
  if (info.size <= 0) throw new Error(`${rule.label}文件为空`)
  if (info.size > rule.maxBytes) {
    throw new Error(`${rule.label}超过 ${rule.maxBytes / 1024 / 1024}MB 上限，请压缩后重试`)
  }
}

export class LiteApi {
  constructor(private readonly settings: SettingsStore) {}

  private baseUrl(): string {
    return this.settings.get('serverUrl').replace(/\/+$/, '')
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.settings.get('accessToken')}` }
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const method = init?.method || 'GET'
    try {
      const response = await fetch(`${this.baseUrl()}${path}`, {
        ...init,
        headers: { ...this.headers(), ...(init?.headers || {}) },
      })
      if (!response.ok) {
        const text = await response.text()
        // 401 基本都是本地后端和客户端令牌没对齐，直接告诉用户怎么修。
        if (response.status === 401) {
          throw new Error('访问令牌无效：本地后端和客户端令牌不一致，请到设置页点「重置本地令牌」后重试')
        }
        throw responseError(response.status, text)
      }
      return (await response.json()) as T
    } catch (error) {
      clientLog.error('api', error, `${method} ${path}`)
      throw error
    }
  }

  health() {
    return this.request<{ status: string; version: string }>('/api/health')
  }

  models() {
    return this.request<{ models: GeneratorInfo[] }>('/api/v1/models')
  }

  refreshModels() {
    return this.request<{ models: GeneratorInfo[] }>('/api/v1/models/refresh', {
      method: 'POST',
    })
  }

  relaySettings() {
    return this.request<RelaySettings>('/api/v1/settings/relay')
  }

  workerSettings() {
    return this.request<WorkerSettings>('/api/v1/settings/worker')
  }

  saveWorkerSettings(concurrency: number) {
    return this.request<WorkerSettings & { ok: boolean }>('/api/v1/settings/worker', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency }),
    })
  }

  saveRelaySettings(payload: {
    base_url: string
    api_key: string
    model_ids: string[]
    ref_mode: string
    provider_name: string
    provider_type: 'newapi' | 'generic'
  }) {
    return this.request<{ ok: boolean; settings: RelaySettings }>('/api/v1/settings/relay', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  testRelay(payload: { base_url: string; api_key: string }) {
    return this.request<RelayTestResult>('/api/v1/settings/relay/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  syncRelayModels() {
    return this.request<RelayModelsResult>('/api/v1/settings/relay/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ save: false }),
    })
  }

  providers() {
    return this.request<ProviderProfilesResult>('/api/v1/settings/providers')
  }

  createProvider(payload: ProviderPayload & { activate?: boolean }) {
    return this.request<ProviderMutationResult>('/api/v1/settings/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  updateProvider(providerId: string, payload: Partial<ProviderPayload>) {
    return this.request<ProviderMutationResult>(
      `/api/v1/settings/providers/${encodeURIComponent(providerId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    )
  }

  deleteProvider(providerId: string) {
    return this.request<ProviderMutationResult>(
      `/api/v1/settings/providers/${encodeURIComponent(providerId)}`,
      { method: 'DELETE' },
    )
  }

  activateProvider(providerId: string) {
    return this.request<ProviderMutationResult>(
      `/api/v1/settings/providers/${encodeURIComponent(providerId)}/activate`,
      { method: 'POST' },
    )
  }

  testProvider(providerId: string, payload: { base_url: string; api_key: string }) {
    return this.request<RelayTestResult & { provider_id: string }>(
      `/api/v1/settings/providers/${encodeURIComponent(providerId)}/test`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    )
  }

  syncProviderModels(providerId: string) {
    return this.request<RelayModelsResult & { provider_id: string }>(
      `/api/v1/settings/providers/${encodeURIComponent(providerId)}/models`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ save: false }),
      },
    )
  }

  relayBalance(force = false) {
    return this.request<RelayBalanceResult>(
      `/api/v1/relay/balance${force ? '?force=true' : ''}`,
    )
  }

  relayRedeem(code: string) {
    return this.request<RelayRedeemResult>('/api/v1/relay/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
  }

  // 同行监控经本地后端转发到供应商，供应商 Key 不进渲染层。
  // 上游报错时后端仍回 200，真实状态码在 body.status 里，由界面做文案映射。
  relayData(path: string, payload: Record<string, unknown>) {
    return this.request<RelayProxyResult>('/api/v1/relay/data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, payload }),
    })
  }

  relayChat(body: Record<string, unknown>) {
    return this.request<RelayProxyResult>('/api/v1/relay/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    })
  }

  relayCatalog() {
    return this.request<RelayCatalog>('/api/v1/relay/catalog')
  }

  private async uploadFile(filePath: string, endpoint: string): Promise<ReferenceImage> {
    const data = await readFile(filePath)
    const form = new FormData()
    form.append('file', new Blob([data]), basename(filePath))
    return this.request<ReferenceImage>(endpoint, {
      method: 'POST',
      body: form,
    })
  }

  // 缩略图由后端用 Pillow 统一生成：Electron 的 nativeImage 解不了 WebP 等格式。
  private async referenceThumbnail(mediaId: string): Promise<string> {
    try {
      const response = await fetch(
        `${this.baseUrl()}/api/v1/reference-media/${encodeURIComponent(mediaId)}/thumbnail`,
        { headers: this.headers() },
      )
      if (!response.ok) return ''
      const bytes = Buffer.from(await response.arrayBuffer())
      return `data:image/jpeg;base64,${bytes.toString('base64')}`
    } catch (error) {
      clientLog.warn('upload', 'thumbnail failed', error)
      return ''
    }
  }

  async uploadReference(filePath: string): Promise<ReferenceImage> {
    await validateUpload(filePath, 'image')
    const uploaded = await this.uploadFile(filePath, '/api/v1/reference-images')
    const preview = await this.referenceThumbnail(uploaded.reference_id)
    return { ...uploaded, preview }
  }

  async uploadReferenceVideo(filePath: string): Promise<ReferenceImage> {
    await validateUpload(filePath, 'video')
    return this.uploadFile(filePath, '/api/v1/reference-videos')
  }

  async uploadReferenceAudio(filePath: string): Promise<ReferenceImage> {
    await validateUpload(filePath, 'audio')
    return this.uploadFile(filePath, '/api/v1/reference-audios')
  }

  createTask(payload: {
    prompt: string
    model: string
    duration: number
    aspect_ratio: string
    resolution: string
    reference_ids: string[]
    reference_video_ids: string[]
    reference_audio_ids: string[]
  }) {
    return this.request<{ task_id: string; status: string }>('/api/v1/video-tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  async referenceMedia(mediaId: string): Promise<ReferenceImage> {
    const meta = await this.request<{
      reference_id: string
      filename: string
      path: string
      size: number
      kind: 'image' | 'video' | 'audio'
    }>(`/api/v1/reference-media/${encodeURIComponent(mediaId)}`)
    const preview = meta.kind === 'image' ? await this.referenceThumbnail(meta.reference_id) : ''
    return {
      reference_id: meta.reference_id,
      filename: meta.filename,
      size: meta.size,
      preview,
    }
  }

  reuseTask(
    taskId: string,
    payload: {
      prompt: string
      model: string
      duration: number
      aspect_ratio: string
      resolution: string
      reference_ids: string[]
      reference_video_ids: string[]
      reference_audio_ids: string[]
    },
  ) {
    return this.request<{ task_id: string; status: string }>(
      `/api/v1/video-tasks/${encodeURIComponent(taskId)}/reuse`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    )
  }

  tasks() {
    return this.request<{ tasks: VideoTask[] }>('/api/v1/video-tasks')
  }

  task(taskId: string) {
    return this.request<VideoTask>(`/api/v1/video-tasks/${encodeURIComponent(taskId)}`)
  }

  retryTask(taskId: string) {
    return this.request<{ task_id: string; status: string }>(
      `/api/v1/video-tasks/${encodeURIComponent(taskId)}/retry`,
      { method: 'POST' },
    )
  }

  recoverTask(taskId: string, refreshUrl = false) {
    return this.request<{ status: string; recovered: boolean; task: VideoTask }>(
      `/api/v1/video-tasks/${encodeURIComponent(taskId)}/recover${refreshUrl ? '?refresh_url=true' : ''}`,
      { method: 'POST' },
    )
  }

  async previewTask(taskId: string): Promise<ArrayBuffer> {
    try {
      const response = await fetch(
        `${this.baseUrl()}/api/v1/video-tasks/${encodeURIComponent(taskId)}/download`,
        { headers: this.headers() },
      )
      if (!response.ok) {
        throw responseError(response.status, await response.text())
      }
      return await response.arrayBuffer()
    } catch (error) {
      clientLog.error('preview', error, `task ${taskId}`)
      throw error
    }
  }

  localAsrStatus() {
    return this.request<LocalModelStatus>('/api/v1/local-asr/status')
  }

  localAsrJob() {
    return this.request<{ job: LocalAsrJobSnapshot | null }>('/api/v1/local-asr/job')
  }

  localAsrDownloadModel(baseUrl = '') {
    return this.request<{ ok: boolean; job: LocalAsrJobSnapshot | null }>(
      '/api/v1/local-asr/model',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: baseUrl }),
      },
    )
  }

  localAsrDeleteModel() {
    return this.request<{ ok: boolean; status: LocalModelStatus }>(
      '/api/v1/local-asr/model',
      { method: 'DELETE' },
    )
  }

  localAsrTranscribe(url: string, awemeId = '') {
    return this.request<{ ok: boolean; job: LocalAsrJobSnapshot | null }>(
      '/api/v1/local-asr/transcribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, aweme_id: awemeId }),
      },
    )
  }

  localAsrResolve(url: string, awemeId = '') {
    return this.request<{ ok: boolean; work: LocalResolvedWork }>(
      '/api/v1/local-asr/resolve',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, aweme_id: awemeId }),
      },
    )
  }

  localAsrDownloadVideo(url: string, awemeId = '') {
    return this.request<{ ok: boolean; job: LocalAsrJobSnapshot | null }>(
      '/api/v1/local-asr/video',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, aweme_id: awemeId }),
      },
    )
  }

  localAsrCancel() {
    return this.request<{ ok: boolean }>('/api/v1/local-asr/cancel', { method: 'POST' })
  }

  async downloadTask(taskId: string): Promise<string> {
    try {
      const response = await fetch(
        `${this.baseUrl()}/api/v1/video-tasks/${encodeURIComponent(taskId)}/download`,
        { headers: this.headers() },
      )
      if (!response.ok) {
        throw responseError(response.status, await response.text())
      }
      const task = await this.task(taskId)
      const date = /^\d{4}-\d{2}-\d{2}/.test(task.created_at || '')
        ? task.created_at.slice(0, 10)
        : new Date().toISOString().slice(0, 10)
      const dir = join(this.settings.get('downloadDir'), date, taskId)
      await mkdir(dir, { recursive: true })
      const path = join(dir, `${taskId}.mp4`)
      await writeFile(path, Buffer.from(await response.arrayBuffer()))
      clientLog.info('download', `saved ${taskId} to ${path}`)
      return path
    } catch (error) {
      clientLog.error('download', error, `task ${taskId}`)
      throw error
    }
  }
}
