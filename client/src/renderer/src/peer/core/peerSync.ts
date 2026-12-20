// 作品同步：单个账号同步和多账号批量同步，落库作品并更新账号统计。
// 正在同步的账号和批量同步状态集中在这里，左栏、作品页、每日自动同步共用同一份，
// 避免同一账号被两个入口同时同步（重复扣费）。
import { dbGet, dbGetAll, dbPut } from '../db'
import { relayDataPost } from './peerRelay'
import { cardFromAuthor, normalizeAccountRecord } from './peerAccounts'
import { PEER_PAGE_SIZE, type PeerAccount, type PeerSyncAllResult, type PeerSyncProgress, type PeerSyncResult, type PeerWork } from '../../../../shared/peerTypes'
import { DATA_BATCH_WORKS_ENDPOINT, DATA_WORKS_ENDPOINT, dataErrorText, nowText, toInt } from '../../../../shared/peerPure'

const BATCH_MAX_ACCOUNTS = 20

// ---------- 同步状态（所有入口共用） ----------

export interface PeerSyncState {
  /** 是否正在「全部同步」。 */
  batch: boolean
  /** 正在逐个同步的账号 ID。 */
  accounts: string[]
}

const syncingIds = new Set<string>()
let batchActive = false
const syncStateListeners = new Set<() => void>()
let syncStateSnapshot: PeerSyncState = { batch: false, accounts: [] }

function refreshSyncSnapshot(): void {
  syncStateSnapshot = { batch: batchActive, accounts: [...syncingIds] }
  for (const listener of Array.from(syncStateListeners)) {
    try {
      listener()
    } catch {
      // 界面监听出错不影响同步本身。
    }
  }
}

/** 订阅同步状态变化；返回值用于取消订阅。 */
export function onPeerSyncStateChange(listener: () => void): () => void {
  syncStateListeners.add(listener)
  return () => {
    syncStateListeners.delete(listener)
  }
}

/** 当前同步状态快照。状态没变时返回同一个对象，可以直接交给 useSyncExternalStore。 */
export function peerSyncState(): PeerSyncState {
  return syncStateSnapshot
}

/** 是否有同步在跑（单个或批量）。每日自动同步据此避让，不跟手动同步撞车。 */
export function isPeerSyncBusy(): boolean {
  return batchActive || syncingIds.size > 0
}

// ---------- 落库 ----------

function normalizeWork(
  item: Record<string, unknown>,
  account: PeerAccount,
  syncedAt: string,
  existing?: PeerWork | null,
  markNew = true,
): PeerWork | null {
  const awemeId = String(item.aweme_id || '').trim()
  if (!awemeId) return null
  const isImageRaw = item.is_image
  const isImage = typeof isImageRaw === 'number' ? isImageRaw === 1 : Boolean(isImageRaw)
  return {
    aweme_id: awemeId,
    account_id: account.id,
    account_nickname: account.nickname || '',
    desc_text: String(item.desc_text || '').trim(),
    cover_url: String(item.cover_url || ''),
    video_url: String(item.video_url || `https://www.douyin.com/video/${awemeId}`),
    duration_ms: toInt(item.duration_ms),
    create_time: toInt(item.create_time),
    digg_count: toInt(item.digg_count),
    comment_count: toInt(item.comment_count),
    collect_count: toInt(item.collect_count),
    share_count: toInt(item.share_count),
    is_image: isImage,
    is_new: existing ? Boolean(existing.is_new) : markNew,
    transcript_status: existing?.transcript_status || 'none',
    synced_at: syncedAt,
  }
}

/** 账号标识三选一：unique_id 优先，其次 platform_uid，最后 short_id。 */
function accountInput(account: PeerAccount): Record<string, string> | null {
  if (account.unique_id) return { unique_id: account.unique_id }
  if (account.platform_uid) return { platform_uid: account.platform_uid }
  if (account.short_id) return { short_id: account.short_id }
  return null
}

function inputKey(input: Record<string, unknown>): string {
  if (input.unique_id) return `u:${String(input.unique_id)}`
  if (input.platform_uid) return `p:${String(input.platform_uid)}`
  if (input.short_id) return `s:${String(input.short_id)}`
  return ''
}

function authorPatch(data: Record<string, unknown>): Partial<PeerAccount> {
  const authorRaw = data.author && typeof data.author === 'object' ? (data.author as Record<string, unknown>) : null
  if (!authorRaw) return {}
  const card = cardFromAuthor(authorRaw)
  const patch: Partial<PeerAccount> = {}
  if (card.sec_uid) patch.sec_uid = card.sec_uid
  if (card.platform_uid) patch.platform_uid = card.platform_uid
  if (card.unique_id) patch.unique_id = card.unique_id
  if (card.short_id) patch.short_id = card.short_id
  if (card.nickname) patch.nickname = card.nickname
  if (card.avatar_url) patch.avatar_url = card.avatar_url
  if (card.follower_count) patch.follower_count = card.follower_count
  if (card.aweme_count) patch.aweme_count = card.aweme_count
  if (card.signature) patch.signature = card.signature
  return patch
}

