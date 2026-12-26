// 监控账号：链接解析、增删、标记已读。
import { dbDelete, dbGet, dbGetAll, dbPut } from '../db'
import { ensurePeerEnv, isRelayReady } from '../peerEnv'
import { newId } from './peerId'
import { relayDataPost, followShortLink } from './peerRelay'
import { localAsrApi } from '../localAsr'
import { PEER_MAX_ACCOUNTS, type PeerAccount, type PeerCard, type PeerResolveResult, type PeerRewrite, type PeerWork } from '../../../../shared/peerTypes'
import { DATA_WORKS_ENDPOINT, DATA_WORK_DETAIL_ENDPOINT, nowText, parseDouyinInput, toInt } from '../../../../shared/peerPure'

// ---------- 账号 / 作品字段映射 ----------

function emptyCard(): PeerCard {
  return {
    sec_uid: '', platform_uid: '', unique_id: '', short_id: '',
    nickname: '', avatar_url: '', follower_count: 0, aweme_count: 0, signature: '',
  }
}

export function cardFromAuthor(raw: Record<string, unknown>): PeerCard {
  return {
    sec_uid: String(raw.sec_uid || ''),
    platform_uid: String(raw.platform_uid || ''),
    unique_id: String(raw.unique_id || ''),
    short_id: String(raw.short_id || ''),
    nickname: String(raw.nickname || ''),
    avatar_url: String(raw.avatar_url || ''),
    follower_count: toInt(raw.follower_count),
    aweme_count: toInt(raw.aweme_count),
    signature: String(raw.signature || ''),
  }
}

export function normalizeAccountRecord(raw: PeerAccount): PeerAccount {
  const legacy = raw as PeerAccount & { redfox_uid?: string }
  return {
    ...raw,
    platform_uid: String(raw.platform_uid || legacy.redfox_uid || ''),
  }
}

function findExistingAccount(card: PeerCard, accounts: PeerAccount[]): PeerAccount | null {
  return accounts.find((item) => {
    if (card.unique_id && item.unique_id && card.unique_id === item.unique_id) return true
    if (card.platform_uid && item.platform_uid && card.platform_uid === item.platform_uid) return true
    if (card.sec_uid && item.sec_uid && card.sec_uid === item.sec_uid) return true
    return false
  }) || null
}

async function resolveWorkDetail(payload: Record<string, unknown>): Promise<{ card: PeerCard; work: PeerWork | null; videoId: string }> {
  let data: Record<string, unknown>
  try {
    data = await relayDataPost(DATA_WORK_DETAIL_ENDPOINT, payload)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('未收录')) {
      throw new Error('该作品暂未收录（未扣费），请改用抖音号添加，或稍后重试')
    }
    throw error
  }
  const authorRaw = data.author && typeof data.author === 'object' ? (data.author as Record<string, unknown>) : null
  if (!authorRaw || (!authorRaw.unique_id && !authorRaw.platform_uid && !authorRaw.nickname)) {
    throw new Error('未查到该作品的作者信息（未扣费），请改用抖音号添加')
  }
  const card = cardFromAuthor(authorRaw)
  const workRaw = data.work && typeof data.work === 'object' ? (data.work as Record<string, unknown>) : null
  let work: PeerWork | null = null
  let videoId = String(payload.work_id || '')
  if (workRaw) {
    const awemeId = String(workRaw.aweme_id || videoId || '').trim()
    if (awemeId) {
      videoId = awemeId
      work = {
        aweme_id: awemeId,
        account_id: '',
        account_nickname: card.nickname,
        desc_text: String(workRaw.desc_text || '').trim(),
        cover_url: String(workRaw.cover_url || ''),
        video_url: String(workRaw.video_url || `https://www.douyin.com/video/${awemeId}`),
        duration_ms: 0,
        create_time: 0,
        digg_count: 0,
        comment_count: 0,
        collect_count: 0,
        share_count: 0,
        is_image: false,
        is_new: false,
        transcript_status: 'none',
        synced_at: nowText(),
      }
    }
  }
  return { card, work, videoId }
}

async function resolveByLocalPage(url: string, videoId = ''): Promise<PeerResolveResult | null> {
  try {
    const local = await localAsrApi.resolveLink(url, videoId)
    const awemeId = String(local.aweme_id || videoId || '').trim()
    if (!awemeId && !local.author) return null
    const card = cardFromAuthor((local.author || {}) as Record<string, unknown>)
    if (!card.unique_id && !card.platform_uid && !card.sec_uid && !card.nickname) return null
    const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
    const existing = findExistingAccount(card, accounts)
    const work: PeerWork | null = awemeId
      ? {
          aweme_id: awemeId,
          account_id: '',
          account_nickname: card.nickname,
          desc_text: String(local.desc_text || '').trim(),
          cover_url: String(local.cover_url || ''),
          video_url: String(local.video_url || `https://www.douyin.com/video/${awemeId}`),
          duration_ms: Number(local.duration_ms || 0),
          create_time: 0,
          digg_count: 0,
          comment_count: 0,
          collect_count: 0,
          share_count: 0,
          is_image: Boolean(local.is_image),
          is_new: false,
          transcript_status: 'none',
          synced_at: nowText(),
        }
      : null
    return {
      kind: 'video',
      card,
      source_video_id: awemeId,
      exists: Boolean(existing),
      account_id: existing?.id || '',
      work,
      resolved_by: 'local',
    }
  } catch {
    return null
  }
}

