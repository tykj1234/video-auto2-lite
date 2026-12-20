// 作品、文案、改写记录的读写，以及搜爆款。
import { dbGet, dbGetAll, dbPut } from '../db'
import { relayDataPost } from './peerRelay'
import type { PeerAccount, PeerRewrite, PeerSearchItem, PeerSearchMode, PeerSearchOptions, PeerSearchResult, PeerTranscript, PeerWorksQuery, PeerWork } from '../../../../shared/peerTypes'
import { buildSearchRequest, filterAndSortWorks, nowText, toInt } from '../../../../shared/peerPure'

export async function listPeerWorks(
  accountId: string,
  query: PeerWorksQuery = {},
): Promise<{ items: PeerWork[]; total: number; page: number; size: number }> {
  const all = (await dbGetAll<PeerWork>('peer_works')).filter((item) => item.account_id === accountId)
  const sorted = filterAndSortWorks(all, query)
  const page = Math.max(1, Math.trunc(Number(query.page) || 1))
  const size = Math.max(1, Math.min(200, Math.trunc(Number(query.size) || 20)))
  return {
    items: sorted.slice((page - 1) * size, page * size),
    total: sorted.length,
    page,
    size,
  }
}

export async function getPeerWorkDetail(awemeId: string): Promise<{ video: PeerWork; transcript: PeerTranscript | null; rewrites: PeerRewrite[] }> {
  const video = await dbGet<PeerWork>('peer_works', awemeId)
  if (!video) throw new Error('作品不存在或已被删除')
  const transcript = await dbGet<PeerTranscript>('peer_transcripts', awemeId)
  const rewrites = (await dbGetAll<PeerRewrite>('peer_rewrites'))
    .filter((item) => item.aweme_id === awemeId)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  return { video, transcript, rewrites }
}

export async function savePeerTranscript(awemeId: string, text: string): Promise<PeerTranscript> {
  const content = String(text || '').trim()
  if (!content) throw new Error('文案不能为空')
  const transcript: PeerTranscript = {
    aweme_id: awemeId,
    corrected_text: content,
    updated_at: nowText(),
  }
  await dbPut('peer_transcripts', transcript)
  const work = await dbGet<PeerWork>('peer_works', awemeId)
  if (work) await dbPut('peer_works', { ...work, transcript_status: 'done' })
  return transcript
}

/** 把链接解析出来的作品落库（已存在的监控作品补全空字段，不覆盖已有数据），供提取文案/改写复用。 */
export async function importPeerWork(work: PeerWork): Promise<PeerWork> {
  const awemeId = String(work.aweme_id || '').trim()
  if (!awemeId) throw new Error('未解析到作品 ID')
  const existing = await dbGet<PeerWork>('peer_works', awemeId)
  if (!existing) {
    const saved: PeerWork = { ...work, account_id: work.account_id || `link_${awemeId}` }
    await dbPut('peer_works', saved)
    return saved
  }
  const pageUrlRe = /^https:\/\/www\.douyin\.com\/video\/\d+$/
  const incomingVideoUrl = work.video_url && !pageUrlRe.test(work.video_url) ? work.video_url : ''
  const merged: PeerWork = {
    ...existing,
    account_nickname: work.account_nickname || existing.account_nickname,
    desc_text: work.desc_text || existing.desc_text,
    cover_url: work.cover_url || existing.cover_url,
    video_url: incomingVideoUrl || existing.video_url || work.video_url,
    duration_ms: work.duration_ms || existing.duration_ms,
    create_time: work.create_time || existing.create_time,
    digg_count: work.digg_count || existing.digg_count,
    comment_count: work.comment_count || existing.comment_count,
    collect_count: work.collect_count || existing.collect_count,
    share_count: work.share_count || existing.share_count,
    is_image: work.is_image || existing.is_image,
  }
  await dbPut('peer_works', merged)
  return merged
}

// ---------- 搜爆款 ----------

export async function searchPeerHot(keyword: string, options: PeerSearchOptions = {}): Promise<PeerSearchResult> {
  const word = String(keyword || '').trim()
  if (!word) throw new Error('请输入搜索关键词')
  const mode: PeerSearchMode = options.mode === 'realtime' ? 'realtime' : 'cache'
  const { path, payload } = buildSearchRequest(word, options)
  const data = await relayDataPost(path, payload)
  const rawItems = Array.isArray(data.items) ? data.items : []
  const items: PeerSearchItem[] = []
  const syncedAt = nowText()
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const awemeId = String(record.aweme_id || '').trim()
    if (!awemeId) continue
    const item: PeerSearchItem = {
      aweme_id: awemeId,
      title: String(record.title || record.desc_text || '').trim(),
      desc_text: String(record.desc_text || record.title || '').trim(),
      cover_url: String(record.cover_url || ''),
      video_url: String(record.video_url || `https://www.douyin.com/video/${awemeId}`),
      author_uid: String(record.author_uid || ''),
      author_nickname: String(record.author_nickname || ''),
      author_avatar: String(record.author_avatar || ''),
      follower_count: toInt(record.follower_count),
      digg_count: toInt(record.digg_count),
      comment_count: toInt(record.comment_count),
      collect_count: toInt(record.collect_count),
      share_count: toInt(record.share_count),
      play_count: toInt(record.play_count),
      duration_ms: toInt(record.duration_ms),
      create_time: toInt(record.publish_time ?? record.create_time),
      is_image: toInt(record.is_image) === 1,
    }
    items.push(item)
    // 搜到的作品落库一份（不覆盖已监控账号的作品），详情页才能继续改写/制作视频。
    // 落库失败不影响本次搜索结果展示，只是这条作品的详情页暂时打不开。
    const existing = await dbGet<PeerWork>('peer_works', awemeId)
    if (!existing) {
      try {
        await dbPut('peer_works', {
          aweme_id: awemeId,
          account_id: `hot_${item.author_uid || 'unknown'}`,
          account_nickname: item.author_nickname,
          desc_text: item.desc_text,
          cover_url: item.cover_url,
          video_url: item.video_url,
          duration_ms: item.duration_ms,
          create_time: item.create_time,
          digg_count: item.digg_count,
          comment_count: item.comment_count,
          collect_count: item.collect_count,
          share_count: item.share_count,
          is_image: item.is_image,
          is_new: false,
          transcript_status: 'none',
          synced_at: syncedAt,
        })
      } catch {
        // 本地数据库写不进去时忽略，界面照常显示搜索结果。
      }
    }
  }
  return {
    items,
    billed: data.billed === true,
    mode,
    has_more: data.has_more === true,
    cursor: String(data.cursor || ''),
    charged_cents: toInt(data.charged_cents),
  }
}

// ---------- 统计 ----------

export async function peerStats(): Promise<{ accounts: number; works: number; new_works: number }> {
  const accounts = await dbGetAll<PeerAccount>('peer_accounts')
  const ids = new Set(accounts.map((item) => item.id))
  const works = (await dbGetAll<PeerWork>('peer_works')).filter((item) => ids.has(item.account_id))
  return {
    accounts: accounts.length,
    works: works.length,
    new_works: works.filter((item) => item.is_new).length,
  }
}
