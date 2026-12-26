// 本机离线语音转写（安卓原生插件 LocalTranscribe）：视频下载、抽音频、SenseVoice 识别全在手机完成，
// 不上传视频/音频、不消耗供应商流量；模型按需下载（约 240MB）。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface LocalModelStatus {
  /** 当前平台是否支持本机转写（仅安卓 App）。 */
  supported: boolean
  installed: boolean
  model_size: number
  model_dir: string
  busy: boolean
  engine: string
  model: string
}

export interface LocalProgress {
  stage: 'download' | 'resolving' | 'downloading' | 'extracting' | 'transcribing' | 'done' | string
  received?: number
  total?: number
  percent?: number
  file?: string
  chunk?: number
  chunks?: number
}

export interface LocalSegment {
  start_ms: number
  end_ms: number
  text: string
}

export interface LocalAuthor {
  unique_id?: string
  short_id?: string
  platform_uid?: string
  nickname?: string
  avatar_url?: string
  follower_count?: number
}

export interface LocalResult {
  text: string
  duration_ms: number
  segments: LocalSegment[]
  elapsed_ms: number
  video_bytes: number
  video_path?: string
  video_name?: string
  video_duration_sec?: number
  video_width?: number
  video_height?: number
  audio_ms?: number
  extract_ms: number
  asr_ms: number
  model_load_ms: number
  author?: LocalAuthor | null
}

export interface LocalVideoResult {
  video_path: string
  video_name: string
  video_bytes: number
  duration_sec: number
  width: number
  height: number
}

export interface LocalResolvedWork {
  aweme_id: string
  desc_text: string
  cover_url: string
  video_url: string
  duration_ms: number
  is_image: boolean
  author?: LocalAuthor | null
}

