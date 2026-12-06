import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { clientLog } from './logger'

const DEFAULT_SOURCE = 'https://github.com/tykj1234/video-auto2-lite/releases/latest/download/'

export function normalizeSource(value: string): string {
  let source = String(value || '').trim()
  if (!source) return ''
  source = source.replace(/\/+$/, '') + '/'
  if (!/^https?:\/\//i.test(source)) return ''
  return source
}

function sourcesFile(): string {
  return join(app.getPath('userData'), 'update-sources.json')
}

export function getCustomUpdateSources(): string[] {
  try {
    const file = sourcesFile()
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf-8')) as { urls?: unknown }
      if (Array.isArray(data.urls)) {
        return data.urls
          .filter((item): item is string => typeof item === 'string')
          .map(normalizeSource)
          .filter(Boolean)
      }
    }
  } catch (error) {
    clientLog.warn('updater', 'failed to read update-sources.json', error)
  }
  return []
}

export function saveCustomUpdateSources(urls: string[]): string[] {
  const cleaned = [...new Set(urls.map(normalizeSource).filter(Boolean))]
  writeFileSync(sourcesFile(), JSON.stringify({ urls: cleaned }, null, 2), 'utf-8')
  return cleaned
}

function configuredSources(): string[] {
  const values: string[] = []
  const env = process.env.VIDEO2_UPDATE_URLS || ''
  for (const item of env.split(/[;,]/)) values.push(item)
  values.push(...getCustomUpdateSources())
  values.push(DEFAULT_SOURCE)
  return [...new Set(values.map(normalizeSource).filter(Boolean))]
}

async function probe(source: string): Promise<{ url: string; latencyMs: number } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  const started = Date.now()
  try {
    const response = await fetch(`${source}latest.yml?ts=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) return null
    await response.arrayBuffer()
    return { url: source, latencyMs: Date.now() - started }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveUpdateSource(): Promise<{ url: string; latencyMs: number; candidates: string[] }> {
  const candidates = configuredSources()
  const results = await Promise.all(candidates.map(probe))
  const available = results
    .filter((item): item is { url: string; latencyMs: number } => item !== null)
    .sort((a, b) => a.latencyMs - b.latencyMs)
  const best = available[0] || {
    url: normalizeSource(DEFAULT_SOURCE),
    latencyMs: -1,
  }
  clientLog.info(
    'updater',
    `source selected=${best.url} latency=${best.latencyMs}ms candidates=${candidates.length} reachable=${available.length}`,
  )
  return { ...best, candidates }
}
