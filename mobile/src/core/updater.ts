// 安卓端自动更新：沿用桌面端「更新仓库 + 清单文件」方式。
// 探测 latest-android.yml（Gitee 国内镜像 / GitHub 主源），下载 APK 并校验 SHA-512，
// 再调起原生安装器覆盖安装（数据不丢失）。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { UpdateStatus } from '../../../client/src/shared/types'
import { httpRequest } from './http'
import { keepAliveApi } from './keepAlive'
import { APP_VERSION } from './version'

interface ApkInstallerPlugin {
  canInstall(): Promise<{ allowed: boolean }>
  openSettings(): Promise<void>
  install(options: { fileName: string }): Promise<{ started: boolean }>
  download(options: { url: string; fileName?: string }): Promise<{ fileName: string; size: number; sha512: string }>
  remove(options: { fileName?: string }): Promise<{ ok: boolean }>
  addListener(
    eventName: 'progress',
    listener: (data: { received: number; total: number; percent: number }) => void,
  ): Promise<PluginListenerHandle>
}

const ApkInstaller = registerPlugin<ApkInstallerPlugin>('ApkInstaller')

const DEFAULT_SOURCES = [
  'https://gitee.com/xuanju-residence/video2/raw/master/',
  'https://github.com/tykj1234/video-auto2-lite/releases/latest/download/',
]
const SOURCE_OVERRIDE_KEY = 'video2:updater:sources'
const MANIFEST_NAME = 'latest-android.yml'
const CACHE_FILE = 'wolong-update.apk'

interface AndroidManifest {
  version: string
  url: string
  sha512: string
  size: number
  releaseDate: string
  releaseNotes: string
  source: string
}

type StatusListener = (status: UpdateStatus) => void

const listeners = new Set<StatusListener>()
let status: UpdateStatus = {
  enabled: true,
  checking: false,
  available: false,
  downloading: false,
  downloaded: false,
  installing: false,
  installStage: null,
  error: null,
  progress: null,
  version: null,
  releaseDate: null,
  releaseNotes: null,
}
let manifest: AndroidManifest | null = null
let downloadedVersion = ''

function emit(patch: Partial<UpdateStatus>): UpdateStatus {
  status = { ...status, ...patch }
  const snapshot = { ...status }
  listeners.forEach((listener) => listener(snapshot))
  return snapshot
}

export function getUpdateStatus(): UpdateStatus {
  return { ...status }
}