export async function resolvePeerLink(text: string): Promise<PeerResolveResult> {
  let parsed = parseDouyinInput(text)
  const originalUrl = parsed.url
  if (parsed.kind === 'short') {
    try {
      const finalUrl = await followShortLink(parsed.url)
      const followed = parseDouyinInput(finalUrl)
      if (followed.kind !== 'short') parsed = followed
    } catch {
      // 短链跟随失败时继续尝试本机解析兜底。
    }
  }

  // 视频链接/分享短链：走作品详情接口反查作者；接口解析失败或未收录时改用本机解析抖音页面。
  if (parsed.kind === 'video' || parsed.kind === 'short') {
    const payload: Record<string, unknown> = parsed.kind === 'video' && parsed.videoId
      ? { work_id: parsed.videoId }
      : { work_url: originalUrl || parsed.url }
    try {
      const { card, work, videoId } = await resolveWorkDetail(payload)
      if (videoId || work) {
        const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
        const existing = findExistingAccount(card, accounts)
        return {
          kind: 'video',
          card,
          source_video_id: videoId,
          exists: Boolean(existing),
          account_id: existing?.id || '',
          work,
          resolved_by: 'api',
        }
      }
      const local = await resolveByLocalPage(originalUrl || parsed.url, parsed.kind === 'video' ? parsed.videoId : '')
      if (local) return local
      const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
      const existing = findExistingAccount(card, accounts)
      return {
        kind: 'video',
        card,
        source_video_id: videoId,
        exists: Boolean(existing),
        account_id: existing?.id || '',
        work,
        resolved_by: 'api',
      }
    } catch (apiError) {
      const local = await resolveByLocalPage(originalUrl || parsed.url, parsed.kind === 'video' ? parsed.videoId : '')
      if (local) return local
      throw apiError
    }
  }
  if (parsed.kind === 'user') {
    throw new Error('暂不支持直接解析主页链接（未扣费）。请粘贴该账号的视频分享链接，或直接输入抖音号（不带 @）/平台数字用户 ID 添加')
  }
  if (parsed.kind !== 'unique_id' && parsed.kind !== 'platform_uid') {
    throw new Error('无法识别输入：请粘贴抖音视频分享链接/分享口令，或输入抖音号（不带 @）/平台数字用户 ID')
  }

  const payload: Record<string, unknown> = { max: 1 }
  if (parsed.kind === 'unique_id') payload.unique_id = parsed.uniqueId
  else payload.platform_uid = parsed.uniqueId
  const data = await relayDataPost(DATA_WORKS_ENDPOINT, payload)
  const authorRaw = data.author && typeof data.author === 'object' ? (data.author as Record<string, unknown>) : null
  if (!authorRaw || (!authorRaw.unique_id && !authorRaw.platform_uid && !authorRaw.nickname)) {
    throw new Error('未查到该账号或该账号暂无公开作品（本次未扣费），请确认抖音号是否正确或换一个账号')
  }
  const card = cardFromAuthor(authorRaw)
  if (!card.unique_id && parsed.kind === 'unique_id') card.unique_id = parsed.uniqueId
  if (!card.platform_uid && parsed.kind === 'platform_uid') card.platform_uid = parsed.uniqueId

  const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
  const existing = findExistingAccount(card, accounts)
  return {
    kind: parsed.kind,
    card,
    source_video_id: '',
    exists: Boolean(existing),
    account_id: existing?.id || '',
    work: null,
  }
}

export async function listPeerAccounts(): Promise<{ items: PeerAccount[]; max_accounts: number; relay_ready: boolean }> {
  await ensurePeerEnv()
  const items = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
  items.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  return {
    items,
    max_accounts: PEER_MAX_ACCOUNTS,
    relay_ready: isRelayReady(),
  }
}

export async function addPeerAccount(card: PeerCard): Promise<{ existed: boolean; id: string }> {
  const accounts = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
  const existing = findExistingAccount(card, accounts)
  if (existing) return { existed: true, id: existing.id }
  if (accounts.length >= PEER_MAX_ACCOUNTS) {
    throw new Error(`最多监控 ${PEER_MAX_ACCOUNTS} 个账号，请先删除不再需要的账号`)
  }
  const account: PeerAccount = {
    ...emptyCard(),
    ...card,
    id: newId('pa'),
    status: 'pending',
    last_sync_at: '',
    last_error: '',
    fail_streak: 0,
    video_count: 0,
    new_count: 0,
    created_at: nowText(),
  }
  await dbPut('peer_accounts', account)
  return { existed: false, id: account.id }
}

export async function deletePeerAccount(id: string): Promise<{ ok: boolean }> {
  await dbDelete('peer_accounts', id)
  const works = await dbGetAll<PeerWork>('peer_works')
  const targets = works.filter((item) => item.account_id === id)
  for (const work of targets) {
    await dbDelete('peer_works', work.aweme_id)
    await dbDelete('peer_transcripts', work.aweme_id)
    const rewrites = (await dbGetAll<PeerRewrite>('peer_rewrites')).filter((item) => item.aweme_id === work.aweme_id)
    for (const rw of rewrites) await dbDelete('peer_rewrites', rw.id)
  }
  return { ok: true }
}

export async function markPeerAccountRead(accountId: string): Promise<{ ok: boolean }> {
  const account = await dbGet<PeerAccount>('peer_accounts', accountId)
  if (account && account.new_count) {
    await dbPut('peer_accounts', { ...normalizeAccountRecord(account), new_count: 0 })
  }
  const works = (await dbGetAll<PeerWork>('peer_works')).filter((item) => item.account_id === accountId && item.is_new)
  for (const work of works) await dbPut('peer_works', { ...work, is_new: false })
  return { ok: true }
}
