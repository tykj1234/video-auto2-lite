// 从 server/app/generators/ref_video.py、ref_audio.py 迁移：参考视频/音频能力与校验。
import { modelsForBase } from './catalog'
import { getActiveProvider } from './providers'
import type { StoredMedia } from './uploads'

export class RefVideoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefVideoError'
  }
}

export class RefAudioError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefAudioError'
  }
}

function activeCapabilities(modelId: string): Record<string, unknown> {
  const provider = getActiveProvider()
  const base = String(provider?.base_url || '')
  const entry = modelsForBase(base)[String(modelId || '').trim()]
  const caps = entry?.capabilities
  return caps && typeof caps === 'object' && !Array.isArray(caps)
    ? (caps as Record<string, unknown>)
    : {}
}

export function relayRefVideoCap(modelId: string): number {
  const value = Number(activeCapabilities(modelId).ref_video_cap ?? 0)
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

export function relaySupportsRefVideo(modelId: string): boolean {
  return relayRefVideoCap(modelId) > 0
}

export function relayRefAudioCap(modelId: string): number {
  const caps = activeCapabilities(modelId)
  const cap = Number(caps.ref_audio_cap ?? 0)
  if (Number.isFinite(cap) && cap > 0) return Math.trunc(cap)
  const flag = caps.audio
  const on = flag === true || ['1', 'true', 'yes'].includes(String(flag ?? '').trim().toLowerCase())
  return on ? 1 : 0
}

export function refVideoLimits(modelId: string): { maxTotalSec: number; perVideoMaxSec: number } {
  const low = String(modelId || '').trim().toLowerCase()
  if (low.includes('seedance-2-5') || low.includes('seedance-2.5') || low.includes('seedance-2_5')) {
    return { maxTotalSec: 30, perVideoMaxSec: 30 }
  }
  return { maxTotalSec: 15, perVideoMaxSec: 15 }
}

export function audioLimits(modelId: string): { maxTotalSec: number; maxPerFileSec: number } {
  const low = String(modelId || '').trim().toLowerCase()
  if (low.includes('seedance-2-5') || low.includes('seedance-2.5') || low.includes('seedance-2_5')) {
    return { maxTotalSec: 30, maxPerFileSec: 30 }
  }
  return { maxTotalSec: 15, maxPerFileSec: 15 }
}

export function audioCanStandalone(modelId: string): boolean {
  const low = String(modelId || '').trim().toLowerCase()
  return low.includes('seedance-2-5') || low.includes('seedance-2.5') || low.includes('seedance-2_5')
}

export interface RefVideoPolicy {
  maxVideos: number
  maxTotalSec: number
  perVideoMaxSec: number
  strict: boolean
}

export function policyForRefVideo(modelId: string): RefVideoPolicy | null {
  const cap = relayRefVideoCap(modelId)
  if (cap <= 0) return null
  const limits = refVideoLimits(modelId)
  return {
    maxVideos: cap,
    maxTotalSec: limits.maxTotalSec,
    perVideoMaxSec: limits.perVideoMaxSec,
    strict: true,
  }
}

export interface ContentItem {
  type: string
  text?: string
  image_url?: { url: string }
  video_url?: { url: string }
  audio_url?: { url: string }
  role?: string
  id?: string
}

export interface MediaItemResult {
  items: ContentItem[]
  meta: { urls: string[]; total_sec: number; count: number }
}

export async function buildVideoItems(
  mediaList: StoredMedia[],
  policy: RefVideoPolicy,
  uploader: (media: StoredMedia) => Promise<string>,
): Promise<MediaItemResult> {
  const list = mediaList.slice(0, policy.maxVideos)
  const urls: string[] = []
  let total = 0
  let probed = 0
  for (const media of list) {
    if (!media) continue
    const duration = Number(media.durationSec || 0)
    if (policy.perVideoMaxSec && duration && duration > policy.perVideoMaxSec) {
      throw new RefVideoError(
        `参考视频 ${media.filename} 时长 ${duration.toFixed(1)}s 超上限 ${policy.perVideoMaxSec}s，请截取更短的片段`,
      )
    }
    let url = ''
    try {
      url = String(await uploader(media) || '').trim()
    } catch (error) {
      if (policy.strict) {
        throw new RefVideoError(`参考视频转公网直链失败：${error instanceof Error ? error.message : String(error)}`)
      }
      continue
    }
    if (!url) {
      if (policy.strict) throw new RefVideoError(`参考视频转公网直链失败（空 URL）：${media.filename}`)
      continue
    }
    urls.push(url)
    if (duration) {
      total += duration
      probed += 1
    }
  }
  if (urls.length && policy.strict && probed && total > policy.maxTotalSec) {
    throw new RefVideoError(
      `参考视频总时长 ${total.toFixed(1)}s 超上限 ${policy.maxTotalSec}s，请减少参考视频数量或换更短的片段`,
    )
  }
  const items: ContentItem[] = urls.map((url, index) => ({
    type: 'video_url',
    video_url: { url },
    role: 'reference_video',
    id: `视频${index + 1}`,
  }))
  return {
    items,
    meta: { urls, total_sec: probed ? total : 0, count: items.length },
  }
}

export interface RefAudioOptions {
  requireImage: boolean
  hasImage: boolean
  maxFiles: number
  maxTotalSec: number
  maxPerFileSec: number
}

export async function buildAudioItems(
  mediaList: StoredMedia[],
  uploader: (media: StoredMedia) => Promise<string>,
  options: RefAudioOptions,
): Promise<MediaItemResult> {
  if (!mediaList.length) return { items: [], meta: { urls: [], total_sec: 0, count: 0 } }
  if (options.requireImage && !options.hasImage) {
    throw new RefAudioError('参考音频必须搭配至少一张参考图或参考视频使用')
  }
  if (mediaList.length > options.maxFiles) {
    throw new RefAudioError(`参考音频最多 ${options.maxFiles} 段`)
  }
  const items: ContentItem[] = []
  const urls: string[] = []
  let total = 0
  for (const media of mediaList) {
    if (!media) throw new RefAudioError('参考音频不存在')
    const duration = Number(media.durationSec || 0)
    if (duration && duration > options.maxPerFileSec) {
      throw new RefAudioError(
        `参考音频 ${media.filename} 时长 ${duration.toFixed(1)}s，超过上限 ${options.maxPerFileSec}s`,
      )
    }
    if (duration) {
      total += duration
      if (total > options.maxTotalSec) {
        throw new RefAudioError(`参考音频总时长 ${total.toFixed(1)}s 超过 ${options.maxTotalSec}s`)
      }
    }
    const url = String(await uploader(media) || '').trim()
    if (!url) throw new RefAudioError(`参考音频上传未返回公网 URL：${media.filename}`)
    urls.push(url)
    items.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })
  }
  return { items, meta: { urls, total_sec: total, count: items.length } }
}
