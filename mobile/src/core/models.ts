// 从 server/app/generators/newapi_models.py 迁移：模型表、能力解析、前端下拉项。
// 模型表与后端保持同一份口径，后续调整模型只改这里。
import type { ModelInfo, ModelPricing } from '../../../client/src/shared/types'
import { mergeResolutions, sortResolutions } from '../../../client/src/shared/modelResolution'

export interface ModelSpec {
  label?: string
  durations?: number[]
  resolutions?: string[]
  family?: string
  ref_image_cap?: number
  param_style?: string
  submit_path?: string
  duration_by_resolution?: Record<string, number[]>
  aspect_ratios?: string[]
}

export interface CatalogModelEntry {
  id?: string
  is_video?: boolean
  display_name?: string
  status?: string
  pricing?: ModelPricing | null
  capabilities?: Record<string, unknown> | null
  stats?: ModelInfo['stats']
  official_model?: string
  official_tier?: string
  official?: boolean
  recommended?: boolean
  recommend_rank?: number | null
  category?: string
  price_source?: string
  video_api_style?: string
  submit_path?: string
  tags?: string[]
}

// 单图模式上限 1 张；多图模式按模型上限，Seedance 家族官方上限 9 张。
export const REF_IMAGE_CAP = 1
export const MULTI_REF_IMAGE_CAP = 9
export const DEFAULT_PROMPT_MAX_CHARS = 30000
export const DEFAULT_PARAM_STYLE = 'ark_content'
export const DEFAULT_MODEL = 'MiniMax-H3_10'

function range(start: number, end: number): number[] {
  const out: number[] = []
  for (let i = start; i < end; i += 1) out.push(i)
  return out
}

export const MODEL_SPECS: Record<string, ModelSpec> = {
  'MiniMax-H3_10': {
    label: 'MiniMax H3（10 渠道）',
    durations: range(4, 16),
    resolutions: ['768p', '480p'],
    family: 'minimax',
    ref_image_cap: 9,
  },
  'doubao-seedance-2-0-aicc': {
    label: 'Seedance 2.0（AICC）',
    durations: range(4, 16),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: MULTI_REF_IMAGE_CAP,
  },
  'doubao-seedance-2-0-fast': {
    label: 'Seedance 2.0 Fast',
    durations: range(4, 16),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: MULTI_REF_IMAGE_CAP,
  },
  'doubao-seedance-2-0-mini': {
    label: 'Seedance 2.0 Mini',
    durations: range(4, 16),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: MULTI_REF_IMAGE_CAP,
  },
  'doubao-seedance-2-5': {
    label: 'Seedance 2.5',
    // 上游确认：Seedance 2.5 为 4–30 秒连续整数。
    durations: range(4, 31),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: MULTI_REF_IMAGE_CAP,
  },
  'doubao-seedance-2-0-mini-jy': {
    label: 'Seedance 2.0 Mini（内联渠道）',
    durations: range(4, 16),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: 9,
  },
  'doubao-seedance-2-5-jy': {
    label: 'Seedance 2.5（内联渠道）',
    durations: range(4, 31),
    resolutions: ['720p', '1080p'],
    family: 'seedance',
    ref_image_cap: 9,
  },
  'kling-4.0': {
    label: '可灵 4.0',
    durations: [5, 10, 15, 20, 25, 30],
    resolutions: ['720p', '1080p'],
    family: 'kling',
    ref_image_cap: 10,
  },
  'wan3.0-video': {
    label: '万相 3.0',
    durations: [5, 10],
    resolutions: ['480p', '720p', '1080p'],
    family: 'wan',
    ref_image_cap: 10,
  },
  'wan3.0-video-prime': {
    label: '万相 3.0 Prime',
    durations: [5, 10],
    resolutions: ['480p', '720p', '1080p'],
    family: 'wan',
    ref_image_cap: 10,
  },
  'yx-wan-3.0': {
    // YuxiBox 模型卡：480p 4–20 秒，720p 仅 4–10 秒。
    label: 'yx-wan-3.0',
    durations: range(4, 21),
    resolutions: ['480p', '720p'],
    duration_by_resolution: {
      '480p': range(4, 21),
      '720p': range(4, 11),
    },
    aspect_ratios: ['9:16', '16:9', '4:3', '3:4', '1:1'],
    family: 'yuxi',
    ref_image_cap: 10,
    param_style: 'yuxi_flat',
    submit_path: '/v1/video/generations',
  },
}

