// 同行监控核心（移动端独立实现）：走供应商数据接口 /v1/data/douyin/*（Bearer 供应商 Key，按次计费）
// + IndexedDB 本地存储 + 复用当前启用供应商的对话模型做 AI 改写。
import { dbDelete, dbGet, dbGetAll, dbPut } from './db'
import { httpRequest } from './http'
import { getActiveProvider } from './providers'
import { modelsForBase, pricingForModel } from './catalog'
import type { CatalogModelEntry } from './models'
import { fetchModels, normalizeBaseUrl } from './relayClient'
import { localAsrApi } from './localTranscribe'

const DATA_WORKS_ENDPOINT = '/v1/data/douyin/account/works'
const DATA_BATCH_WORKS_ENDPOINT = '/v1/data/douyin/accounts/works'
const DATA_SEARCH_ENDPOINT = '/v1/data/douyin/search'
const DATA_SEARCH_REALTIME_ENDPOINT = '/v1/data/douyin/search/realtime'
const DATA_WORK_DETAIL_ENDPOINT = '/v1/data/douyin/work/detail'
const SETTINGS_KEY = 'video2:peer:settings:v1'
export const PEER_MAX_ACCOUNTS = 50
export const PEER_PAGE_SIZE = 50

export interface PeerSettings {
  /** 每日 08:00 自动同步全部监控账号（默认关闭，开启会产生少量供应商数据接口费用）。 */
  auto_sync: boolean
  /** 最近一次自动同步的日期（YYYY-MM-DD），用于当天只跑一次/补跑判断。 */
  last_auto_sync_date: string
}

export interface PeerCard {
  sec_uid: string
  platform_uid: string
  unique_id: string
  short_id: string
  nickname: string
  avatar_url: string
  follower_count: number
  aweme_count: number
  signature: string
}

export type PeerAccountStatus = 'pending' | 'syncing' | 'ok' | 'failed' | 'risk_paused'

export interface PeerAccount extends PeerCard {
  id: string
  status: PeerAccountStatus
  last_sync_at: string
  last_error: string
  fail_streak: number
  video_count: number
  new_count: number
  created_at: string
  /** 已拉取到第几页（account/works 的 page，逐页加载用）。 */
  synced_pages?: number
}

export interface PeerWork {
  aweme_id: string
  account_id: string
  account_nickname: string
  desc_text: string
  cover_url: string
  video_url: string
  duration_ms: number
  create_time: number
  digg_count: number
  comment_count: number
  collect_count: number
  share_count: number
  is_image: boolean
  is_new: boolean
  transcript_status: 'none' | 'done'
  synced_at: string
}

export interface PeerSearchItem {
  aweme_id: string
  title: string
  desc_text: string
  cover_url: string
  video_url: string
  author_uid: string
  author_nickname: string
  author_avatar: string
  follower_count: number
  digg_count: number
  comment_count: number
  collect_count: number
  share_count: number
  play_count: number
  duration_ms: number
  create_time: number
  is_image: boolean
}

export type PeerSearchMode = 'cache' | 'realtime'

export interface PeerSearchOptions {
  mode?: PeerSearchMode
  /** 实时搜索排序：like=最多点赞，general=综合。 */
  sort?: 'like' | 'general'
  /** 实时搜索发布时间范围：0 不限 / 7 / 30 / 90 天。 */
  days?: number
}

export interface PeerSearchResult {
  items: PeerSearchItem[]
  billed: boolean
  mode: PeerSearchMode
  has_more: boolean
  cursor: string
  charged_cents: number
}

export interface PeerTranscript {
  aweme_id: string
  corrected_text: string
  updated_at: string
}

export interface PeerRewrite {
  id: string
  aweme_id: string
  angle: string
  content: string
  created_at: string
}

export type PeerSortKey = 'default' | 'digg' | 'comment' | 'collect' | 'share'

export interface PeerWorksQuery {
  sort?: PeerSortKey
  order?: 'asc' | 'desc'
  days?: number
  q?: string
  page?: number
  size?: number
}

export interface PeerResolveResult {
  kind: string
  card: PeerCard
  source_video_id: string
  exists: boolean
  account_id: string
  /** 通过视频链接解析时带回的来源作品（用于界面展示）。 */
  work?: PeerWork | null
  /** 供应商接口解析失败后改走本机解析抖音页面时标记，界面据此提示。 */
  resolved_by?: 'api' | 'local'
}

export interface PeerSyncResult {
  ok: boolean
  account_id: string
  total?: number
  inserted?: number
  updated?: number
  page?: number
  charged_cents?: number
  error?: string
}

export interface PeerSyncProgress {
  total: number
  done: number
  ok: number
  failed: number
  batch_index: number
  batch_total: number
}

export interface PeerSyncAllResult {
  accounts_total: number
  ok_count: number
  fail_count: number
  errors: string[]
  charged_cents: number
}

