// 同行监控的纯函数：不碰网络、存储和界面，供界面、业务逻辑和单测共用。
// 从 mobile/src/core/peer.ts 移植，电脑版独立维护，不从 mobile/ 引用。
import type { ModelPricing } from './types'
import type {
  CatalogModelEntry,
  PeerSearchOptions,
  PeerSettings,
  PeerWork,
  PeerWorksQuery,
} from './peerTypes'

// 供应商数据接口路径；本地后端只放行这几条（白名单见 server/app/api/relay_proxy.py）。
export const DATA_WORKS_ENDPOINT = '/v1/data/douyin/account/works'
export const DATA_BATCH_WORKS_ENDPOINT = '/v1/data/douyin/accounts/works'
export const DATA_SEARCH_ENDPOINT = '/v1/data/douyin/search'
export const DATA_SEARCH_REALTIME_ENDPOINT = '/v1/data/douyin/search/realtime'
export const DATA_WORK_DETAIL_ENDPOINT = '/v1/data/douyin/work/detail'

// ---------- 基础格式化 ----------

export function toInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : 0
}

export function nowText(): string {
  const d = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function dateText(date: Date): string {
  const p = (x: number) => String(x).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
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

/** 供应商地址归一化：允许根地址或 OpenAI 风格的 /v1 地址。 */
export function normalizeBaseUrl(value: string): string {
  let base = String(value || '').trim().replace(/\/+$/, '')
  if (base.endsWith('/v1')) base = base.slice(0, -3).replace(/\/+$/, '')
  return base
}

// ---------- 抖音输入识别 ----------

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

// ---------- 作品列表 ----------

/** 作品列表排序/时间筛选/搜索。 */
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

// ---------- 对话模型 ----------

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

// ---------- 改写结果解析 ----------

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

/** 读取对话接口返回的第一个正文。 */
export function chatContent(payload: unknown): string {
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

// ---------- 供应商数据接口错误文案 ----------

const DATA_ERROR_TEXT: Record<string, string> = {
  invalid_request: '请求参数不合法，请检查输入',
  invalid_api_key: '供应商 API Key 无效，请到「设置 → 供应商与模型」检查',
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

/** 主进程经 IPC 抛回来的报错，前面会带一段「Error invoking remote method '…': Error: 」，界面上只显示真正的信息。 */
export function ipcErrorText(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error ?? '')).trim()
  return raw.replace(/^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/, '').trim() || raw
}

/** 同行监控请求本地后端失败时的提示：连不上本地服务给一句能看懂的话，其余（后端给出的原因）原样显示。 */
export function relayCallErrorText(error: unknown): string {
  const detail = ipcErrorText(error)
  if (/fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|ENOTFOUND|ETIMEDOUT/i.test(detail)) {
    return '无法连接本地服务，请确认服务已启动后重试'
  }
  return detail
}

// ---------- 搜爆款请求 ----------

/** 组装搜索请求：缓存档只传 keyword；实时档带 sort/days 并按白名单收敛参数。 */
export function buildSearchRequest(
  keyword: string,
  options: PeerSearchOptions = {},
): { path: string; payload: Record<string, unknown> } {
  const word = String(keyword || '').trim()
  if (options.mode === 'realtime') {
    const sort = options.sort === 'general' ? 'general' : 'like'
    const days = [0, 7, 30, 90].includes(Number(options.days)) ? Number(options.days) : 0
    return { path: DATA_SEARCH_REALTIME_ENDPOINT, payload: { keyword: word, sort, days } }
  }
  return { path: DATA_SEARCH_ENDPOINT, payload: { keyword: word } }
}

// ---------- AI 费用预估与实际用量 ----------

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

/** 目录单价（每千 token 价格）；没有动态价格时为 null。 */
export function price1kFor(pricing: ModelPricing | null | undefined): number | null {
  const tokenAmount = pricing && String(pricing.mode || '') === 'token' ? Number(pricing.amount) : NaN
  const rawPrice = Number(pricing?.price_1k ?? tokenAmount)
  return Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null
}

export function tokensCost(totalTokens: number, price1k: number | null): number | null {
  if (price1k === null) return null
  return Number(((totalTokens / 1000) * price1k).toFixed(4))
}

/** 估算 AI 校对/改写费用（按对话模型与目录 price_1k，往多估，实际以供应商账单为准）。 */
export function estimateChatCost(
  catalog: Record<string, CatalogModelEntry>,
  savedModelIds: string[],
  mode: 'proofread' | 'rewrite',
  text: string,
  count = 3,
): ChatCostEstimate {
  const model = pickEstimateChatModel(catalog, savedModelIds)
  const pricing: ModelPricing | null = model ? catalog[String(model).trim()]?.pricing ?? null : null
  const price1k = price1kFor(pricing)
  const textTokens = estimateTokensForText(text)
  const { input_tokens: inputTokens, output_tokens: outputTokens } = estimateChatTokens(mode, textTokens, count)
  return {
    model,
    price_1k: price1k,
    currency: pricing?.currency || 'CNY',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    estimated_cost: tokensCost(inputTokens + outputTokens, price1k),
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
export function chatUsageCostWith(usage: ChatUsage | null, pricing: ModelPricing | null): number | null {
  if (!usage) return null
  return tokensCost(usage.total_tokens, price1kFor(pricing))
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

// ---------- 每日自动同步 ----------

/** 是否该执行今天的自动同步：开关打开、供应商 Key 可用、有账号、已过 08:00 且今天还没跑过。 */
export function shouldRunDailySync(settings: PeerSettings, accountCount: number, relayReady: boolean, now: Date): boolean {
  if (!settings.auto_sync) return false
  if (!relayReady) return false
  if (accountCount <= 0) return false
  if (now.getHours() < 8) return false
  return settings.last_auto_sync_date !== dateText(now)
}