// 图片/素材模型的标记：这些不能进视频链路。
const IMAGE_OR_ASSET_MARKERS = ['seedream', 'seededit', 'image-', 'image_', 'asset']

export function isVideoModel(modelId: string): boolean {
  const low = String(modelId || '').trim().toLowerCase()
  if (!low) return false
  return !IMAGE_OR_ASSET_MARKERS.some((marker) => low.includes(marker))
}

export function modelFamily(modelId: string): string {
  const low = String(modelId || '').trim().toLowerCase()
  if (!low) return 'other'
  if (low.includes('seedance')) return 'seedance'
  if (low.startsWith('minimax') || low.includes('minimax-h3') || low === 'h3' || low.startsWith('h3-')) {
    return 'minimax'
  }
  if (low.startsWith('kling') || low.includes('-kling') || low.includes('_kling')) return 'kling'
  if (low.startsWith('wan') || low.includes('wan3') || low.includes('wan-3') || low.includes('wan_3')) return 'wan'
  if (low.includes('happywan')) return 'wan'
  return 'other'
}

export function isGatewayVideoModel(
  modelId: string,
  ownedBy = '',
  options: { includeChannels?: boolean; capabilities?: Record<string, unknown> | null } = {},
): boolean {
  const oid = String(modelId || '').trim().toLowerCase()
  const owner = String(ownedBy || '').trim().toLowerCase()
  if (!oid) return false
  if (oid.includes('asset') || owner.includes('asset')) return false
  const caps = isRecord(options.capabilities) ? options.capabilities : {}
  const endpointTypes = Array.isArray(caps.endpoint_types) ? caps.endpoint_types : []
  if (endpointTypes.some((item) => String(item).trim().toLowerCase().endsWith('video'))) return true
  if (!options.includeChannels && /_(?:\d+|self(?:-vip)?)$/.test(oid)) return false
  if (['seedance', 'minimax', 'kling', 'wan'].includes(modelFamily(oid))) return true
  if (oid.includes('video')) return true
  return owner.includes('video') || ['ali', 'minimax-h3', 'tencentvideo'].includes(owner)
}

export function specFor(modelId: string): ModelSpec {
  const m = String(modelId || '').trim()
  if (m in MODEL_SPECS) {
    const spec: ModelSpec = { ...MODEL_SPECS[m] }
    if (!spec.param_style) spec.param_style = DEFAULT_PARAM_STYLE
    if (!spec.ref_image_cap) spec.ref_image_cap = REF_IMAGE_CAP
    return spec
  }
  const low = m.toLowerCase()
  const isJy = low.endsWith('-jy') || low.endsWith('_jy') || low.includes('-jy-')
  let base: ModelSpec
  if (low.startsWith('yx-')) {
    // YuxiBox Channel 2：/v1/video/generations 扁平 DTO；分辨率兜底 720p。
    base = {
      durations: range(4, 13),
      resolutions: ['720p'],
      aspect_ratios: ['9:16', '16:9', '4:3', '3:4', '1:1'],
      family: 'yuxi',
      ref_image_cap: 10,
      param_style: 'yuxi_flat',
      submit_path: '/v1/video/generations',
    }
  } else if (low.includes('seedance') && (low.includes('2-5') || low.includes('2.5'))) {
    base = { ...MODEL_SPECS['doubao-seedance-2-5'] }
  } else if (low.includes('seedance')) {
    base = { ...MODEL_SPECS['doubao-seedance-2-0-mini'] }
  } else if (low.startsWith('minimax') || low.includes('minimax-h3') || low === 'h3' || low.startsWith('h3-')) {
    base = { ...MODEL_SPECS['MiniMax-H3_10'] }
  } else if (low.startsWith('kling') || low.includes('-kling') || low.includes('_kling')) {
    base = { ...MODEL_SPECS['kling-4.0'] }
  } else if (low.startsWith('wan') || low.includes('wan3') || low.includes('wan-3') || low.includes('happywan')) {
    base = { ...MODEL_SPECS['wan3.0-video'] }
  } else {
    base = { durations: [5, 10], resolutions: ['720p'], family: 'generic' }
  }
  base.label = m || DEFAULT_MODEL
  if (!base.param_style) base.param_style = DEFAULT_PARAM_STYLE
  if (!base.submit_path) base.submit_path = '/v2/video/generations'
  if (low.startsWith('m-')) {
    // 上游渠道 / new-api 渠道只提供 /v1/video/generations 扁平接口。
    base.param_style = 'newapi_flat'
    base.submit_path = '/v1/video/generations'
  }
  if (isJy) {
    // 剪映内联渠道：未知模型保守按 1 张。
    base.ref_image_cap = REF_IMAGE_CAP
    base.label = `${m}（内联渠道）`
  } else if (!base.ref_image_cap) {
    base.ref_image_cap = MULTI_REF_IMAGE_CAP
  }
  return base
}

