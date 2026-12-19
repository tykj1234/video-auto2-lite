// 从 server/app/model_catalog.py 迁移：动态价格/能力缓存（30 分钟 TTL，过期后先用旧值）。
import type { ModelPricing } from '../../../client/src/shared/types'
import type { MobileRelayModel } from './relayClient'
import type { CatalogModelEntry } from './models'
import { normalizeBaseUrl } from './relayClient'
import { DEFAULT_PROMPT_MAX_CHARS, REF_IMAGE_CAP, specFor } from './models'

const CACHE_KEY = 'video2:catalog:v1'
export const CATALOG_TTL_MS = 30 * 60 * 1000

interface CatalogCacheEntry {
  base_url: string
  fetched_at: number
  catalog: Record<string, unknown>
  models: Record<string, CatalogModelEntry>
}

type CatalogCache = Record<string, CatalogCacheEntry>

function loadCache(): CatalogCache {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as CatalogCache)
      : {}
  } catch {
    return {}
  }
}

function saveCache(cache: CatalogCache): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 缓存写不进去不影响主流程（下次重新拉取即可）。
  }
}

export function saveCatalogResult(
  baseUrl: string,
  result: { models: MobileRelayModel[]; catalog?: Record<string, unknown> },
): void {
  const key = normalizeBaseUrl(baseUrl)
  if (!key) return
  const models: Record<string, CatalogModelEntry> = {}
  for (const item of result.models || []) {
    const modelId = String(item.id || '').trim()
    if (!modelId) continue
    models[modelId] = {
      id: modelId,
      is_video: Boolean(item.is_video),
      display_name: item.display_name || '',
      status: '',
      pricing: item.pricing ?? null,
      capabilities: item.capabilities ?? null,
      stats: item.stats ?? null,
      official_model: item.official_model || '',
      official_tier: item.official_tier || '',
      official: Boolean(item.official),
      recommended: Boolean(item.recommended),
      recommend_rank: item.recommend_rank ?? null,
      category: item.category || '',
      price_source: item.price_source || '',
      video_api_style: item.video_api_style || '',
      submit_path: item.submit_path || '',
      tags: Array.isArray(item.tags) ? [...item.tags] : [],
    }
  }
  const cache = loadCache()
  cache[key] = {
    base_url: key,
    fetched_at: Date.now(),
    catalog: result.catalog || {},
    models,
  }
  saveCache(cache)
}

export function modelsForBase(baseUrl: string): Record<string, CatalogModelEntry> {
  const entry = loadCache()[normalizeBaseUrl(baseUrl)]
  return entry?.models || {}
}

export function catalogForBase(baseUrl: string): Record<string, unknown> {
  const entry = loadCache()[normalizeBaseUrl(baseUrl)]
  return entry?.catalog || {}
}

export function isFresh(baseUrl: string): boolean {
  const entry = loadCache()[normalizeBaseUrl(baseUrl)]
  if (!entry) return false
  return Date.now() - Number(entry.fetched_at || 0) < CATALOG_TTL_MS
}

export function pricingForModel(modelId: string, baseUrl = ''): ModelPricing | null {
  const models = modelsForBase(baseUrl)
  const entry = models[String(modelId || '').trim()]
  return entry?.pricing ?? null
}

export function refImageCapForModel(
  modelId: string,
  baseUrl: string,
  fallback = 0,
): number {
  const entry = modelsForBase(baseUrl)[String(modelId || '').trim()]
  const caps = entry?.capabilities
  const value = caps && typeof caps === 'object' ? Number((caps as Record<string, unknown>).ref_image_cap ?? 0) : 0
  if (Number.isFinite(value) && value > 0) return Math.trunc(value)
  return fallback > 0 ? fallback : REF_IMAGE_CAP
}

export function promptMaxCharsForModel(modelId: string, baseUrl: string): number {
  const entry = modelsForBase(baseUrl)[String(modelId || '').trim()]
  const caps = entry?.capabilities
  const value = caps && typeof caps === 'object' ? Number((caps as Record<string, unknown>).prompt_max_chars ?? 0) : 0
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_PROMPT_MAX_CHARS
}

export function resolutionDurationOptions(
  modelId: string,
  resolution: string,
  baseUrl: string,
  fallback: number[] = [],
): number[] {
  const spec = specFor(modelId)
  const selected = String(resolution || '').trim().toLowerCase()
  const entry = modelsForBase(baseUrl)[String(modelId || '').trim()]
  const caps = entry?.capabilities
  const dynamicMap = caps && typeof caps === 'object'
    ? durationMapFromCaps(caps as Record<string, unknown>)
    : {}
  const localMap = spec.duration_by_resolution || {}
  if (selected && dynamicMap[selected]?.length) return dynamicMap[selected]
  if (selected && localMap[selected]?.length) return localMap[selected]
  if (caps && typeof caps === 'object') {
    const capsRecord = caps as Record<string, unknown>
    const min = Number(capsRecord.duration_min ?? 0)
    const max = Number(capsRecord.duration_max ?? 0)
    if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min) {
      const out: number[] = []
      for (let i = Math.trunc(min); i <= Math.trunc(max); i += 1) out.push(i)
      return out
    }
    const list = Array.isArray(capsRecord.durations)
      ? capsRecord.durations.map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0)
      : []
    if (list.length) return list.sort((a, b) => a - b)
  }
  return fallback.length ? fallback : (spec.durations || [])
}

function durationMapFromCaps(caps: Record<string, unknown>): Record<string, number[]> {
  const raw = caps.duration_by_resolution ?? caps.resolution_durations ?? caps.duration_ranges
  const result: Record<string, number[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  for (const [resolution, rule] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(resolution || '').trim().toLowerCase()
    if (!key) continue
    let values: number[] = []
    if (Array.isArray(rule)) {
      values = rule.map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0).map((v) => Math.trunc(v))
    } else if (rule && typeof rule === 'object') {
      const rec = rule as Record<string, unknown>
      const min = Math.trunc(Number(rec.min ?? rec.duration_min ?? 0))
      const max = Math.trunc(Number(rec.max ?? rec.duration_max ?? 0))
      if (min > 0 && max >= min) {
        for (let i = min; i <= max; i += 1) values.push(i)
      }
    }
    if (values.length) result[key] = Array.from(new Set(values)).sort((a, b) => a - b)
  }
  return result
}
