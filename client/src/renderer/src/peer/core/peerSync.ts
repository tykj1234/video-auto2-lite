// 作品同步：单个账号同步和多账号批量同步，落库作品并更新账号统计。
import { dbGet, dbGetAll, dbPut } from '../db'
import { relayDataPost } from './peerRelay'
import { cardFromAuthor, normalizeAccountRecord } from './peerAccounts'
import { PEER_PAGE_SIZE, type PeerAccount, type PeerSyncAllResult, type PeerSyncProgress, type PeerSyncResult, type PeerWork } from '../../../../shared/peerTypes'
import { DATA_BATCH_WORKS_ENDPOINT, DATA_WORKS_ENDPOINT, dataErrorText, nowText, toInt } from '../../../../shared/peerPure'

const BATCH_MAX_ACCOUNTS = 20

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
): Promise<{ total: number; inserted: number; updated: number; charged_cents: number }> {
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
  const latest = (await dbGet<PeerAccount>('peer_accounts', account.id)) || account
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
  return { total: works.length, inserted, updated, charged_cents: toInt(data.charged_cents) }
}

async function markAccountFailed(account: PeerAccount, message: string): Promise<void> {
  const latest = (await dbGet<PeerAccount>('peer_accounts', account.id)) || account
  const streak = toInt(latest.fail_streak) + 1
  await dbPut('peer_accounts', {
    ...normalizeAccountRecord(latest),
    status: streak >= 3 ? 'risk_paused' : 'failed',
    last_error: message.slice(0, 500),
    last_sync_at: nowText(),
    fail_streak: streak,
  })
}

export async function syncPeerAccount(accountId: string, page = 1): Promise<PeerSyncResult> {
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

/**
 * 多账号批量同步（/v1/data/douyin/accounts/works）：
 * - 每批最多 20 个账号，按成功账号数计费，失败账号不扣费；
 * - 进度按 ok_count / failed_count 回调，界面进度条按 ok_count 展示；
 * - 失败账号保留在结果里（状态 failed），之后单独点「同步」重试即可，不会重复扣已成功的账号。
 */
export async function syncAllPeerAccounts(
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
          const result = await syncPeerAccount(account.id)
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
          await applyAccountWorks(account, record.data as Record<string, unknown>, 1, true)
          okCount += 1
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