// ── 动态能力解析（从 model_catalog.py 迁移）─────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toPositiveInt(value: unknown): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

function toNumberList(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const out: number[] = []
  for (const item of value) {
    const n = Number(item)
    if (Number.isFinite(n) && n > 0) {
      const v = Math.trunc(n)
      if (!out.includes(v)) out.push(v)
    }
  }
  return out.sort((a, b) => a - b)
}

function durationRange(minimum: unknown, maximum: unknown): number[] {
  const lo = toPositiveInt(minimum)
  const hi = toPositiveInt(maximum)
  if (lo > 0 && hi >= lo) return range(lo, hi + 1)
  return []
}

function resolutionDurationMap(capabilities?: Record<string, unknown> | null): Record<string, number[]> {
  const caps = isRecord(capabilities) ? capabilities : {}
  const raw = caps.duration_by_resolution ?? caps.resolution_durations ?? caps.duration_ranges
  const result: Record<string, number[]> = {}
  if (!isRecord(raw)) return result
  for (const [resolution, rule] of Object.entries(raw)) {
    const key = String(resolution || '').trim().toLowerCase()
    if (!key) continue
    let values = toNumberList(rule)
    if (values.length === 0 && isRecord(rule)) {
      values = durationRange(rule.min ?? rule.duration_min, rule.max ?? rule.duration_max)
    }
    if (values.length > 0) result[key] = values
  }
  return result
}

export function durationMapForUi(
  modelId: string,
  resolutions: string[],
  capabilities?: Record<string, unknown> | null,
): Record<string, number[]> {
  const spec = specFor(modelId)
  const local = spec.duration_by_resolution || {}
  const dynamic = resolutionDurationMap(capabilities)
  const result: Record<string, number[]> = {}
  for (const resolution of resolutions) {
    const key = String(resolution || '').trim().toLowerCase()
    const values = dynamic[key] || local[key]
    if (values && values.length > 0) result[key] = values
  }
  return result
}

// ── 前端下拉项（从 newapi_models.py 的 ui_models 迁移）──────────────────