export interface PeerApi {
  settings(): Promise<PeerSettings>
  saveSettings(patch: Partial<PeerSettings>): Promise<PeerSettings>
  resolve(link: string): Promise<PeerResolveResult>
  accounts(): Promise<{ items: PeerAccount[]; max_accounts: number; relay_ready: boolean }>
  addAccount(card: PeerCard): Promise<{ existed: boolean; id: string }>
  deleteAccount(id: string): Promise<{ ok: boolean }>
  syncAccount(id: string, page?: number): Promise<PeerSyncResult>
  syncAll(onProgress?: (progress: PeerSyncProgress) => void): Promise<PeerSyncAllResult>
  works(accountId: string, query?: PeerWorksQuery): Promise<{ items: PeerWork[]; total: number; page: number; size: number }>
  markRead(accountId: string): Promise<{ ok: boolean }>
  detail(awemeId: string): Promise<{ video: PeerWork; transcript: PeerTranscript | null; rewrites: PeerRewrite[] }>
  saveTranscript(awemeId: string, text: string): Promise<PeerTranscript>
  importWork(work: PeerWork): Promise<PeerWork>
  proofread(text: string): Promise<{ text: string; model: string; usage: ChatUsage | null; cost: number | null }>
  rewrite(awemeId: string, options?: { count?: number }): Promise<{ items: PeerRewrite[]; model: string; usage: ChatUsage | null; cost: number | null }>
  search(keyword: string, options?: PeerSearchOptions): Promise<PeerSearchResult>
  stats(): Promise<{ accounts: number; works: number; new_works: number }>
  checkDailySync(): Promise<{ ran: boolean; ok_count?: number; fail_count?: number; reason?: string }>
}

// ---------- 纯工具函数（供界面与单测共用） ----------

export function toInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : 0
}

export function nowText(): string {
  const d = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function formatCount(value: number): string {
  const n = Number(value || 0)
  if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, '')}亿`
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万`
  return String(n)
}

export function formatPublishTime(seconds: number): string {
  if (!seconds) return '—'
  const d = new Date(Number(seconds) * 1000)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function formatDuration(ms: number): string {
  const s = Math.round(Number(ms || 0) / 1000)
  if (!s) return '—'
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 兼容旧版发布时间字符串（如 2026-12-18 12:30:00）。 */
export function parsePublishTime(value: unknown): number {
  const text = String(value ?? '').trim()
  const m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/)
  if (!m) return 0
  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] || 0),
    Number(m[5] || 0),
    Number(m[6] || 0),
  )
  return Math.floor(date.getTime() / 1000)
}

export function extractUrl(text: string): string {
  const m = String(text || '').match(/https?:\/\/[^\s，。、「」『』【】<>"']+/i)
  return m ? m[0].replace(/[.,);]+$/, '') : ''
}

export type DouyinInputKind = 'unique_id' | 'platform_uid' | 'video' | 'user' | 'short' | 'unknown'

export interface ParsedDouyinInput {
  kind: DouyinInputKind
  videoId: string
  uniqueId: string
  url: string
}

const VIDEO_ID_RE = /\/(?:video|note|slides)\/(\d{10,25})/
const QUERY_ID_RE = /[?&](?:modal_id|aweme_id|vid)=(\d{10,25})/
const SHARE_VIDEO_RE = /\/share\/video\/(\d{10,25})/
const USER_RE = /\/user\/([A-Za-z0-9_-]{10,})/

/** 识别输入：抖音号 / 平台数字用户ID / 分享短链 / 视频链接 / 主页链接。 */
export function parseDouyinInput(text: string): ParsedDouyinInput {
  const raw = String(text || '').trim()
  const url = extractUrl(raw)
  if (!url) {
    const plain = raw.replace(/^@+/, '').trim()
    if (/^[A-Za-z0-9_.-]{2,40}$/.test(plain) && !/^\d+$/.test(plain)) {
      return { kind: 'unique_id', videoId: '', uniqueId: plain, url: '' }
    }
    if (/^\d{5,25}$/.test(plain)) {
      return { kind: 'platform_uid', videoId: '', uniqueId: plain, url: '' }
    }
    return { kind: 'unknown', videoId: '', uniqueId: '', url: '' }
  }
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    host = ''
  }
  const videoMatch = url.match(VIDEO_ID_RE) || url.match(QUERY_ID_RE) || raw.match(SHARE_VIDEO_RE)
  if (videoMatch) {
    return { kind: 'video', videoId: videoMatch[1], uniqueId: '', url }
  }
  const userMatch = url.match(USER_RE)
  if (userMatch) {
    return { kind: 'user', videoId: '', uniqueId: '', url }
  }
  if (host.includes('v.douyin.com')) {
    return { kind: 'short', videoId: '', uniqueId: '', url }
  }
  return { kind: 'unknown', videoId: '', uniqueId: '', url }
}

