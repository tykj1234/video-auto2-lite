// 兑换码充值的纯函数：清洗输入、解析到账金额、统一错误文案。两端共用。
import type { RelayRedeemPayload } from './types'

/** 去掉兑换码里的空格和换行，用户复制整段内容也能直接粘贴。 */
export function normalizeRedeemCode(input: string): string {
  return String(input || '').replace(/\s+/g, '')
}

/** 从兑换码接口返回里取到账金额（元）；字段缺失时返回 null。 */
export function redeemAmount(payload: RelayRedeemPayload | null | undefined): number | null {
  if (!payload) return null
  if (typeof payload.amount === 'number' && Number.isFinite(payload.amount)) return payload.amount
  if (typeof payload.amount_cents === 'number' && Number.isFinite(payload.amount_cents)) {
    return payload.amount_cents / 100
  }
  return null
}

/** 兑换失败的界面文案：按错误码统一话术，没有匹配时用接口原文或兜底。 */
export function redeemErrorMessage(code: string, message?: string | null): string {
  const low = String(code || '').trim().toLowerCase()
  const mapping: Record<string, string> = {
    invalid_code: '兑换码无效、已使用或已过期，请检查后重试',
    invalid_request: '请输入正确的兑换码',
    rate_limit_exceeded: '操作过于频繁，请稍后再试',
    missing_api_key: '请先填写默认供应商的 API Key',
    not_default_relay: '仅卧龙AI默认供应商支持兑换码充值',
    invalid_api_key: 'API Key 无效或不存在',
    tenant_suspended: '租户已停用，请联系管理员',
    key_pending: 'API Key 待审核',
    key_disabled: 'API Key 已禁用',
    key_expired: 'API Key 已过期',
    ip_not_allowed: '当前 IP 不在 Key 白名单',
    region_mismatch: '当前地区被 Key 限制',
    internal_error: '充值服务暂时不可用，请稍后重试',
    redeem_unavailable: '充值服务暂时不可用，请检查网络后重试',
    redeem_timeout: '请求超时，请先刷新余额确认是否到账，避免重复提交',
    invalid_response: '充值接口返回异常，请稍后重试',
    redeem_failed: '充值失败，请稍后重试',
    unsupported: '当前版本不支持兑换码充值，请更新客户端',
  }
  if (mapping[low]) return mapping[low]
  const text = String(message || '').trim()
  return text || '充值失败，请稍后重试'
}