/** 落库某账号的一页作品并更新账号统计（单账号同步与批量同步共用）。 */
async function applyAccountWorks(
  account: PeerAccount,
  data: Record<string, unknown>,
  page: number,
  markNew: boolean,
): Promise<{ total: number; inserted: number; updated: number; charged_cents: number; deleted: boolean }> {
  const charged_cents = toInt(data.charged_cents)
  // 同步期间账号被删掉了：结果直接丢弃，不把账号和作品写回来。
  const latest = await dbGet<PeerAccount>('peer_accounts', account.id)
  if (!latest) return { total: 0, inserted: 0, updated: 0, charged_cents, deleted: true }
  const rawItems = Array.isArray(data.works) ? data.works : []
  const syncedAt = nowText()
  const works: PeerWork[] = []
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const awemeId = String(record.aweme_id || '').trim()
    const existing = awemeId ? await dbGet<PeerWork>('peer_works', awemeId) : null
    const work = normalizeWork(record, account, syncedAt, existing, markNew)
    if (work) works.push(work)
  }
  let inserted = 0
  let updated = 0
  for (const work of works) {
    const existing = await dbGet<PeerWork>('peer_works', work.aweme_id)
    if (existing) updated += 1
    else inserted += 1
    await dbPut('peer_works', work)
  }
  const patch = authorPatch(data)
  const all = (await dbGetAll<PeerWork>('peer_works')).filter((item) => item.account_id === account.id)
  const next: PeerAccount = {
    ...normalizeAccountRecord(latest),
    ...patch,
    status: 'ok',
    last_sync_at: syncedAt,
    last_error: '',
    fail_streak: 0,
    video_count: all.length,
    new_count: all.filter((item) => item.is_new).length,
    synced_pages: Math.max(page, toInt(latest.synced_pages) || 0),
  }
  await dbPut('peer_accounts', next)
  return { total: works.length, inserted, updated, charged_cents, deleted: false }
}

async function markAccountFailed(account: PeerAccount, message: string): Promise<void> {
  const latest = await dbGet<PeerAccount>('peer_accounts', account.id)
  // 同步期间账号被删掉了，不再写回。
  if (!latest) return
  const streak = toInt(latest.fail_streak) + 1
  await dbPut('peer_accounts', {
    ...normalizeAccountRecord(latest),
    status: streak >= 3 ? 'risk_paused' : 'failed',
    last_error: message.slice(0, 500),
    last_sync_at: nowText(),
    fail_streak: streak,
  })
}