/** 作品列表排序/时间筛选/搜索（纯函数，方便单测）。 */
export function filterAndSortWorks(
  works: PeerWork[],
  query: PeerWorksQuery = {},
  nowSec: number = Math.floor(Date.now() / 1000),
): PeerWork[] {
  const sort = query.sort || 'default'
  const order = query.order || 'desc'
  const days = Number(query.days || 0)
  const keyword = String(query.q || '').trim().toLowerCase()
  const filtered = works.filter((item) => {
    if (days > 0) {
      if (!item.create_time) return false
      if (nowSec - item.create_time > days * 86400) return false
    }
    if (keyword) {
      const hay = `${item.desc_text || ''} ${item.account_nickname || ''}`.toLowerCase()
      if (!hay.includes(keyword)) return false
    }
    return true
  })
  const fieldOf = (item: PeerWork): number => {
    if (sort === 'digg') return item.digg_count || 0
    if (sort === 'comment') return item.comment_count || 0
    if (sort === 'collect') return item.collect_count || 0
    if (sort === 'share') return item.share_count || 0
    return item.create_time || 0
  }
  const dir = order === 'asc' ? 1 : -1
  return [...filtered].sort((a, b) => {
    const diff = fieldOf(a) - fieldOf(b)
    if (diff !== 0) return diff * dir
    return (b.create_time || 0) - (a.create_time || 0)
  })
}

export interface ChatModelCandidate {
  id: string
  is_video?: boolean
  recommended?: boolean
  recommend_rank?: number | null
}

const CHAT_HINT_RE = /deepseek|qwen|gpt-|gpt\d|glm|chat|flash|plus|pro|lite|claude|gemini|doubao/i
const NON_CHAT_RE = /video|sora|veo|kling|wan\d|wan-|seedance|image|dall|flux|tts|audio|speech|embed|rerank|whisper|vision-ocr/i

/** 从供应商模型里挑一个对话模型（优先推荐的、名字像 chat 的，排除视频/图像/音频模型）。 */
export function pickChatModel(models: ChatModelCandidate[]): string {
  const scored = models
    .filter((item) => item && item.id && !item.is_video && !NON_CHAT_RE.test(item.id))
    .map((item) => {
      let score = 0
      if (CHAT_HINT_RE.test(item.id)) score += 10
      if (item.recommended) score += 5
      if (typeof item.recommend_rank === 'number') score += Math.max(0, 5 - item.recommend_rank)
      return { id: item.id, score }
    })
    .sort((a, b) => b.score - a.score)
  return scored[0]?.id || ''
}

/** 解析模型返回的改写结果：优先 JSON 数组，其次编号列表，最后整段兜底。 */
export function parseRewriteResponse(raw: string, count = 3): Array<{ angle: string; content: string }> {
  const limit = Math.max(1, Math.min(5, Math.trunc(count || 3)))
  let text = String(raw || '').trim()
  if (!text) return []
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()

  const pushItem = (out: Array<{ angle: string; content: string }>, angle: unknown, content: unknown) => {
    const c = String(content ?? '').trim()
    if (!c) return
    out.push({ angle: String(angle ?? '').trim() || '改写', content: c })
  }

  const tryArray = (value: unknown): Array<{ angle: string; content: string }> => {
    const out: Array<{ angle: string; content: string }> = []
    if (!Array.isArray(value)) return out
    for (const entry of value) {
      if (typeof entry === 'string') {
        pushItem(out, '改写', entry)
      } else if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        pushItem(out, record.angle ?? record.title ?? record.style ?? '改写', record.content ?? record.text ?? record.copy ?? '')
      }
    }
    return out
  }

  // 1) 直接 JSON 或从文字里截取 JSON 数组
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start >= 0 && end > start) {
    try {
      const parsed = tryArray(JSON.parse(text.slice(start, end + 1)))
      if (parsed.length) return parsed.slice(0, limit)
    } catch {
      // 继续尝试其它格式。
    }
  }
  try {
    const payload = JSON.parse(text) as Record<string, unknown>
    const list = payload && typeof payload === 'object'
      ? (payload.items ?? payload.variants ?? payload.rewrites ?? payload.data)
      : null
    const parsed = tryArray(list)
    if (parsed.length) return parsed.slice(0, limit)
  } catch {
    // 非 JSON，走文本解析。
  }

  // 2) 编号/项目符号分段
  const blocks = text
    .split(/\n(?=\s*(?:\d+\s*[.、)）]|[-*]\s+|(?:版本|文案|改写)\s*\d))/)
    .map((item) => item.trim())
    .filter(Boolean)
  const out: Array<{ angle: string; content: string }> = []
  for (const block of blocks) {
    let body = block.replace(/^\s*(?:\d+\s*[.、)）]|[-*])\s*/, '').trim()
    if (!body) continue
    let angle = ''
    const angleMatch = body.match(/^[【\[]([^】\]]{1,20})[】\]]\s*[:：]?\s*/)
    if (angleMatch) {
      angle = angleMatch[1].trim()
      body = body.slice(angleMatch[0].length).trim()
    } else {
      const prefix = body.match(/^(?:角度|风格|方向)\s*[:：]\s*([^\n]{1,20})[\n:：]\s*/)
      if (prefix) {
        angle = prefix[1].trim()
        body = body.slice(prefix[0].length).trim()
      } else {
        // 「痛点开场：正文」「老板口吻: 正文」这类短标签前缀。
        const label = body.match(/^([\u4e00-\u9fa5A-Za-z0-9]{2,6})\s*[:：]\s*(\S[\s\S]*)$/)
        if (label && label[2].trim().length >= 4) {
          angle = label[1].trim()
          body = label[2].trim()
        }
      }
    }
    if (body.length >= 4) pushItem(out, angle, body)
  }
  if (out.length) return out.slice(0, limit)

  // 3) 整段兜底
  return [{ angle: '改写', content: text.slice(0, 3000) }]
}

