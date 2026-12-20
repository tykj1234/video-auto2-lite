// 从 server/app/relay_client.py 迁移：供应商 /v1/models 拉取与错误文案。
import type { ModelPricing, RelayModel } from '../../../client/src/shared/types'
import { isGatewayVideoModel } from './models'
import { httpRequest } from './http'

export class RelayClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RelayClientError'
  }
}

// 上游模型条目：在共享 RelayModel 之外保留展示名与动态能力，供 catalog 缓存与下拉使用。
export interface MobileRelayModel extends RelayModel {
  display_name?: string
  capabilities?: Record<string, unknown> | null
}

export interface FetchModelsResult {
  ok: true
  base_url: string
  latency_ms: number
  model_count: number
  video_model_count: number
  models: MobileRelayModel[]
  video_models: MobileRelayModel[]
  catalog: Record<string, unknown>
}

export function normalizeBaseUrl(value: string): string {
  let base = String(value || '').trim().replace(/\/+$/, '')
  if (base.endsWith('/v1')) base = base.slice(0, -3).replace(/\/+$/, '')
  return base
}

export function normalizeRequiredBaseUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl)
  if (!base.startsWith('http://') && !base.startsWith('https://')) {
    throw new RelayClientError('供应商地址必须以 http:// 或 https:// 开头')
  }
  return base
}

function errorDetail(text: string): { code: string; message: string } {
  try {
    const payload = JSON.parse(text) as unknown
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const record = payload as Record<string, unknown>
      const error = record.error
      if (error && typeof error === 'object' && !Array.isArray(error)) {
        const err = error as Record<string, unknown>
        return { code: String(err.code ?? ''), message: String(err.message ?? '') }
      }
      return { code: String(record.code ?? ''), message: String(record.message ?? '') }
    }
  } catch {
    // 非 JSON 响应按原文截断。
  }
  return { code: '', message: text.trim().slice(0, 300) }
}

export function authErrorMessage(status: number, code: string, message: string): string {
  const lowCode = code.toLowerCase()
  if (lowCode === 'key_pending') return '供应商 API Key 待平台审核：请在供应商后台批准该 Key 后再试'
  if (lowCode === 'key_disabled' || lowCode === 'key_expired') return '供应商 API Key 已禁用或过期：请在供应商门户重新创建或续期'
  if (lowCode === 'tenant_suspended') return '供应商租户已被停用：请联系平台管理员'
  if (lowCode === 'ip_not_allowed') return '供应商拦截了当前来源 IP：请检查 Key 的 IP 白名单'
  if (lowCode === 'region_mismatch') return '供应商拦截了当前地区：请检查 Key 的地区锁定'
  if (lowCode === 'invalid_api_key' || lowCode === 'invalid_token') return '供应商 API Key 无效或已过期'
  if (status === 401) return '供应商 API Key 无效或未被识别'
  const detail = code || message ? `${code}: ${message}` : '无详细返回'
  return `供应商拒绝访问模型列表（HTTP ${status}，${detail}）`
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function extractModels(payload: unknown): MobileRelayModel[] {
  let rows: unknown = payload
  const payloadRecord = toRecord(payload)
  if (payloadRecord) {
    for (const key of ['data', 'models', 'items']) {
      const value = payloadRecord[key]
      if (Array.isArray(value)) {
        rows = value
        break
      }
    }
  }
  if (!Array.isArray(rows)) return []
  const out: MobileRelayModel[] = []
  for (const row of rows) {
    let modelId = ''
    let ownedBy = ''
    let displayName = ''
    let status = ''
    let pricing: ModelPricing | null = null
    let capabilities: Record<string, unknown> | null = null
    let stats: RelayModel['stats'] = null
    let officialModel = ''
    let officialTier = ''
    let category = ''
    let priceSource = ''
    let videoApiStyle = ''
    let submitPath = ''
    let official = false
    let recommended = false
    let recommendRank: number | null = null
    let tags: string[] = []
    if (typeof row === 'string') {
      modelId = row.trim()
    } else {
      const record = toRecord(row)
      if (!record) continue
      modelId = String(record.id ?? record.model_name ?? record.name ?? '').trim()
      ownedBy = String(record.owned_by ?? record.provider ?? '').trim()
      displayName = String(record.display_name ?? '').trim()
      status = String(record.status ?? '').trim()
      pricing = toRecord(record.pricing) as ModelPricing | null
      capabilities = toRecord(record.capabilities)
      stats = toRecord(record.stats) as RelayModel['stats']
      officialModel = String(record.official_model ?? '').trim()
      officialTier = String(record.official_tier ?? '').trim()
      category = String(record.category ?? '').trim()
      priceSource = String(record.price_source ?? '').trim()
      videoApiStyle = String(record.video_api_style ?? '').trim()
      submitPath = String(record.submit_path ?? '').trim()
      official = Boolean(record.official)
      recommended = Boolean(record.recommended)
      const rank = Number(record.recommend_rank)
      recommendRank = Number.isFinite(rank) ? Math.trunc(rank) : null
      tags = Array.isArray(record.tags)
        ? record.tags.map((item) => String(item).trim()).filter(Boolean)
        : []
    }
    if (!modelId) continue
    out.push({
      id: modelId,
      owned_by: ownedBy,
      display_name: displayName,
      capabilities,
      is_video: isGatewayVideoModel(modelId, ownedBy, { includeChannels: true, capabilities }),
      official_model: officialModel,
      official_tier: officialTier,
      official,
      recommended,
      recommend_rank: recommendRank,
      category,
      price_source: priceSource,
      video_api_style: videoApiStyle,
      submit_path: submitPath,
      tags,
      pricing,
      stats,
    })
  }
  // 同一模型可能来自多个渠道，仍按 id 去重。
  const seen = new Set<string>()
  const unique: MobileRelayModel[] = []
  for (const item of out) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    unique.push(item)
  }
  return unique
}

export async function fetchModels(baseUrl: string, apiKey: string): Promise<FetchModelsResult> {
  const base = normalizeRequiredBaseUrl(baseUrl)
  const key = String(apiKey || '').trim()
  if (!key) throw new RelayClientError('未配置供应商 API Key')

  const started = Date.now()
  let response: { status: number; text: string }
  try {
    response = await httpRequest({
      url: `${base}/v1/models`,
      headers: { Authorization: `Bearer ${key}` },
      timeoutMs: 15000,
    })
  } catch (error) {
    throw new RelayClientError(`连接供应商失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const latencyMs = Math.max(0, Date.now() - started)
  if (response.status === 401 || response.status === 403) {
    const { code, message } = errorDetail(response.text)
    throw new RelayClientError(authErrorMessage(response.status, code, message))
  }
  if (response.status >= 400) {
    const { code, message } = errorDetail(response.text)
    const detail = code || message ? `${code}: ${message}` : response.text.slice(0, 300)
    throw new RelayClientError(`供应商返回 HTTP ${response.status}：${detail}`)
  }
  let payload: unknown
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new RelayClientError('供应商模型列表不是合法 JSON')
  }
  const models = extractModels(payload)
  const videoModels = models.filter((item) => item.is_video)
  const catalog = toRecord(toRecord(payload)?.catalog) || {}
  return {
    ok: true,
    base_url: base,
    latency_ms: latencyMs,
    model_count: models.length,
    video_model_count: videoModels.length,
    models,
    video_models: videoModels,
    catalog,
  }
}

export function accountSummary(result: FetchModelsResult): string {
  return `连接成功，${result.latency_ms}ms；共 ${result.model_count} 个模型，识别到 ${result.video_model_count} 个视频模型`
}
