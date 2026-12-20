// 模型的价格、耗时、能力和标签文案。创作页和设置页共用。
import type { ModelInfo, ModelPricing } from '../../../shared/types'
import { cny } from './common'

export function modelTagsText(item: {
  official?: boolean
  recommended?: boolean
  tags?: string[]
}) {
  const tags = new Set((item.tags || []).map((tag) => String(tag).toLowerCase()))
  if (item.official) tags.add('official')
  if (item.recommended) tags.add('recommended')
  const labels: string[] = []
  if (tags.has('official')) labels.push('官转')
  if (tags.has('recommended')) labels.push('推荐')
  return labels.length ? ` · ${labels.join(' · ')}` : ''
}


function modelLatencyText(stats: ModelInfo['stats'] | undefined) {
  const seconds = Number(stats?.avg_latency_sec || 0)
  if (seconds <= 0) return ''
  if (seconds >= 60) return `约${Math.max(1, Math.round(seconds / 60))}分钟`
  return `约${Math.round(seconds)}秒`
}


export function modelLatencyShort(stats: ModelInfo['stats'] | undefined) {
  const text = modelLatencyText(stats)
  return text ? ` · ${text}` : ' · 耗时暂无'
}


export function modelStatsText(stats: ModelInfo['stats'] | undefined) {
  if (!stats || stats.success_rate == null) return '成功率暂无'
  const percent = Math.round(stats.success_rate * 1000) / 10
  const samples = stats.total ?? stats.sample_count
  const suffix = samples ? `（${samples} 条）`
    : stats.window_hours ? `（近 ${stats.window_hours} 小时）` : ''
  const latency = modelLatencyText(stats)
  return `成功率 ${percent}%${suffix}${latency ? ` · ${latency}` : ''}`
}


export function modelStatsShort(stats: ModelInfo['stats'] | undefined) {
  if (!stats || stats.success_rate == null) return ' · 成功率暂无'
  return ` · 成功率 ${Math.round(stats.success_rate * 1000) / 10}%`
}


export function modelPriceLabel(pricing: ModelPricing | null | undefined, resolution: string) {
  if (!pricing) return ''
  if (pricing.mode === 'per_second') {
    const unit = pricing.by_resolution?.[resolution] ?? pricing.amount ?? 0
    return `${cny(unit)}/秒`
  }
  if (pricing.mode === 'per_request') return `${cny(pricing.amount || 0)}/次`
  if (pricing.estimate_5s) return `约${cny(pricing.estimate_5s)}/5秒`
  return `${cny(pricing.price_1k || 0)}/1K Token`
}


export function priceDetail(pricing: ModelPricing | null | undefined, duration: number, resolution: string) {
  if (!pricing) return ''
  if (pricing.mode === 'per_second') {
    const unit = pricing.by_resolution?.[resolution] ?? pricing.amount ?? 0
    return `按秒计价（${resolution}）：${cny(unit)}/秒，当前 ${duration} 秒约 ${cny(unit * duration)}`
  }
  if (pricing.mode === 'per_request') {
    // 按次模型也可能按分辨率分档定价：当前清晰度有价就按当前档显示。
    const tiers = pricing.by_resolution || {}
    const unit = tiers[resolution] ?? pricing.amount ?? 0
    const hasTiers = Object.keys(tiers).length > 1
    return hasTiers ? `按次计价（${resolution}）：${cny(unit)}/次` : `按次计价：${cny(unit)}/次`
  }
  if (pricing.estimate_5s) {
    return `按 Token 计费：${duration} 秒约 ${cny(pricing.estimate_5s * duration / 5)}（估算，实际以账单为准）`
  }
  return `按 Token 计费：${cny(pricing.price_1k || 0)}/1K Token，实际以账单为准`
}


// 分档价格：上游不少模型不同清晰度不同价（按秒/按次都有），把各档一次列全并标出
// 当前清晰度，避免用户以为所有档位一个价。
export function resolutionPricesText(pricing: ModelPricing | null | undefined, resolution: string) {
  if (!pricing?.by_resolution) return ''
  // 按清晰度数值排序（480P < 720P < 768P < 1080P < 2K < 4K），不要用字典序。
  const rank = (key: string) => {
    const value = key.toLowerCase()
    const digits = Number((value.match(/(\d+)/) || [])[1] || 0)
    return value.endsWith('k') ? digits * 1000 : digits
  }
  const tiers = Object.entries(pricing.by_resolution)
    .filter(([, value]) => typeof value === 'number' && value > 0)
    .sort(([a], [b]) => rank(a) - rank(b))
  if (tiers.length < 2) return ''
  const unit = pricing.mode === 'per_second' ? '/秒' : pricing.mode === 'per_request' ? '/次' : ''
  if (!unit) return ''
  return '分档价格：' + tiers
    .map(([key, value]) => {
      const mark = key.toLowerCase() === resolution.toLowerCase() ? '（当前）' : ''
      return `${key.toUpperCase()} ${cny(value)}${unit}${mark}`
    })
    .join(' · ')
}


// 单个清晰度的单价后缀，用在清晰度下拉里，一眼看出切档的价差。
export function resolutionUnitPrice(pricing: ModelPricing | null | undefined, resolution: string) {
  const value = pricing?.by_resolution?.[resolution]
  if (!value || !pricing) return ''
  if (pricing.mode === 'per_second') return `${cny(value)}/秒`
  if (pricing.mode === 'per_request') return `${cny(value)}/次`
  return ''
}


// 能力提示：选完模型就能看到能不能传参考图/视频/音频，不用等上传入口变灰才明白。
// 缺字段按「不支持」处理，与提交校验同一口径。
export function modelCapabilitiesText(info: ModelInfo | undefined) {
  if (!info) return ''
  const parts: string[] = []
  const imageCap = Number(info.ref_image_cap || 0)
  if (imageCap > 0) parts.push(`参考图 ≤${imageCap} 张`)
  const videoCap = Number(info.ref_video_cap || 0)
  parts.push(videoCap > 0 ? `参考视频 ≤${videoCap} 段` : '不支持参考视频')
  const audioCap = Number(info.ref_audio_cap || 0)
  parts.push(audioCap > 0
    ? `参考音频 ≤${audioCap} 段`
    : (info.supports_ref_audio ? '支持参考音频（数量未标注）' : '不支持参考音频'))
  return parts.join(' · ')
}