export function uiModels(
  modelIds: string[],
  catalog: Record<string, CatalogModelEntry> = {},
): ModelInfo[] {
  const ids = (modelIds || [])
    .map((x) => String(x).trim())
    .filter(Boolean)
    .filter(isVideoModel)
  if (ids.length === 0) return []
  const out: ModelInfo[] = []
  for (const mid of ids) {
    const spec = specFor(mid)
    const dynamic = catalog[mid] || {}
    const dynamicCaps = isRecord(dynamic.capabilities) ? dynamic.capabilities : {}
    const dynamicPricing = isRecord(dynamic.pricing) ? dynamic.pricing : null
    const byResolution = dynamicPricing && isRecord(dynamicPricing.by_resolution) ? dynamicPricing.by_resolution : null
    const pricingResolutions = byResolution
      ? Object.keys(byResolution).map((value) => value.trim().toLowerCase()).filter(Boolean)
      : []
    const capResolutions = Array.isArray(dynamicCaps.resolutions)
      ? dynamicCaps.resolutions.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
      : []
    // pricing 优先，caps 同档别名（720p/768p 等）去重，避免 H3 出现 5 个档位。
    let resolutions = mergeResolutions(pricingResolutions, capResolutions)
    if (resolutions.length === 0) {
      resolutions = sortResolutions(
        (spec.resolutions || ['720p']).map((value) => String(value).trim().toLowerCase()).filter(Boolean),
      )
    }

    const durationMin = toPositiveInt(dynamicCaps.duration_min)
    const durationMax = toPositiveInt(dynamicCaps.duration_max)
    let durations: number[]
    if (durationMin && durationMax && durationMax >= durationMin) {
      durations = range(durationMin, durationMax + 1)
    } else {
      const dynamicDurations = toNumberList(dynamicCaps.durations)
      durations = dynamicDurations.length > 0 ? dynamicDurations : (spec.durations || [5, 10])
    }
    const durationByResolution = durationMapForUi(mid, resolutions, dynamicCaps)

    const dynamicVideoCap = dynamicCaps.ref_video_cap
    const videoCapValue = dynamicVideoCap === null || dynamicVideoCap === undefined ? 0 : toPositiveInt(dynamicVideoCap)
    const supportsVideo = videoCapValue > 0

    const dynamicAudioCap = dynamicCaps.ref_audio_cap
    const audioCapValue = dynamicAudioCap === null || dynamicAudioCap === undefined ? 0 : toPositiveInt(dynamicAudioCap)
    const audioFlag = dynamicCaps.audio
    const flagOn = audioFlag === true || ['1', 'true', 'yes'].includes(String(audioFlag ?? '').trim().toLowerCase())
    const supportsAudio = audioCapValue > 0 || flagOn

    // 参考图上限优先用上游动态能力（如 30/10/9），缺字段才回退本地 spec。
    const imageCapValue = toPositiveInt(dynamicCaps.ref_image_cap) || Number(spec.ref_image_cap || REF_IMAGE_CAP)
    const promptCapValue = toPositiveInt(dynamicCaps.prompt_max_chars) || DEFAULT_PROMPT_MAX_CHARS

    const aspectRatios = Array.isArray(dynamicCaps.aspect_ratios)
      ? dynamicCaps.aspect_ratios.map((value) => String(value).trim()).filter(Boolean)
      : (spec.aspect_ratios || [])

    out.push({
      value: mid,
      label: String(dynamic.display_name || spec.label || mid),
      durations,
      duration_by_resolution: durationByResolution,
      resolutions,
      ref_image_cap: imageCapValue,
      supports_ref_video: supportsVideo,
      ref_video_cap: videoCapValue,
      supports_ref_audio: supportsAudio,
      ref_audio_cap: audioCapValue,
      prompt_max_chars: promptCapValue,
      aspect_ratios: aspectRatios,
      official_model: dynamic.official_model || '',
      official_tier: dynamic.official_tier || '',
      official: Boolean(dynamic.official),
      recommended: Boolean(dynamic.recommended),
      recommend_rank: dynamic.recommend_rank ?? null,
      category: dynamic.category || '',
      price_source: dynamic.price_source || '',
      video_api_style: dynamic.video_api_style || '',
      submit_path: dynamic.submit_path || '',
      tags: Array.isArray(dynamic.tags) ? dynamic.tags.map((item) => String(item)) : [],
      pricing: dynamicPricing ? (dynamicPricing as unknown as ModelPricing) : null,
      status: dynamic.status || '',
      stats: dynamic.stats ?? null,
    })
  }
  return out
}
