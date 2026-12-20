// 监控设置读写（本地存储）和每日 08:00 自动同步调度。
import { dbGetAll } from '../db'
import { ensurePeerEnv, isRelayReady } from '../peerEnv'
import { isPeerSyncBusy, syncAllPeerAccounts } from './peerSync'
import type { PeerAccount, PeerSettings } from '../../../../shared/peerTypes'
import { dateText, shouldRunDailySync } from '../../../../shared/peerPure'

const SETTINGS_KEY = 'video2:peer:settings:v1'

// ---------- 设置存储 ----------

function defaultSettings(): PeerSettings {
  return { auto_sync: false, last_auto_sync_date: '' }
}

export function loadPeerSettings(): PeerSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PeerSettings>
      return {
        auto_sync: parsed.auto_sync === true,
        last_auto_sync_date: String(parsed.last_auto_sync_date || '').trim(),
      }
    }
  } catch {
    // 本地存储不可用时回退默认值。
  }
  return defaultSettings()
}

export function savePeerSettings(patch: Partial<PeerSettings>): PeerSettings {
  const current = loadPeerSettings()
  const next: PeerSettings = {
    auto_sync: patch.auto_sync !== undefined ? Boolean(patch.auto_sync) : current.auto_sync,
    last_auto_sync_date: patch.last_auto_sync_date !== undefined
      ? String(patch.last_auto_sync_date || '').trim()
      : current.last_auto_sync_date,
  }
  // 当天 08:00 之后才打开开关时，记为今天已跑，避免刚开启就立刻扣费；08:00 前开启则等今天 8 点执行。
  if (!current.auto_sync && next.auto_sync && !next.last_auto_sync_date) {
    const now = new Date()
    if (now.getHours() >= 8) next.last_auto_sync_date = dateText(now)
  }
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  } catch {
    // 写入失败不影响当前会话。
  }
  return next
}

// ---------- 每日 08:00 自动同步（默认关闭，开启会产生少量供应商数据接口费用） ----------

let dailySyncRunning = false

/** 补跑逻辑：应用在 08:00 后首次打开/回到前台时执行一次，当天只跑一次。 */
export async function checkDailyPeerSync(): Promise<{ ran: boolean; ok_count?: number; fail_count?: number; reason?: string }> {
  if (dailySyncRunning) return { ran: false, reason: 'busy' }
  // 一开始就占位：启动后 3 秒的首次检查和切回窗口的检查可能同时进来，
  // 等几个 await 之后才置位的话两次都会通过判定，当天就跑了两遍。
  dailySyncRunning = true
  try {
    const settings = loadPeerSettings()
    const accounts = await dbGetAll<PeerAccount>('peer_accounts')
    await ensurePeerEnv()
    const now = new Date()
    if (!shouldRunDailySync(settings, accounts.length, isRelayReady(), now)) return { ran: false }
    // 手动同步正在跑时先让一让，不记日期，下一分钟的检查再补跑。
    if (isPeerSyncBusy()) return { ran: false, reason: 'busy' }
    // 先记日期再同步：避免同步中途被关窗口后反复触发重复扣费。
    savePeerSettings({ last_auto_sync_date: dateText(now) })
    try {
      const result = await syncAllPeerAccounts()
      try {
        window.dispatchEvent(new CustomEvent('video2:peer-synced', { detail: result }))
      } catch {
        // 非浏览器环境忽略事件派发。
      }
      return { ran: true, ok_count: result.ok_count, fail_count: result.fail_count }
    } catch (error) {
      return { ran: false, reason: error instanceof Error ? error.message : String(error) }
    }
  } finally {
    dailySyncRunning = false
  }
}

let dailySchedulerStarted = false

/** 启动每日自动同步调度：每 60 秒检查一次，回到前台时也检查（补跑当天一次）。 */
export function startPeerDailyScheduler(): void {
  if (dailySchedulerStarted) return
  dailySchedulerStarted = true
  const tick = () => {
    void checkDailyPeerSync()
  }
  window.setTimeout(tick, 3000)
  window.setInterval(tick, 60000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick()
  })
}
