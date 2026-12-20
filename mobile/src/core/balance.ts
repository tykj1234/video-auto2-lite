// 从 server/app/relay_balance.py 迁移：默认供应商余额查询（GET /v1/balance）与兑换码充值（POST /v1/redeem）。
// 只有 VideoAuto2默认（newapi + 默认地址）才允许请求，其他供应商绝不把 Key 发到默认供应商。
import type {
  RelayBalancePayload,
  RelayBalanceResult,
  RelayRedeemPayload,
  RelayRedeemResult,
} from '../../../client/src/shared/types'
import { httpRequest } from './http'
import { getActiveProvider, isDefaultRelay } from './providers'

const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE = new Map<string, { at: number; balance: RelayBalancePayload }>()

interface BalanceError {
  code: string
  message: string
  retry_after?: number | null
}

function errorInfo(code: string, message: string, retryAfter: number | null = null): BalanceError {
  return { code, message, retry_after: retryAfter }
}

function unsupportedResult(): RelayBalanceResult {
  return {
    supported: false,
    ok: false,
    balance: null,
    cached: false,
    stale: false,
    warning: null,
    error: errorInfo('not_default_relay', '仅 VideoAuto2默认 供应商支持余额查询'),
  }
}

function extractError(text: string): { code: string; message: string } {
  try {
    const payload = JSON.parse(text) as unknown
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const error = (payload as Record<string, unknown>).error
      if (error && typeof error === 'object' && !Array.isArray(error)) {
        const record = error as Record<string, unknown>
        return {
          code: String(record.code ?? '').trim(),
          message: String(record.message ?? '').trim(),
        }
      }
      return { code: '', message: '' }
    }
  } catch {
    // 非 JSON 响应按原文截断。
  }
  return { code: '', message: text.trim().slice(0, 200) }
}

function humanError(status: number, code: string, message: string): string {
  const mapping: Record<string, string> = {
    invalid_api_key: 'API Key 无效或不存在',
    tenant_suspended: '租户已停用，请联系管理员',
    key_pending: 'API Key 待审核',
    key_disabled: 'API Key 已禁用',
    key_expired: 'API Key 已过期',
    ip_not_allowed: '当前 IP 不在 Key 白名单',
    region_mismatch: '当前地区被 Key 限制',
    rate_limit_exceeded: '余额查询过于频繁',
    internal_error: '余额暂不可用',
  }
  const mapped = mapping[code.toLowerCase()]
  if (mapped) return mapped
  if (message) return message
  if (status >= 500) return '余额暂不可用'
  return `余额查询失败（HTTP ${status}）`
}

function retryAfterValue(headers: Record<string, string>): number | null {
  const raw = headers['retry-after'] ?? ''
  const value = Number(raw)
  return Number.isFinite(value) && raw.trim() !== '' ? Math.max(0, value) : null
}