// ---------- 设置存储 ----------

function defaultSettings(): PeerSettings {
  return { auto_sync: false, last_auto_sync_date: '' }
}

function dateText(date: Date): string {
  const p = (x: number) => String(x).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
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

// ---------- 供应商数据接口（/v1/data/douyin/*，Bearer 供应商 Key） ----------

const DATA_ERROR_TEXT: Record<string, string> = {
  invalid_request: '请求参数不合法，请检查输入',
  invalid_api_key: '供应商 API Key 无效，请到「我的 → 供应商与模型」检查',
  insufficient_quota: '供应商余额不足，请到供应商充值后再试',
  balance_below_minimum: '供应商余额低于起扣线，请充值后再试',
  key_spend_limit: '当前供应商 Key 额度已用尽，请调整额度或更换 Key',
  tenant_suspended: '供应商租户已停用，请联系管理员',
  key_disabled: '供应商 API Key 已被禁用，请更换 Key',
  key_pending: '供应商 API Key 待审核，请先在供应商后台批准',
  model_not_allowed: '当前供应商 Key 未开通该数据接口权限',
  data_not_found: '未收录该账号或作品（本次未扣费），请确认抖音号是否正确或换一个账号',
  upstream_unavailable: '上游数据暂不可用（本次未扣费），请稍后再试',
  pricing_unavailable: '该数据接口未配置价格，请联系管理员',
  rate_limit_exceeded: '请求过于频繁，请稍后再试',
  concurrency_limit_exceeded: '并发请求过多，请稍后再试',
  not_found: '供应商未提供该数据接口（可能尚未上线）',
}

/** 按错误 code 映射中文提示（批量 results[].error.code 也复用）。 */
export function dataErrorText(code: string): string {
  return DATA_ERROR_TEXT[String(code || '').trim()] || ''
}

/** 实扣分数转展示文案：10 → ¥0.10。 */
export function formatChargedCents(cents: unknown): string {
  const n = Number(cents)
  if (!Number.isFinite(n) || n <= 0) return ''
  return `¥${(n / 100).toFixed(2)}`
}

export function relayDataError(status: number, code: string): string {
  const hint = DATA_ERROR_TEXT[code]
  if (hint) return hint
  if (status === 401) return DATA_ERROR_TEXT.invalid_api_key
  if (status === 402) return '供应商余额不足或 Key 额度用尽，请到供应商充值/调整'
  if (status === 429) return '请求过于频繁，请稍后再试'
  if (status >= 500) return `上游数据暂不可用（本次未扣费），请稍后再试（HTTP ${status}）`
  return `数据接口请求失败（HTTP ${status}${code ? `，${code}` : ''}）`
}

async function relayDataPost(path: string, payload: Record<string, unknown>, timeoutMs = 30000): Promise<Record<string, unknown>> {
  const provider = getActiveProvider()
  if (!provider || !provider.api_key) {
    throw new Error('请先在「我的 → 供应商与模型」配置供应商和 API Key（数据接口与 AI 改写共用同一个供应商 Key）')
  }
  const base = normalizeBaseUrl(provider.base_url)
  let response
  try {
    response = await httpRequest({
      url: `${base}${path}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.api_key}`,
      },
      body: payload,
      timeoutMs,
    })
  } catch (error) {
    throw new Error(`供应商连接失败：${error instanceof Error ? error.message : String(error)}`)
  }
  let parsed: Record<string, unknown> = {}
  try {
    const json = JSON.parse(response.text)
    if (json && typeof json === 'object' && !Array.isArray(json)) parsed = json as Record<string, unknown>
  } catch {
    if (response.status >= 400) throw new Error(`供应商返回异常（HTTP ${response.status}）`)
    throw new Error('供应商返回了非 JSON 内容')
  }
  if (response.status >= 400 || (parsed.error && typeof parsed.error === 'object')) {
    const err = (parsed.error && typeof parsed.error === 'object' ? parsed.error : {}) as Record<string, unknown>
    const code = String(err.code || parsed.code || '').trim()
    throw new Error(relayDataError(response.status, code))
  }
  return parsed
}

