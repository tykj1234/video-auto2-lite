// 从 server/app/model_pricing.py 迁移：计费估算（本地价格表 + 上游动态价）。
import type { ModelPricing } from '../../../client/src/shared/types'
import { pricingForModel } from './catalog'

export const CURRENCY = 'CNY'

interface PriceConfig {
  mode: 'per_second' | 'per_request' | 'token'
  base?: number
  by_resolution?: Record<string, number>
  amount?: number
  price_1k?: number
  estimate_5s?: number
}

export const PRICES: Record<string, PriceConfig> = {
  'MiniMax-H3_10': { mode: 'per_second', base: 0.45, by_resolution: { '480p': 0.45, '768p': 0.45 } },
  'MiniMax-H3': { mode: 'per_second', base: 0.45, by_resolution: { '480p': 0.45, '768p': 0.45 } },
  'm-minimax-h3-high': {
    mode: 'per_second',
    base: 0.07,
    by_resolution: { '480p': 0.06, '768p': 0.07, '1088p': 0.08, '1440p': 0.09 },
  },
  'm-seedance-2.0-m3': {
    mode: 'per_second',
    base: 0.28,
    by_resolution: { '480p': 0.25, '720p': 0.28, '1080p': 0.89 },
  },
  'm-T1-seedance-2.5-720': { mode: 'per_request', amount: 3.0 },
  'm-T3-seedance-2.5': { mode: 'per_request', amount: 3.8 },
  'm-T3-seedance-2.5-flash': { mode: 'per_request', amount: 3.8 },
  'm-T5-seedance-2.5': { mode: 'per_request', amount: 5.5 },
  'kling-4.0': { mode: 'per_second', base: 0.85, by_resolution: { '720p': 0.85, '1080p': 1.5 } },
  'wan3.0-video': {
    mode: 'per_second',
    base: 0.66,
    by_resolution: { '480p': 0.66, '720p': 0.66, '1080p': 0.66 },
  },
  'wan3.0-video-prime': {
    mode: 'per_second',
    base: 1.17,
    by_resolution: { '480p': 1.17, '720p': 1.17, '1080p': 1.17 },
  },
  'doubao-seedance-2-0-jy': { mode: 'per_second', base: 0.73 },
  'doubao-seedance-2-0-fast-jy': { mode: 'per_second', base: 0.28 },
  'doubao-seedance-2-0-mini-jy': { mode: 'per_second', base: 0.13 },
  'doubao-seedance-2-5-jy': { mode: 'per_second', base: 1.1 },
  'doubao-seedance-2-0': { mode: 'token', price_1k: 0.03 },
  'doubao-seedance-2-0-aicc': { mode: 'token', price_1k: 0.03 },
  'doubao-seedance-2-0-ark': { mode: 'token', price_1k: 0.03 },
  'doubao-seedance-2-0-fast': { mode: 'token', price_1k: 0.01, estimate_5s: 1.78 },
  'doubao-seedance-2-0-fast-ark': { mode: 'token', price_1k: 0.01, estimate_5s: 1.82 },
  'doubao-seedance-2-0-mini': { mode: 'token', price_1k: 0.01, estimate_5s: 0.8 },
  'doubao-seedance-2-0-mini-ark': { mode: 'token', price_1k: 0.01, estimate_5s: 0.83 },
  'doubao-seedance-2-5': { mode: 'token', price_1k: 0.05 },
  'doubao-seedance-2-5-ark': { mode: 'token', price_1k: 0.05, estimate_5s: 6.8 },
}

const UNIT: Record<string, string> = { per_second: '秒', per_request: '次' }

function fmt(value: number): string {
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function priceAt(config: PriceConfig, resolution: string): number {
  const byRes = config.by_resolution || {}
  return Number(byRes[String(resolution || '').toLowerCase()] ?? config.base ?? 0)
}

export function pricingFor(modelId: string, resolution = '', duration = 5): ModelPricing | null {
  const config = PRICES[String(modelId || '').trim()]
  if (!config) return null
  const mode = config.mode
  if (mode in UNIT) {
    const amount = mode === 'per_second' ? priceAt(config, resolution) : Number(config.amount || 0)
    const label = `¥${fmt(amount)}/${UNIT[mode]}`
    const result: ModelPricing = {
      mode,
      currency: CURRENCY,
      unit: UNIT[mode],
      amount,
      label,
      estimated: false,
    }
    if (mode === 'per_second') {
      result.by_resolution = { ...(config.by_resolution || {}) }
      result.estimate = Math.round(amount * Math.max(1, Math.trunc(duration || 5)) * 10000) / 10000
    }
    return result
  }
  const price1k = Number(config.price_1k || 0)
  const estimate5s = config.estimate_5s
  const label = estimate5s ? `约¥${fmt(estimate5s)}/5秒` : `¥${fmt(price1k)}/1K Token`
  const estimate = estimate5s
    ? Math.round((estimate5s * Math.max(1, Math.trunc(duration || 5)) / 5) * 10000) / 10000
    : undefined
  return {
    mode: 'token',
    currency: CURRENCY,
    unit: 'Token',
    price_1k: price1k,
    estimate_5s: estimate5s,
    estimate,
    label,
    estimated: Boolean(estimate5s),
  }
}

export function costFromPricing(
  pricing: ModelPricing,
  resolution: string,
  submittedDuration: number,
  totalTokens = 0,
  totalSeconds = 0,
): number | null {
  const mode = String(pricing.mode || '')
  if (mode === 'per_second') {
    const byRes = pricing.by_resolution || {}
    const amount = Number(byRes[String(resolution || '').toLowerCase()] ?? pricing.amount ?? 0)
    const seconds = Number(totalSeconds || submittedDuration || 0)
    return Math.round(amount * seconds * 10000) / 10000
  }
  if (mode === 'per_request') return Math.round(Number(pricing.amount || 0) * 10000) / 10000
  if (mode === 'token') {
    const tokens = Math.trunc(totalTokens || 0)
    if (tokens) return Math.round((tokens / 1000) * Number(pricing.price_1k || 0) * 10000) / 10000
    return pricing.estimate_5s ?? null
  }
  return null
}

export function costFromUsage(
  modelId: string,
  resolution: string,
  submittedDuration: number,
  totalTokens = 0,
  totalSeconds = 0,
  baseUrl = '',
): number | null {
  const pricing = pricingForModel(modelId, baseUrl)
  if (!pricing) return null
  return costFromPricing(pricing, resolution, submittedDuration, totalTokens, totalSeconds)
}
