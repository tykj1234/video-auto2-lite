// 供应商余额：查询（useRelayBalance）、显示文案和兑换码充值。创作页和设置页共用。
import { useEffect, useState } from 'react'
import type { RelayBalanceResult, RelayRedeemResult } from '../../../shared/types'
import { errorText } from './common'

export function useRelayBalance(enabled: boolean, providerId: string, baseUrl: string) {
  const [result, setResult] = useState<RelayBalanceResult | null>(null)
  const [loading, setLoading] = useState(false)

  async function load(force = false) {
    setLoading(true)
    try {
      setResult(await window.video2.api.relayBalance(force))
    } catch (error) {
      setResult({
        supported: true,
        ok: false,
        balance: null,
        cached: false,
        stale: false,
        error: { code: 'client_error', message: errorText(error) },
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!enabled) {
      setResult(null)
      setLoading(false)
      return
    }
    void load()
  }, [enabled, providerId, baseUrl])

  return {
    result,
    loading,
    refresh: () => {
      if (enabled) void load(true)
    },
  }
}


function balanceAmount(result: RelayBalanceResult | null) {
  if (!result?.ok || !result.balance) return ''
  const value = result.balance.key_available ?? result.balance.available
  if (typeof value !== 'number') return ''
  return `${result.balance.currency === 'CNY' ? '¥' : `${result.balance.currency || ''} `}${value.toFixed(2)}`
}


export function balanceText(result: RelayBalanceResult | null, loading: boolean) {
  if (loading && !result) return '查询中…'
  if (!result) return '未查询'
  if (result.ok) {
    const amount = balanceAmount(result)
    if (!amount) return '余额暂不可用'
    return result.warning ? `${amount}（${result.warning}）` : amount
  }
  return result.error?.message || '余额暂不可用'
}


/** 兑换码充值：桌面版走主进程转发，安卓版由桥接层挂到 video2Peer.relayRedeem。 */
export async function redeemRelayCode(code: string): Promise<RelayRedeemResult> {
  const bridge = window.video2Peer
  if (!bridge || typeof bridge.relayRedeem !== 'function') {
    return {
      supported: true,
      ok: false,
      redemption: null,
      error: { code: 'unsupported', message: '当前版本不支持兑换码充值，请更新客户端' },
    }
  }
  return bridge.relayRedeem(code)
}
