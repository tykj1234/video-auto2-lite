import { clientLog } from './logger'
import type { UpdateDownloadLink } from '../shared/types'

const DEFAULT_SOURCE = 'https://github.com/tykj1234/video-auto2-lite/releases/latest/download/'
const GITHUB_RELEASES = 'https://github.com/tykj1234/video-auto2-lite/releases/latest'

// 由发布者维护，用户界面不提供地址配置。
const BUILT_IN_MIRRORS: string[] = [
  'https://gitee.com/xuanju-residence/video2/raw/master/',
]
const MANUAL_DOWNLOAD_URL = ''

export function normalizeSource(value: string): string {
  let source = String(value || '').trim()
  if (!source) return ''
  source = source.replace(/\/+$/, '') + '/'
  if (!/^https?:\/\//i.test(source)) return ''
  return source
}

export function normalizeWebUrl(value: string): string {
  const text = String(value || '').trim()
  if (!text) return ''
  try {
    const parsed = new URL(text)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : ''
  } catch {
    return ''
  }
}

export function getManualDownloadUrl(): string {
  return normalizeWebUrl(process.env.VIDEO2_MANUAL_DOWNLOAD_URL || MANUAL_DOWNLOAD_URL)
}

function configuredSources(): string[] {
  const values: string[] = []
  const env = process.env.VIDEO2_UPDATE_URLS || ''
  for (const item of env.split(/[;,]/)) values.push(item)
  values.push(...BUILT_IN_MIRRORS)
  values.push(DEFAULT_SOURCE)
  return [...new Set(values.map(normalizeSource).filter(Boolean))]
}

function parseVersion(latestYml: string): string {
  const match = latestYml.match(/^version:\s*['"]?([^'"\r\n]+)/m)
  return match ? match[1].trim() : ''
}

function parseInstallerFile(latestYml: string): string {
  const pathMatch = latestYml.match(/^path:\s*['"]?([^'"\r\n]+)/m)
  const fileMatch = latestYml.match(/^\s*-\s*url:\s*['"]?([^'"\r\n]+)/m)
  const values = [fileMatch?.[1], pathMatch?.[1]].map((item) => (item || '').trim()).filter(Boolean)
  return values.find((item) => /^https?:\/\//i.test(item)) || values[0] || ''
}

function compareVersions(left: string, right: string): number {
  const a = left.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  const b = right.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

interface ProbedSource {
  url: string
  latencyMs: number
  version: string
  fileName: string
}

async function probe(source: string, timeoutMs = 6000): Promise<ProbedSource | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  try {
    const response = await fetch(`${source}latest.yml?ts=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) return null
    const latestYml = await response.text()
    const version = parseVersion(latestYml)
    if (!version) return null
    return {
      url: source,
      latencyMs: Date.now() - started,
      version,
      fileName: parseInstallerFile(latestYml),
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveUpdateSource(): Promise<{
  url: string
  sources: string[]
  latencyMs: number
  candidates: string[]
}> {
  const candidates = configuredSources()
  const results = await Promise.all(candidates.map((source) => probe(source)))
  const available = results.filter((item): item is ProbedSource => item !== null)
  const newest = available.reduce<string>((version, item) => {
    return !version || compareVersions(item.version, version) > 0 ? item.version : version
  }, '')
  const ordered = available
    .filter((item) => item.version === newest)
    .sort((left, right) => candidates.indexOf(left.url) - candidates.indexOf(right.url))
  const fallbackUrl = normalizeSource(DEFAULT_SOURCE)
  const sources = ordered.length > 0 ? ordered.map((item) => item.url) : [fallbackUrl]
  const best = ordered[0] || {
    url: fallbackUrl,
    latencyMs: -1,
    version: '',
  }
  clientLog.info(
    'updater',
    `source selected=${best.url} version=${best.version || 'unknown'} latency=${best.latencyMs}ms candidates=${candidates.length} reachable=${available.length} fallbacks=${sources.length - 1}`,
  )
  return { url: best.url, sources, latencyMs: best.latencyMs, candidates }
}

export async function getUpdateDownloadLinks(): Promise<UpdateDownloadLink[]> {
  const candidates = configuredSources()
  const builtIn = normalizeSource(DEFAULT_SOURCE)
  const results = await Promise.all(
    candidates.map(async (source) => ({ source, probed: await probe(source, 15000) })),
  )
  return results
    .map(({ source, probed }) => {
      let downloadUrl = ''
      if (probed) {
        const fileName = probed.fileName || `VideoAuto2-${probed.version}-x64-setup.exe`
        try {
          downloadUrl = new URL(fileName, source).toString()
        } catch {
          downloadUrl = ''
        }
      }
      const isBuiltIn = source === builtIn
      return {
        source,
        builtIn: isBuiltIn,
        version: probed?.version || '',
        downloadUrl,
        openUrl: isBuiltIn ? GITHUB_RELEASES : source,
        reachable: probed !== null && Boolean(downloadUrl),
      }
    })
}