async function runAccountSync(accountId: string, page = 1): Promise<PeerSyncResult> {
  const stored = await dbGet<PeerAccount>('peer_accounts', accountId)
  if (!stored) return { ok: false, account_id: accountId, error: '账号不存在' }
  const account = normalizeAccountRecord(stored)
  const pageNo = Math.max(1, Math.min(50, Math.trunc(Number(page) || 1)))
  const input = accountInput(account)
  if (!input) {
    const message = '账号缺少可用标识（抖音号/用户ID），请删除后重新添加'
    await markAccountFailed(account, message)
    return { ok: false, account_id: accountId, error: message }
  }
  await dbPut('peer_accounts', { ...account, status: 'syncing', last_error: '' })
  try {
    const data = await relayDataPost(DATA_WORKS_ENDPOINT, { ...input, max: PEER_PAGE_SIZE, page: pageNo })
    const applied = await applyAccountWorks(account, data, pageNo, pageNo === 1)
    if (applied.deleted) {
      return { ok: false, account_id: accountId, error: '账号已删除，同步结果已丢弃' }
    }
    return {
      ok: true,
      account_id: accountId,
      total: applied.total,
      inserted: applied.inserted,
      updated: applied.updated,
      page: pageNo,
      charged_cents: applied.charged_cents,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await markAccountFailed(account, message)
    return { ok: false, account_id: accountId, error: message }
  }
}

export async function syncPeerAccount(accountId: string, page = 1): Promise<PeerSyncResult> {
  if (batchActive) return { ok: false, account_id: accountId, error: '正在全部同步，请稍候再试' }
  if (syncingIds.has(accountId)) return { ok: false, account_id: accountId, error: '该账号正在同步中，请稍候' }
  syncingIds.add(accountId)
  refreshSyncSnapshot()
  try {
    return await runAccountSync(accountId, page)
  } finally {
    syncingIds.delete(accountId)
    refreshSyncSnapshot()
  }
}

/**
 * 多账号批量同步（/v1/data/douyin/accounts/works）：
 * - 每批最多 20 个账号，按成功账号数计费，失败账号不扣费；
 * - 进度按 ok_count / failed_count 回调，界面进度条按 ok_count 展示；
 * - 失败账号保留在结果里（状态 failed），之后单独点「同步」重试即可，不会重复扣已成功的账号。
 */
export async function syncAllPeerAccounts(
  onProgress?: (progress: PeerSyncProgress) => void,
): Promise<PeerSyncAllResult> {
  if (batchActive) throw new Error('正在全部同步，请稍候')
  if (syncingIds.size > 0) throw new Error('有账号正在同步中，请等它完成后再点「全部同步」')
  batchActive = true
  refreshSyncSnapshot()
  try {
    return await runBatchSync(onProgress)
  } finally {
    batchActive = false
    refreshSyncSnapshot()
  }
}

async function runBatchSync(
  onProgress?: (progress: PeerSyncProgress) => void,
): Promise<PeerSyncAllResult> {
  const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
  if (!accounts.length) {
    return { accounts_total: 0, ok_count: 0, fail_count: 0, errors: [], charged_cents: 0 }
  }
  const batches: PeerAccount[][] = []
  for (let i = 0; i < accounts.length; i += BATCH_MAX_ACCOUNTS) {
    batches.push(accounts.slice(i, i + BATCH_MAX_ACCOUNTS))
  }
  let okCount = 0
  let failCount = 0
  let charged = 0
  let done = 0
  const errors: string[] = []
  const report = (batchIndex: number) => {
    onProgress?.({
      total: accounts.length,
      done,
      ok: okCount,
      failed: failCount,
      batch_index: batchIndex,
      batch_total: batches.length,
    })
  }

  for (let bi = 0; bi < batches.length; bi += 1) {
    const batch = batches[bi]
    report(bi + 1)
    const sendable: PeerAccount[] = []
    const inputs: Array<Record<string, string>> = []
    for (const account of batch) {
      const input = accountInput(account)
      if (!input) {
        const message = '账号缺少可用标识（抖音号/用户ID），请删除后重新添加'
        failCount += 1
        done += 1
        errors.push(`${account.nickname || account.id}: ${message}`)
        await markAccountFailed(account, message)
        continue
      }
      sendable.push(account)
      inputs.push(input)
    }
    if (!sendable.length) {
      report(bi + 1)
      continue
    }

    let data: Record<string, unknown>
    try {
      data = await relayDataPost(DATA_BATCH_WORKS_ENDPOINT, { accounts: inputs, max: PEER_PAGE_SIZE })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 旧版供应商没有批量接口时回退逐个同步（逐个按次计费，失败不扣）。
      if (message.includes('未提供该数据接口')) {
        for (const account of sendable) {
          const result = await runAccountSync(account.id)
          if (result.ok) {
            okCount += 1
            charged += toInt(result.charged_cents)
          } else {
            failCount += 1
            errors.push(`${account.nickname || account.id}: ${result.error || '同步失败'}`)
          }
          done += 1
          report(bi + 1)
        }
        continue
      }
      // 整批失败（未扣费）：逐个标记失败，不自动重试，避免重复扣费。
      for (const account of sendable) {
        failCount += 1
        done += 1
        errors.push(`${account.nickname || account.id}: ${message}`)
        await markAccountFailed(account, message)
      }
      report(bi + 1)
      continue
    }

    charged += toInt(data.charged_cents)
    const results = Array.isArray(data.results) ? data.results : []
    const resultMap = new Map<string, Record<string, unknown>>()
    for (const raw of results) {
      if (!raw || typeof raw !== 'object') continue
      const record = raw as Record<string, unknown>
      const input = record.input && typeof record.input === 'object' ? (record.input as Record<string, unknown>) : {}
      const key = inputKey(input)
      if (key) resultMap.set(key, record)
    }
    for (const account of sendable) {
      const input = accountInput(account) || {}
      const record = resultMap.get(inputKey(input))
      if (record && record.ok === true && record.data && typeof record.data === 'object') {
        try {
          const applied = await applyAccountWorks(account, record.data as Record<string, unknown>, 1, true)
          if (!applied.deleted) okCount += 1
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          failCount += 1
          errors.push(`${account.nickname || account.id}: ${message}`)
          await markAccountFailed(account, message)
        }
      } else {
        failCount += 1
        const errObj = (record && record.error && typeof record.error === 'object' ? record.error : {}) as Record<string, unknown>
        const code = String(errObj.code || 'unknown')
        const message = dataErrorText(code) || `同步失败（${code}）`
        errors.push(`${account.nickname || account.id}: ${message}`)
        await markAccountFailed(account, message)
      }
      done += 1
    }
    report(bi + 1)
  }

  return {
    accounts_total: accounts.length,
    ok_count: okCount,
    fail_count: failCount,
    errors: errors.slice(0, 5),
    charged_cents: charged,
  }
}
