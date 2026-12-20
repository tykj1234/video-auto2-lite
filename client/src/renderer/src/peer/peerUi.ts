// 同行监控界面公用小工具：页面跳转类型、变更事件、错误与扣费文案、剪贴板。不含组件。
import type { PeerAccountStatus } from '../../../shared/peerTypes'
import { formatChargedCents } from '../../../shared/peerPure'

export type PeerView = 'home' | 'add' | 'accounts' | 'works' | 'detail' | 'search' | 'rewrite' | 'settings'

// 同行监控内部的页面跳转：view 决定右侧内容区显示什么，accountId / awemeId 带上目标对象。
export interface PeerRoute {
  view: PeerView
  accountId?: string
  awemeId?: string
}

// 作品列表同步、标记已读之后通知外层刷新左栏账号列表。
export const PEER_CHANGED_EVENT = 'video2:peer-changed'

export function notifyPeerChanged(): void {
  window.dispatchEvent(new Event(PEER_CHANGED_EVENT))
}

export const STATUS_TEXT: Record<PeerAccountStatus, string> = {
  pending: '待同步',
  syncing: '同步中',
  ok: '正常',
  failed: '失败',
  risk_paused: '已暂停',
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 实扣金额后缀：10 分 → 「，扣费 ¥0.10」；没有扣费信息时为空。 */
export function chargedSuffix(cents?: number): string {
  const text = formatChargedCents(cents)
  return text ? `，扣费 ${text}` : ''
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 回退到 execCommand。
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