// ---------- 账号 / 作品字段映射 ----------

function emptyCard(): PeerCard {
  return {
    sec_uid: '', platform_uid: '', unique_id: '', short_id: '',
    nickname: '', avatar_url: '', follower_count: 0, aweme_count: 0, signature: '',
  }
}

function cardFromAuthor(raw: Record<string, unknown>): PeerCard {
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

function normalizeAccountRecord(raw: PeerAccount): PeerAccount {
  const legacy = raw as PeerAccount & { redfox_uid?: string }
  return {
    ...raw,
    platform_uid: String(raw.platform_uid || legacy.redfox_uid || ''),
  }
}

async function followShortLink(url: string): Promise<string> {
  try {
    const response = await httpRequest({ url, method: 'GET', timeoutMs: 12000 })
    if (response.finalUrl && response.finalUrl !== url) return response.finalUrl
    const location = response.headers.location
    if (location) return location
    return response.finalUrl || url
  } catch {
    return url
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

// ---------- 账号管理 ----------

function newId(prefix: string): string {
  const bytes = new Uint8Array(6)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  return `${prefix}_${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

export async function listPeerAccounts(): Promise<{ items: PeerAccount[]; max_accounts: number; relay_ready: boolean }> {
  const items = (await dbGetAll<PeerAccount>('peer_accounts')).map(normalizeAccountRecord)
  items.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  const provider = getActiveProvider()
  return {
    items,
    max_accounts: PEER_MAX_ACCOUNTS,
    relay_ready: Boolean(provider && provider.api_key),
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

const BATCH_MAX_ACCOUNTS = 20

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
      data = await relayDataPost(DATA_BATCH_WORKS_ENDPOINT, { accounts: inputs, max: PEER_PAGE_SIZE }, 150000)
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

export async function markPeerAccountRead(accountId: string): Promise<{ ok: boolean }> {
  const account = await dbGet<PeerAccount>('peer_accounts', accountId)
  if (account && account.new_count) {
    await dbPut('peer_accounts', { ...normalizeAccountRecord(account), new_count: 0 })
  }
  const works = (await dbGetAll<PeerWork>('peer_works')).filter((item) => item.account_id === accountId && item.is_new)
  for (const work of works) await dbPut('peer_works', { ...work, is_new: false })
  return { ok: true }
}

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

// ---------- 搜爆款（/v1/data/douyin/search 缓存档 / /v1/data/douyin/search/realtime 实时档） ----------

/** 组装搜索请求：缓存档只传 keyword；实时档带 sort/days 并按白名单收敛参数。 */
export function buildSearchRequest(keyword: string, options: PeerSearchOptions = {}): { path: string; payload: Record<string, unknown> } {
  const word = String(keyword || '').trim()
  if (options.mode === 'realtime') {
    const sort = options.sort === 'general' ? 'general' : 'like'
    const days = [0, 7, 30, 90].includes(Number(options.days)) ? Number(options.days) : 0
    return { path: DATA_SEARCH_REALTIME_ENDPOINT, payload: { keyword: word, sort, days } }
  }
  return { path: DATA_SEARCH_ENDPOINT, payload: { keyword: word } }
}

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
    const existing = await dbGet<PeerWork>('peer_works', awemeId)
    if (!existing) {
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

// ---------- AI 改写（走当前启用供应商的对话模型） ----------

function chatContent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as Record<string, unknown>).choices
  if (!Array.isArray(choices) || !choices.length) return ''
  const first = choices[0] as Record<string, unknown>
  const message = (first?.message || {}) as Record<string, unknown>
  const content = message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') return String((part as Record<string, unknown>).text || '')
        return ''
      })
      .join('')
  }
  return ''
}

async function resolveChatModel(base: string, key: string, fallbackIds: string[]): Promise<string> {
  try {
    const result = await fetchModels(base, key)
    const picked = pickChatModel(result.models)
    if (picked) return picked
  } catch {
    // 拉模型列表失败时用供应商已保存的模型兜底。
  }
  return pickChatModel(fallbackIds.map((id) => ({ id })))
}

/** 粗估文本 token 数（中文约 0.75 token/字，其他字符约 0.35）。 */
export function estimateTokensForText(text: string): number {
  const value = String(text || '')
  if (!value) return 0
  let cjk = 0
  let other = 0
  for (const ch of value) {
    if (/[\u4e00-\u9fff]/.test(ch)) cjk += 1
    else other += 1
  }
  return Math.max(1, Math.ceil(cjk * 0.75 + other * 0.35))
}

export interface ChatCostEstimate {
  model: string
  price_1k: number | null
  currency: string
  input_tokens: number
  output_tokens: number
  estimated_cost: number | null
}

/**
 * 估算用对话模型：优先从目录缓存（/v1/models 全量模型，含对话模型）里挑；
 * 供应商 model_ids 只保存视频模型，所以缓存为空时才回退到已保存模型。
 */
export function pickEstimateChatModel(
  catalog: Record<string, CatalogModelEntry>,
  savedIds: string[] = [],
): string {
  const entries = Object.values(catalog || {}).filter((item) => item && item.id)
  if (entries.length) {
    const picked = pickChatModel(
      entries.map((item) => ({
        id: String(item.id || ''),
        is_video: Boolean(item.is_video),
        recommended: Boolean(item.recommended),
        recommend_rank: item.recommend_rank ?? null,
      })),
    )
    if (picked) return picked
  }
  return pickChatModel((savedIds || []).map((id) => ({ id })))
}

/**
 * 往多估的 token 估算（只增不减）：系统提示词/包装按 220 tokens，
 * 输出留约 20% 余量；改写额外预留 600 推理 tokens，避免实际账单高于预估。
 */
export function estimateChatTokens(
  mode: 'proofread' | 'rewrite',
  textTokens: number,
  count = 3,
): { input_tokens: number; output_tokens: number } {
  const tokens = Math.max(0, Math.trunc(Number(textTokens) || 0))
  const inputTokens = tokens + 220
  const times = Math.max(1, Math.min(3, Math.trunc(Number(count) || 3)))
  const outputTokens = mode === 'rewrite'
    ? Math.ceil(Math.max(160, Math.min(800, tokens + 80)) * 1.2) * times + 600
    : Math.max(60, Math.ceil(tokens * 1.2))
  return { input_tokens: inputTokens, output_tokens: outputTokens }
}

/** 估算 AI 校对/改写费用（按当前启用供应商的对话模型与目录 price_1k，往多估，实际以供应商账单为准）。 */
export function estimatePeerChatCost(mode: 'proofread' | 'rewrite', text: string, count = 3): ChatCostEstimate {
  const provider = getActiveProvider()
  const base = provider ? normalizeBaseUrl(provider.base_url) : ''
  const catalog = base ? modelsForBase(base) : {}
  const model = pickEstimateChatModel(catalog, provider?.model_ids || [])
  const pricing = model ? pricingForModel(model, base) : null
  const tokenAmount = pricing && String(pricing.mode || '') === 'token' ? Number(pricing.amount) : NaN
  const rawPrice = Number(pricing?.price_1k ?? tokenAmount)
  const price1k = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null
  const textTokens = estimateTokensForText(text)
  const { input_tokens: inputTokens, output_tokens: outputTokens } = estimateChatTokens(mode, textTokens, count)
  const estimated = price1k === null
    ? null
    : Number((((inputTokens + outputTokens) / 1000) * price1k).toFixed(4))
  return {
    model,
    price_1k: price1k,
    currency: pricing?.currency || 'CNY',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    estimated_cost: estimated,
  }
}

export interface ChatUsage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  reasoning_tokens?: number
}

/** 读取上游对话接口返回的 usage（真实 token 消耗）。 */
export function chatUsage(payload: unknown): ChatUsage | null {
  if (!payload || typeof payload !== 'object') return null
  const raw = (payload as Record<string, unknown>).usage
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const prompt = Math.max(0, Math.trunc(Number(rec.prompt_tokens ?? 0) || 0))
  const completion = Math.max(0, Math.trunc(Number(rec.completion_tokens ?? 0) || 0))
  const total = Math.max(0, Math.trunc(Number(rec.total_tokens ?? (prompt + completion)) || 0))
  if (!prompt && !completion && !total) return null
  const details = rec.completion_tokens_details
  const reasoning = details && typeof details === 'object'
    ? Math.max(0, Math.trunc(Number((details as Record<string, unknown>).reasoning_tokens ?? 0) || 0))
    : 0
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total || prompt + completion,
    ...(reasoning > 0 ? { reasoning_tokens: reasoning } : {}),
  }
}

/** 按目录单价把上游返回的真实 tokens 折算成金额。 */
export function chatUsageCost(usage: ChatUsage | null, model: string, base = ''): number | null {
  if (!usage) return null
  const pricing = model ? pricingForModel(model, base) : null
  const tokenAmount = pricing && String(pricing.mode || '') === 'token' ? Number(pricing.amount) : NaN
  const rawPrice = Number(pricing?.price_1k ?? tokenAmount)
  const price1k = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null
  if (price1k === null) return null
  return Number(((usage.total_tokens / 1000) * price1k).toFixed(4))
}

/** 上游当场返回的本次实际消耗文案（金额以供应商账单为准）。 */
export function formatChatUsage(usage: ChatUsage | null, cost: number | null): string {
  if (!usage) return ''
  const costText = cost === null ? '' : `，约 ${formatChatCostAmount(cost)}`
  return `本次 ${usage.total_tokens} tokens${costText}，以供应商账单为准`
}

/** 按钮下方动态说明：展示上游返回的本次实际 tokens 与金额。 */
export function formatChatUsageLine(usage: ChatUsage | null, cost: number | null, model = ''): string {
  if (!usage) return ''
  const costText = cost === null ? '' : `，约 ${formatChatCostAmount(cost)}`
  const modelText = model ? `，${model}` : ''
  return `本次实际：${usage.total_tokens} tokens${costText}${modelText}，以供应商账单为准`
}

/** 金额短格式：小于 0.01 元显示 4 位小数，否则 2 位。 */
export function formatChatCostAmount(cost: number): string {
  const value = Number(cost || 0)
  return value >= 0.01 ? `¥${value.toFixed(2)}` : `¥${value.toFixed(4)}`
}

/** 费用预估展示文案。 */
export function formatChatCostEstimate(est: ChatCostEstimate): string {
  if (est.estimated_cost === null) {
    if (!est.model) return '未找到可用对话模型，请先配置供应商对话模型'
    return '费用按 token 计费，实际以供应商账单为准'
  }
  const costText = formatChatCostAmount(est.estimated_cost)
  return `预计约 ${costText}（${est.model}，约 ${est.input_tokens + est.output_tokens} tokens，实际以供应商账单为准）`
}

/** 清理 AI 校对返回：去掉 Markdown 代码块、常见前缀和包裹引号。 */
export function cleanProofreadContent(raw: string): string {
  let text = String(raw || '').trim()
  text = text.replace(/^```(?:text|markdown|md)?\s*/i, '').replace(/```$/, '').trim()
  text = text.replace(/^(校对后的文案|校对结果|校对后文案|校对后|文案)[:：]\s*/, '').trim()
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith('“') && text.endsWith('”'))
  ) {
    text = text.slice(1, -1).trim()
  }
  return text
}

/** 用当前供应商对话模型校对语音识别文案（修同音字/错别字/标点，不改写风格、不扩写）。 */
export async function proofreadPeerText(text: string): Promise<{ text: string; model: string; usage: ChatUsage | null; cost: number | null }> {
  const source = String(text || '').trim()
  if (!source) throw new Error('请先提取或填写文案，再点 AI 校对')
  const provider = getActiveProvider()
  if (!provider || !provider.api_key) {
    throw new Error('请先在「我的 → 供应商与模型」配置供应商和 API Key')
  }
  const base = normalizeBaseUrl(provider.base_url)
  const key = String(provider.api_key || '').trim()
  const model = await resolveChatModel(base, key, provider.model_ids || [])
  if (!model) {
    throw new Error('当前供应商没有可用的对话模型，请在「我的 → 供应商与模型」勾选对话模型（如 deepseek / qwen / gpt）')
  }
  const system = [
    '你是短视频口播文案校对助手。',
    '用户给的是语音识别得到的口播文案，可能存在同音字、错别字、漏字、重复词和标点缺失。',
    '请在尽量保留原意、原句式和口语风格的前提下修正：1) 同音字和错别字；2) 补齐标点与断句；3) 去掉无意义的重复语气词（如嗯嗯、啊啊）；4) 不要扩写、不要改成书面语、不要添加原文没有的信息。',
    '只输出校对后的纯文本，不要输出解释、编号或 Markdown 代码块。',
  ].join('\n')
  const user = `需要校对的文案：\n${source}`

  let response
  try {
    response = await httpRequest({
      url: `${base}/v1/chat/completions`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
        stream: false,
      },
      timeoutMs: 60000,
    })
  } catch (error) {
    throw new Error(`AI 校对请求失败：${error instanceof Error ? error.message : String(error)}`)
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('供应商 API Key 无效或未授权，请检查「我的 → 供应商与模型」')
  }
  if (response.status >= 400) {
    let detail = response.text.slice(0, 200)
    try {
      const payload = JSON.parse(response.text) as Record<string, unknown>
      const err = payload.error as Record<string, unknown> | undefined
      detail = String(err?.message || payload.message || detail)
    } catch {
      // 保留原文截断。
    }
    throw new Error(`AI 校对失败（HTTP ${response.status}）：${detail}`)
  }

  let payload: unknown
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new Error('供应商返回的不是合法 JSON')
  }
  const corrected = cleanProofreadContent(chatContent(payload))
  if (!corrected) throw new Error('AI 未返回校对内容，请重试')
  const usage = chatUsage(payload)
  return { text: corrected, model, usage, cost: chatUsageCost(usage, model, base) }
}

const REWRITE_ANGLES = ['痛点开场', '场景故事', '对比测评', '悬念提问', '数据实锤', '老板口吻']

export async function rewritePeerWork(
  awemeId: string,
  options: { count?: number } = {},
): Promise<{ items: PeerRewrite[]; model: string; usage: ChatUsage | null; cost: number | null }> {
  const count = Math.max(1, Math.min(3, Math.trunc(Number(options.count) || 3)))
  const work = await dbGet<PeerWork>('peer_works', awemeId)
  if (!work) throw new Error('作品不存在或已被删除')
  const transcript = await dbGet<PeerTranscript>('peer_transcripts', awemeId)
  const sourceText = String(transcript?.corrected_text || work.desc_text || '').trim()
  if (!sourceText) throw new Error('请先提取或填写文案，再点 AI 改写')

  const provider = getActiveProvider()
  if (!provider || !provider.api_key) {
    throw new Error('请先在「我的 → 供应商与模型」配置供应商和 API Key')
  }
  const base = normalizeBaseUrl(provider.base_url)
  const key = String(provider.api_key || '').trim()
  const model = await resolveChatModel(base, key, provider.model_ids || [])
  if (!model) {
    throw new Error('当前供应商没有可用的对话模型，请在「我的 → 供应商与模型」勾选对话模型（如 deepseek / qwen / gpt）')
  }

  const system = [
    '你是短视频爆款文案改写专家。',
    `请基于给定原文案生成 ${count} 条改写版本：保留核心信息与卖点，口语化、有开头钩子、节奏紧凑，每条 80-300 字。`,
    `每条使用不同角度，可从这些角度里选：${REWRITE_ANGLES.join('、')}。`,
    '必须严格输出 JSON 数组，格式：[{"angle":"角度","content":"文案"}]，不要输出任何解释或 Markdown 代码块。',
  ].join('\n')
  const user = `原文案：\n${sourceText}\n\n请生成 ${count} 条改写。`

  let response
  try {
    response = await httpRequest({
      url: `${base}/v1/chat/completions`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.85,
        stream: false,
      },
      timeoutMs: 90000,
    })
  } catch (error) {
    throw new Error(`AI 改写请求失败：${error instanceof Error ? error.message : String(error)}`)
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('供应商 API Key 无效或未授权，请检查「我的 → 供应商与模型」')
  }
  if (response.status >= 400) {
    let detail = response.text.slice(0, 200)
    try {
      const payload = JSON.parse(response.text) as Record<string, unknown>
      const err = payload.error as Record<string, unknown> | undefined
      detail = String(err?.message || payload.message || detail)
    } catch {
      // 保留原文截断。
    }
    throw new Error(`AI 改写失败（HTTP ${response.status}）：${detail}`)
  }

  let payload: unknown
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new Error('供应商返回的不是合法 JSON')
  }
  const content = chatContent(payload)
  const parsed = parseRewriteResponse(content, count)
  if (!parsed.length) throw new Error('AI 未返回改写内容，请重试')

  const createdAt = nowText()
  const items: PeerRewrite[] = []
  for (const entry of parsed) {
    const rewrite: PeerRewrite = {
      id: newId('rw'),
      aweme_id: awemeId,
      angle: entry.angle || '改写',
      content: entry.content,
      created_at: createdAt,
    }
    await dbPut('peer_rewrites', rewrite)
    items.push(rewrite)
  }
  const usage = chatUsage(payload)
  return { items, model, usage, cost: chatUsageCost(usage, model, base) }
}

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

// ---------- 每日 08:00 自动同步（默认关闭，开启会产生少量供应商数据接口费用） ----------

/** 是否该执行今天的自动同步：开关打开、供应商 Key 可用、有账号、已过 08:00 且今天还没跑过。 */
export function shouldRunDailySync(settings: PeerSettings, accountCount: number, relayReady: boolean, now: Date): boolean {
  if (!settings.auto_sync) return false
  if (!relayReady) return false
  if (accountCount <= 0) return false
  if (now.getHours() < 8) return false
  return settings.last_auto_sync_date !== dateText(now)
}

let dailySyncRunning = false

/** 补跑逻辑：App 在 08:00 后首次打开/回到前台时执行一次，当天只跑一次。 */
export async function checkDailyPeerSync(): Promise<{ ran: boolean; ok_count?: number; fail_count?: number; reason?: string }> {
  if (dailySyncRunning) return { ran: false, reason: 'busy' }
  const settings = loadPeerSettings()
  const accounts = await dbGetAll<PeerAccount>('peer_accounts')
  const provider = getActiveProvider()
  const now = new Date()
  if (!shouldRunDailySync(settings, accounts.length, Boolean(provider && provider.api_key), now)) return { ran: false }
  dailySyncRunning = true
  // 先记日期再同步：避免同步中途被杀进程后反复触发重复扣费。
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
  } finally {
    dailySyncRunning = false
  }
}

let dailySchedulerStarted = false

/** 启动每日自动同步调度：每 60 秒检查一次，回前台时也检查（补跑当天一次）。 */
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