interface LocalTranscribePlugin {
  status(): Promise<Omit<LocalModelStatus, 'supported'>>
  downloadModel(options?: { baseUrl?: string }): Promise<Omit<LocalModelStatus, 'supported'>>
  deleteModel(): Promise<{ ok: boolean }>
  transcribe(options: { url: string; awemeId?: string }): Promise<LocalResult>
  downloadVideo(options: { url: string; awemeId?: string }): Promise<LocalVideoResult>
  resolveLink(options: { url: string; awemeId?: string }): Promise<LocalResolvedWork>
  cancel(): Promise<{ ok: boolean }>
  addListener(eventName: 'progress', listener: (data: LocalProgress) => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<LocalTranscribePlugin>('LocalTranscribe')

function unsupportedStatus(): LocalModelStatus {
  return {
    supported: false,
    installed: false,
    model_size: 0,
    model_dir: '',
    busy: false,
    engine: '',
    model: '',
  }
}

function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

// ---------- 纯工具函数（界面与单测共用） ----------

/** 字节数转可读大小：239233841 → 228.2 MB。 */
export function formatBytes(bytes: unknown): string {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 MB'
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${Math.round(n)} B`
}

/** 进度事件转中文提示。 */
export function localProgressText(progress: LocalProgress): string {
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress.percent || 0))))
  switch (progress.stage) {
    case 'download': {
      const label = progress.file === 'tokens.txt' ? '词表' : '模型'
      const size = progress.total
        ? `（${formatBytes(progress.received || 0)} / ${formatBytes(progress.total)}）`
        : ''
      return `正在下载离线语音包·${label} ${pct}%${size}`
    }
    case 'resolving':
      return '正在解析视频地址…'
    case 'downloading': {
      const total = progress.total ? ` / ${formatBytes(progress.total)}` : ''
      return `正在本机下载视频 ${pct}%（${formatBytes(progress.received || 0)}${total}）`
    }
    case 'extracting':
      return `正在抽取音频 ${pct}%`
    case 'transcribing':
      return progress.chunks
        ? `正在本机转写第 ${progress.chunk || 1}/${progress.chunks} 段（${pct}%）`
        : '正在加载本机语音模型…'
    case 'done':
      return '完成'
    default:
      return '处理中…'
  }
}

/** 转写完成提示。 */
export function localResultSummary(result: LocalResult): string {
  const chars = String(result.text || '').length
  const seconds = Math.max(0.1, Number(result.elapsed_ms || 0) / 1000)
  return `本机转写完成：${chars} 字，用时 ${seconds.toFixed(1)} 秒（视频未上传，不耗供应商流量）`
}

export interface AppendDescResult {
  text: string
  action: 'empty' | 'replace' | 'append' | 'skip'
}

/** 带入作品描述：空文案直接填入，已有文案时追加到末尾，绝不覆盖用户已写/已转写的内容。 */
export function appendWorkDesc(current: string, desc: string): AppendDescResult {
  const incoming = String(desc || '').trim()
  if (!incoming) return { text: current, action: 'empty' }
  const existing = String(current || '')
  const trimmed = existing.trim()
  if (!trimmed) return { text: incoming, action: 'replace' }
  if (trimmed.includes(incoming)) return { text: existing, action: 'skip' }
  return { text: `${existing.replace(/\s+$/, '')}\n${incoming}`, action: 'append' }
}

/** 失败原因转更友好的引导文案。 */
export function localErrorHint(message: string): string {
  const text = String(message || '')
  if (text.includes('未安装') || text.includes('离线语音包')) {
    return '请先下载离线语音包（约 240MB），再点「本机提取文案」。'
  }
  if (text.includes('没有可识别的音轨') || text.includes('没有识别到口播')) {
    return '这条作品可能没有人声口播，可直接用作品描述或手动粘贴文案。'
  }
  if (text.includes('无法访问') || text.includes('不见了') || text.includes('已删除')) {
    return '该作品可能已删除或仅自己可见，换一条作品试试，或手动粘贴口播文案。'
  }
  if (text.includes('解析视频地址失败') || text.includes('下载视频失败')) {
    return '抖音可能更新了页面或限制了访问，可在抖音内复制口播文案后粘贴到上方；也可以稍后重试。'
  }
  if (text.includes('已取消')) return '已取消本次本机转写。'
  return text || '本机转写失败，请稍后重试'
}

// ---------- 原生桥接 ----------

export async function getLocalModelStatus(): Promise<LocalModelStatus> {
  if (!isNative()) return unsupportedStatus()
  try {
    const status = await plugin.status()
    return { ...status, supported: true }
  } catch {
    return unsupportedStatus()
  }
}

export async function downloadLocalModel(
  options?: { baseUrl?: string },
  onProgress?: (progress: LocalProgress) => void,
): Promise<LocalModelStatus> {
  if (!isNative()) throw new Error('本机离线转写仅在安卓 App 可用，网页版请手动粘贴文案')
  let handle: PluginListenerHandle | null = null
  try {
    if (onProgress) {
      handle = await plugin.addListener('progress', (data) => {
        try {
          onProgress(data)
        } catch {
          // 忽略界面回调异常。
        }
      })
    }
    const status = await plugin.downloadModel(options)
    return { ...status, supported: true }
  } finally {
    if (handle) await handle.remove().catch(() => undefined)
  }
}

export async function deleteLocalModel(): Promise<{ ok: boolean }> {
  if (!isNative()) return { ok: false }
  return plugin.deleteModel()
}

export async function transcribeLocalWork(
  url: string,
  awemeId: string | undefined,
  onProgress?: (progress: LocalProgress) => void,
): Promise<LocalResult> {
  if (!isNative()) throw new Error('本机离线转写仅在安卓 App 可用，网页版请手动粘贴文案')
  let handle: PluginListenerHandle | null = null
  try {
    if (onProgress) {
      handle = await plugin.addListener('progress', (data) => {
        try {
          onProgress(data)
        } catch {
          // 忽略界面回调异常。
        }
      })
    }
    return await plugin.transcribe({ url, awemeId })
  } finally {
    if (handle) await handle.remove().catch(() => undefined)
  }
}

export async function cancelLocalTranscribe(): Promise<{ ok: boolean }> {
  if (!isNative()) return { ok: false }
  return plugin.cancel()
}

export interface LocalAsrApi {
  status(): Promise<LocalModelStatus>
  downloadModel(options?: { baseUrl?: string }, onProgress?: (progress: LocalProgress) => void): Promise<LocalModelStatus>
  deleteModel(): Promise<{ ok: boolean }>
  transcribe(url: string, awemeId?: string, onProgress?: (progress: LocalProgress) => void): Promise<LocalResult>
  downloadVideo(url: string, awemeId?: string, onProgress?: (progress: LocalProgress) => void): Promise<LocalVideoResult>
  resolveLink(url: string, awemeId?: string): Promise<LocalResolvedWork>
  cancel(): Promise<{ ok: boolean }>
}

async function downloadVideoLocalWork(
  url: string,
  awemeId?: string,
  onProgress?: (progress: LocalProgress) => void,
): Promise<LocalVideoResult> {
  if (!isNative()) throw new Error('仅安卓 App 支持下载原视频，网页版请手动上传参考视频')
  let handle: PluginListenerHandle | null = null
  try {
    if (onProgress) {
      handle = await plugin.addListener('progress', (data) => {
        try {
          onProgress(data)
        } catch {
          // 忽略界面回调异常。
        }
      })
    }
    return await plugin.downloadVideo({ url, awemeId })
  } finally {
    if (handle) await handle.remove().catch(() => undefined)
  }
}

async function resolveLinkLocalWork(url: string, awemeId?: string): Promise<LocalResolvedWork> {
  if (!isNative()) throw new Error('本机解析仅在安卓 App 可用')
  return plugin.resolveLink({ url, awemeId })
}

export const localAsrApi: LocalAsrApi = {
  status: getLocalModelStatus,
  downloadModel: downloadLocalModel,
  deleteModel: deleteLocalModel,
  transcribe: transcribeLocalWork,
  downloadVideo: downloadVideoLocalWork,
  resolveLink: resolveLinkLocalWork,
  cancel: cancelLocalTranscribe,
}
