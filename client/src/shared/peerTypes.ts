// 同行监控的数据类型：电脑版独立维护，不从 mobile/ 引用。
import type { ModelInfo, ModelPricing } from './types'

/** 供应商模型目录里的一条（/v1/models 全量模型，含对话模型）。 */
export interface CatalogModelEntry {
  id?: string
  is_video?: boolean
  display_name?: string
  status?: string
  pricing?: ModelPricing | null
  capabilities?: Record<string, unknown> | null
  stats?: ModelInfo['stats']
  official_model?: string
  official_tier?: string
  official?: boolean
  recommended?: boolean
  recommend_rank?: number | null
  category?: string
  price_source?: string
  video_api_style?: string
  submit_path?: string
  tags?: string[]
}

/** 本地后端转发供应商请求的结果：上游报错时 status 仍是 200，真实状态码在 body.status 里。 */
export interface RelayProxyResult {
  status: number
  body: unknown
}

export interface RelayCatalog {
  base_url: string
  has_api_key: boolean
  models: Record<string, CatalogModelEntry>
}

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
  /** 解析来源：本机解析抖音分享页（local）或供应商作品详情接口（api），界面据此提示。 */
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
