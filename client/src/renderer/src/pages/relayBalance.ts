// 供应商余额：查询（useRelayBalance）、显示文案和兑换码充值。创作页、设置页和账号卡片共用一份状态。
import { useEffect, useSyncExternalStore } from 'react'
import type { RelayBalanceResult, RelayRedeemResult } from '../../../shared/types'
import { errorText } from './common'

// 兑换成功或更换 Key 后广播：所有显示余额的地方一起刷新。
export const BALANCE_CHANGED_EVENT = 'video2:balance-changed'

export function notifyBalanceChanged(): void {
  try {
    window.dispatchEvent(new Event(BALANCE_CHANGED_EVENT))
  } catch {
    // 非浏览器环境忽略事件派发。
  }
}

interface BalanceSnapshot {
  key: string
  result: RelayBalanceResult | null
  loading: boolean
}

let snapshot: BalanceSnapshot = { key: '', result: null, loading: false }
let cachedSnapshot = snapshot
let requestSeq = 0
const listeners = new Set<() => void>()

function emit(): void {
  cachedSnapshot = snapshot
  for (const listener of Array.from(listeners)) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): BalanceSnapshot {
  return cachedSnapshot
}

async function query(key: string, force: boolean): Promise<void> {
  const seq = ++requestSeq
  snapshot = { ...snapshot, key, loading: true }
  emit()
  let result: RelayBalanceResult
  try {
    result = await window.video2.api.relayBalance(force)
  } catch (error) {
    result = {
      supported: true,
      ok: false,
      balance: null,
      cached: false,
      stale: false,
      error: { code: 'client_error', message: errorText(error) },
    }
  }
  if (seq !== requestSeq) return
  snapshot = { key, result, loading: false }
  emit()
}

if (typeof window !== 'undefined') {
  window.addEventListener(BALANCE_CHANGED_EVENT, () => {
    if (snapshot.key) void query(snapshot.key, true)
  })
}

/** 订阅共享余额状态；enabled 为 false（未登录或自定义供应商）时返回空结果。 */
export function useRelayBalance(enabled: boolean, providerId: string, baseUrl: string) {
  const key = enabled ? `${providerId}\n${baseUrl}` : ''
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!key) return
    if (snapshot.key !== key) {
      requestSeq += 1
      snapshot = { key, result: null, loading: false }
      emit()
    }
    if (!snapshot.loading) void query(key, false)
  }, [key])

  const active = key !== '' && state.key === key
  const result = active ? state.result : null
  const loading = active ? state.loading : false

  return {
    result,
    loading,
    refresh: () => {
      if (active) void query(key, true)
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