export function onUpdateStatus(listener: StatusListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function normalizeSource(value: string): string {
  const text = String(value || '').trim()
  if (!text || !/^https?:\/\//i.test(text)) return ''
  return `${text.replace(/\/+$/, '')}/`
}

function updateSources(): string[] {
  const list: string[] = []
  try {
    const override = window.localStorage.getItem(SOURCE_OVERRIDE_KEY) || ''
    for (const item of override.split(/[;,]/)) {
      const normalized = normalizeSource(item)
      if (normalized) list.push(normalized)
    }
  } catch {
    // 忽略本地存储异常。
  }
  for (const item of DEFAULT_SOURCES) list.push(normalizeSource(item))
  return Array.from(new Set(list.filter(Boolean)))
}

function compareVersions(left: string, right: string): number {
  const a = String(left || '').split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  const b = String(right || '').split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

function parseReleaseNotes(text: string): string {
  const match = text.match(/^releaseNotes:\s*(.*)$/m)
  if (!match) return ''
  const first = match[1].trim()
  if (first && !['|', '>', '|-', '>-'].includes(first)) {
    return first.replace(/^['"]|['"]$/g, '').trim()
  }
  const start = (match.index ?? 0) + match[0].length
  const lines: string[] = []
  for (const line of text.slice(start).split('\n')) {
    if (!line.trim()) {
      if (lines.length) lines.push('')
      continue
    }
    if (!/^[ \t]/.test(line)) break
    lines.push(line.replace(/^[ \t]{1,4}/, ''))
  }
  return lines.join('\n').trim()
}

function parseManifest(text: string, source: string): AndroidManifest | null {
  const versionMatch = text.match(/^version:\s*['"]?([^'"\r\n]+)/m)
  if (!versionMatch) return null
  const version = versionMatch[1].trim()
  const pathMatch = text.match(/^path:\s*['"]?([^'"\r\n]+)/m)
  const fileUrlMatch = text.match(/^\s*-\s*url:\s*['"]?([^'"\r\n]+)/m)
  const rawUrl = (fileUrlMatch?.[1] || pathMatch?.[1] || '').trim()
  if (!rawUrl) return null
  let url = rawUrl
  if (!/^https?:\/\//i.test(url)) {
    try {
      url = new URL(url, source).toString()
    } catch {
      return null
    }
  }
  const shaMatch = text.match(/^\s+sha512:\s*['"]?([^'"\r\n]+)/m) || text.match(/^sha512:\s*['"]?([^'"\r\n]+)/m)
  const sizeMatch = text.match(/^\s*size:\s*(\d+)/m)
  const dateMatch = text.match(/^releaseDate:\s*['"]?([^'"\r\n]+)/m)
  return {
    version,
    url,
    sha512: (shaMatch?.[1] || '').trim(),
    size: Number(sizeMatch?.[1] || 0) || 0,
    releaseDate: (dateMatch?.[1] || '').trim(),
    releaseNotes: parseReleaseNotes(text),
    source,
  }
}

async function fetchManifest(source: string, timeoutMs = 8000): Promise<AndroidManifest | null> {
  try {
    const response = await httpRequest({
      url: `${source}${MANIFEST_NAME}?ts=${Date.now()}`,
      method: 'GET',
      headers: { 'Cache-Control': 'no-cache' },
      timeoutMs,
    })
    if (response.status !== 200) return null
    return parseManifest(response.text, source)
  } catch {
    return null
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    let text = ''
    for (let j = 0; j < slice.length; j += 1) text += String.fromCharCode(slice[j])
    parts.push(text)
  }
  return btoa(parts.join(''))
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function verifySha512(bytes: Uint8Array<ArrayBuffer>, expected: string): Promise<boolean> {
  const target = String(expected || '').trim().replace(/^sha512-/, '')
  if (!target) return true
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes))
  if (/^[0-9a-f]+$/i.test(target)) return bytesToHex(digest) === target.toLowerCase()
  return bytesToBase64(digest) === target
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 原生下载返回的 SHA-512（base64）与清单值比对，兼容 base64 / hex 两种写法。 */
function sha512Matches(actualBase64: string, expected: string): boolean {
  const target = String(expected || '').trim().replace(/^sha512-/, '')
  if (!target) return true
  const actual = String(actualBase64 || '').trim()
  if (!actual) return false
  if (/^[0-9a-f]+$/i.test(target)) return bytesToHex(base64ToBytes(actual)) === target.toLowerCase()
  return actual === target
}

/** 安卓原生流式下载：边下边写缓存文件并持续回报进度，支持断点续传与重定向。 */
async function downloadNative(target: AndroidManifest): Promise<void> {
  let handle: PluginListenerHandle | null = null
  let received = 0
  const startedAt = Date.now()
  await keepAliveApi.start('update-download', '正在下载更新安装包…')
  try {
    handle = await ApkInstaller.addListener('progress', (data) => {
      const got = Number(data.received || 0)
      const total = Number(data.total || 0) || target.size
      received = got
      const seconds = Math.max(0.05, (Date.now() - startedAt) / 1000)
      const percent = total > 0 ? Math.max(0, Math.min(100, (got * 100) / total)) : Number(data.percent || 0)
      emit({
        progress: {
          percent,
          bytesPerSecond: Math.round(got / seconds),
          transferred: got,
          total,
        },
      })
    })
    const result = await ApkInstaller.download({ url: target.url, fileName: CACHE_FILE })
    const size = Number(result.size || 0) || received
    if (target.size && size !== target.size) {
      await ApkInstaller.remove({ fileName: CACHE_FILE }).catch(() => undefined)
      throw new Error(`安装包大小不一致（${size}/${target.size}），请稍后重试`)
    }
    if (!sha512Matches(result.sha512, target.sha512)) {
      await ApkInstaller.remove({ fileName: CACHE_FILE }).catch(() => undefined)
      throw new Error('安装包校验失败，请稍后重试')
    }
  } finally {
    if (handle) await handle.remove().catch(() => undefined)
    await keepAliveApi.stop('update-download')
  }
}

/** 浏览器 / 非安卓环境：整包请求后写文件（仅调试用，无实时进度）。 */
async function downloadWeb(target: AndroidManifest): Promise<void> {
  const response = await httpRequest({
    url: target.url,
    method: 'GET',
    timeoutMs: 180000,
    responseKind: 'bytes',
  })
  if (response.status >= 400 || !response.bytes) {
    throw new Error(`下载安装包失败（HTTP ${response.status}）`)
  }
  const bytes = new Uint8Array(response.bytes)
  if (target.size && bytes.length !== target.size) {
    throw new Error(`安装包大小不一致（${bytes.length}/${target.size}），请稍后重试`)
  }
  if (!(await verifySha512(bytes, target.sha512))) {
    throw new Error('安装包校验失败，请稍后重试')
  }
  if (Capacitor.isNativePlatform()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    await Filesystem.writeFile({
      path: CACHE_FILE,
      data: bytesToBase64(bytes),
      directory: Directory.Cache,
    })
  }
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  if (!manifest || !status.available) return getUpdateStatus()
  if (status.downloading || status.downloaded) return getUpdateStatus()
  const target = manifest
  emit({
    downloading: true,
    error: null,
    progress: { percent: 0, bytesPerSecond: 0, transferred: 0, total: target.size },
  })
  const startedAt = Date.now()
  try {
    if (Capacitor.isNativePlatform()) {
      await downloadNative(target)
    } else {
      await downloadWeb(target)
    }
    downloadedVersion = target.version
    const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000)
    const doneTotal = target.size || status.progress?.transferred || 0
    return emit({
      downloading: false,
      downloaded: true,
      progress: {
        percent: 100,
        bytesPerSecond: Math.round(doneTotal / elapsed),
        transferred: doneTotal,
        total: doneTotal,
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return emit({
      downloading: false,
      downloaded: false,
      progress: null,
      error: message.includes('下载安装包失败') || message.includes('安装包') ? message : `下载更新失败：${message}`,
    })
  }
}

export async function checkForUpdate(options: { silent?: boolean; autoDownload?: boolean } = {}): Promise<UpdateStatus> {
  if (status.checking || status.downloading) return getUpdateStatus()
  emit({ checking: true, error: null, progress: null })
  const sources = updateSources()
  const results = await Promise.all(sources.map((source) => fetchManifest(source)))
  const valid = results.filter((item): item is AndroidManifest => item !== null)
  if (!valid.length) {
    return emit({
      checking: false,
      available: false,
      error: options.silent ? null : '连接更新服务器失败，请检查网络或使用发布页下载。',
    })
  }
  const latest = valid.reduce((best, item) => (compareVersions(item.version, best.version) > 0 ? item : best))
  manifest = latest
  const newer = compareVersions(latest.version, APP_VERSION) > 0
  const alreadyDownloaded = downloadedVersion === latest.version && status.downloaded
  emit({
    checking: false,
    available: newer,
    version: latest.version,
    releaseDate: latest.releaseDate || null,
    releaseNotes: latest.releaseNotes || null,
    downloaded: alreadyDownloaded,
    error: null,
  })
  if (newer && !alreadyDownloaded && options.autoDownload !== false) {
    return downloadUpdate()
  }
  return getUpdateStatus()
}

export async function installUpdate(): Promise<UpdateStatus> {
  if (!status.downloaded || !manifest) {
    return emit({ error: '请先下载更新' })
  }
  if (!Capacitor.isNativePlatform()) {
    return emit({ error: '自动安装仅支持安卓客户端，请使用发布页下载 APK' })
  }
  emit({ installing: true, installStage: 'preparing', error: null })
  try {
    const permission = await ApkInstaller.canInstall()
    if (!permission.allowed) {
      await ApkInstaller.openSettings()
      return emit({
        installing: false,
        installStage: null,
        error: '请在系统设置中允许“安装未知应用”，返回后再次点击“安装更新”。',
      })
    }
    await ApkInstaller.install({ fileName: CACHE_FILE })
    return emit({ installing: false, installStage: null, error: null })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return emit({
      installing: false,
      installStage: null,
      error: `调起系统安装器失败：${message}`,
    })
  }
}