export async function fetchRelayBalance(force = false): Promise<RelayBalanceResult> {
  const active = getActiveProvider()
  if (!active || !isDefaultRelay(active.provider_type, active.base_url)) return unsupportedResult()
  const base = String(active.base_url || '').trim().replace(/\/+$/, '')
  const apiKey = String(active.api_key || '').trim()
  if (!apiKey) {
    return {
      supported: true,
      ok: false,
      balance: null,
      cached: false,
      stale: false,
      warning: null,
      error: errorInfo('missing_api_key', '请先填写默认供应商的 API Key'),
    }
  }

  const cacheKey = `${base}\n${apiKey}`
  const now = Date.now()
  const cached = CACHE.get(cacheKey)
  const cachedBalance = cached?.balance ?? null
  const fresh = cachedBalance !== null && now - (cached?.at ?? 0) < CACHE_TTL_MS
  if (fresh && !force) {
    return {
      supported: true,
      ok: true,
      balance: cachedBalance,
      cached: true,
      stale: false,
      warning: null,
      error: null,
    }
  }

  let response: { status: number; text: string; headers: Record<string, string> }
  try {
    response = await httpRequest({
      url: `${base}/v1/balance`,
      headers: { Authorization: `Bearer ${apiKey}` },
      timeoutMs: 10000,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      supported: true,
      ok: false,
      balance: null,
      cached: false,
      stale: false,
      warning: null,
      error: errorInfo('balance_unavailable', `余额暂不可用：${detail}`),
    }
  }

  if (response.status === 200) {
    let payload: unknown
    try {
      payload = JSON.parse(response.text)
    } catch {
      return {
        supported: true,
        ok: false,
        balance: null,
        cached: false,
        stale: false,
        warning: null,
        error: errorInfo('invalid_response', '余额接口返回的不是合法 JSON'),
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        supported: true,
        ok: false,
        balance: null,
        cached: false,
        stale: false,
        warning: null,
        error: errorInfo('invalid_response', '余额接口返回格式不正确'),
      }
    }
    const balance = payload as RelayBalancePayload
    CACHE.set(cacheKey, { at: now, balance })
    return {
      supported: true,
      ok: true,
      balance,
      cached: false,
      stale: false,
      warning: null,
      error: null,
    }
  }

  const { code, message } = extractError(response.text)
  const human = humanError(response.status, code, message)
  const retryAfter = retryAfterValue(response.headers)
  if (response.status === 429 && cachedBalance !== null) {
    return {
      supported: true,
      ok: true,
      balance: cachedBalance,
      cached: true,
      stale: true,
      warning: `${human}，显示上次查询结果`,
      error: errorInfo('rate_limit_exceeded', human, retryAfter),
    }
  }
  return {
    supported: true,
    ok: false,
    balance: null,
    cached: false,
    stale: false,
    warning: null,
    error: errorInfo(
      code || (response.status === 429 ? 'rate_limit_exceeded' : 'balance_unavailable'),
      human,
      retryAfter,
    ),
  }
}

function redeemHumanError(status: number, code: string, message: string): string {
  const mapping: Record<string, string> = {
    invalid_code: '兑换码无效、已使用或已过期',
    invalid_request: '请输入正确的兑换码',
    invalid_api_key: 'API Key 无效或不存在',
    tenant_suspended: '租户已停用，请联系管理员',
    key_pending: 'API Key 待审核',
    key_disabled: 'API Key 已禁用',
    key_expired: 'API Key 已过期',
    ip_not_allowed: '当前 IP 不在 Key 白名单',
    region_mismatch: '当前地区被 Key 限制',
    rate_limit_exceeded: '兑换操作过于频繁，请稍后再试',
    internal_error: '充值服务暂时不可用',
  }
  const mapped = mapping[code.toLowerCase()]
  if (mapped) return mapped
  if (message) return message
  if (status >= 500) return '充值服务暂时不可用'
  return `充值失败（HTTP ${status}）`
}

function redeemFail(code: string, message: string, retryAfter: number | null = null): RelayRedeemResult {
  return {
    supported: true,
    ok: false,
    redemption: null,
    error: errorInfo(code, message, retryAfter),
  }
}

export async function redeemRelayCode(code: string): Promise<RelayRedeemResult> {
  const active = getActiveProvider()
  if (!active || !isDefaultRelay(active.provider_type, active.base_url)) {
    return {
      supported: false,
      ok: false,
      redemption: null,
      error: errorInfo('not_default_relay', '仅卧龙AI默认供应商支持兑换码充值'),
    }
  }
  const base = String(active.base_url || '').trim().replace(/\/+$/, '')
  const apiKey = String(active.api_key || '').trim()
  if (!apiKey) return redeemFail('missing_api_key', '请先填写默认供应商的 API Key')

  const value = String(code || '').trim()
  if (!value) return redeemFail('invalid_request', '请输入兑换码')

  let response: { status: number; text: string; headers: Record<string, string> }
  try {
    response = await httpRequest({
      url: `${base}/v1/redeem`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: { code: value },
      timeoutMs: 15000,
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (/timeout|超时|timed out|abort/i.test(detail)) {
      return redeemFail('redeem_timeout', '充值请求超时，请先刷新余额确认是否到账，不要重复提交')
    }
    return redeemFail('redeem_unavailable', `充值服务暂时不可用：${detail}`)
  }

  if (response.status === 200) {
    let payload: unknown
    try {
      payload = JSON.parse(response.text)
    } catch {
      return redeemFail('invalid_response', '充值接口返回的不是合法 JSON')
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return redeemFail('invalid_response', '充值接口返回格式不正确')
    }
    CACHE.delete(`${base}\n${apiKey}`)
    return {
      supported: true,
      ok: true,
      redemption: payload as RelayRedeemPayload,
      error: null,
    }
  }

  const { code: errCode, message } = extractError(response.text)
  const human = redeemHumanError(response.status, errCode, message)
  const retryAfter = retryAfterValue(response.headers)
  return redeemFail(
    errCode || (response.status === 429 ? 'rate_limit_exceeded' : 'redeem_failed'),
    human,
    retryAfter,
  )
}
