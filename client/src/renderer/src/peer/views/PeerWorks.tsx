// 账号作品列表（右侧内容区）：排序、筛选、分页，点开作品进详情。
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { notifyPeerChanged, errorText, chargedSuffix, type PeerRoute } from '../peerUi'
import { usePeerSyncState } from '../usePeerSync'
import { PeerHeader } from '../components/PeerHeader'
import { Avatar } from '../components/Avatar'
import { EmptyState } from '../components/EmptyState'
import type { PeerAccount, PeerSortKey, PeerWork } from '../../../../shared/peerTypes'
import { formatCount, formatDuration, formatPublishTime, toInt } from '../../../../shared/peerPure'

export const SORT_OPTIONS: Array<{ value: PeerSortKey; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'digg', label: '点赞多' },
  { value: 'comment', label: '评论多' },
  { value: 'collect', label: '收藏多' },
  { value: 'share', label: '转发多' },
]

export const DAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '全部时间' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
]

export function PeerWorks({
  accountId,
  refreshToken = 0,
  onBack,
  onPush,
  onToast,
}: {
  accountId: string
  /** 外层要求重新读库时加一（例如详情弹窗里保存过文案）。 */
  refreshToken?: number
  onBack: () => void
  onPush: (route: PeerRoute) => void
  onToast: (message: string) => void
}) {
  const [account, setAccount] = useState<PeerAccount | null>(null)
  const [works, setWorks] = useState<PeerWork[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [sort, setSort] = useState<PeerSortKey>('default')
  const [days, setDays] = useState(0)
  const [q, setQ] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const size = 20
  // 同步按钮和同步状态由数据层统一管理：别的入口正在同步这个账号时这里也跟着变灰。
  const syncState = usePeerSyncState()
  const syncing = syncState.batch || syncState.accounts.includes(accountId)
  // 同步要等好几秒，期间用户可能切了排序/筛选；重新读列表时按最新的条件来，不能用点击时的那一份。
  const queryRef = useRef({ sort, days, q })
  queryRef.current = { sort, days, q }

  async function loadAccount() {
    try {
      const result = await peer.accounts()
      setAccount(result.items.find((item) => item.id === accountId) || null)
    } catch {
      // 账号信息仅用于顶部展示。
    }
  }

  async function fetchPage(nextPage: number, append: boolean) {
    try {
      const { sort: sortNow, days: daysNow, q: qNow } = queryRef.current
      const result = await peer.works(accountId, { sort: sortNow, order: 'desc', days: daysNow, q: qNow, page: nextPage, size })
      setWorks((current) => (append ? [...current, ...result.items] : result.items))
      setTotal(result.total)
      setPage(result.page)
    } catch (error) {
      onToast(`读取作品失败：${errorText(error)}`)
    }
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    void (async () => {
      if (alive) await loadAccount()
      try {
        await peer.markRead(accountId)
      } catch {
        // 已读标记失败不影响列表。
      }
      notifyPeerChanged()
      if (alive) {
        await fetchPage(1, false)
        setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [accountId, sort, days, q, refreshToken])

  async function loadMore() {
    setLoadingMore(true)
    try {
      await fetchPage(page + 1, true)
    } finally {
      setLoadingMore(false)
    }
  }

  async function syncNow() {
    try {
      const result = await peer.syncAccount(accountId)
      if (result.ok) onToast(`同步完成：共 ${result.total || 0} 条作品（新增 ${result.inserted || 0}）${chargedSuffix(result.charged_cents)}`)
      else onToast(`同步失败：${result.error || '请稍后重试'}`)
      await loadAccount()
      await fetchPage(1, false)
      notifyPeerChanged()
    } catch (error) {
      onToast(`同步失败：${errorText(error)}`)
    }
  }

  // 远端翻页：account/works 的 page（每页最多 50 条、每页各扣一次 ¥0.10）。
  async function loadRemotePage() {
    if (!account) return
    const nextPage = Math.max(1, toInt(account.synced_pages) || 1) + 1
    setLoadingMore(true)
    try {
      const result = await peer.syncAccount(accountId, nextPage)
      if (result.ok) {
        onToast(`第 ${nextPage} 页：新增 ${result.inserted || 0} 条作品${chargedSuffix(result.charged_cents)}`)
        await loadAccount()
        await fetchPage(1, false)
        notifyPeerChanged()
      } else {
        onToast(`加载更多失败：${result.error || '请稍后重试'}`)
      }
    } catch (error) {
      onToast(`加载更多失败：${errorText(error)}`)
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader
        title="账号作品"
        subtitle={account?.nickname || '查看作品与互动数据'}
        onBack={onBack}
        right={(
          <button className="m-head-btn text" onClick={() => void syncNow()} disabled={syncing}>
            <Icon name="sync" size={16} />
            {syncing ? '同步中' : '同步'}
          </button>
        )}
      />

      {account && (
        <div className="m-card p-account-summary">
          <Avatar url={account.avatar_url} name={account.nickname} size={48} />
          <div className="p-account-summary-text">
            <strong>{account.nickname || '未命名账号'}</strong>
            <span>
              {account.unique_id ? `@${account.unique_id}` : account.platform_uid ? `UID ${account.platform_uid}` : '—'}
              {' · '}粉丝 {formatCount(account.follower_count)}
              {' · '}作品 {account.video_count || 0}
              {(account.aweme_count || 0) > (account.video_count || 0) ? ` / 共 ${formatCount(account.aweme_count)}` : ''}
            </span>
            <span>上次同步 {account.last_sync_at || '—'}</span>
          </div>
        </div>
      )}

      <div className="p-search">
        <Icon name="search" size={16} />
        <input
          value={searchInput}
          placeholder="搜索作品文案"
          onChange={(event) => setSearchInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') setQ(searchInput.trim())
          }}
        />
        <button onClick={() => setQ(searchInput.trim())}>搜索</button>
      </div>

      <div className="p-pills">
        {SORT_OPTIONS.map((option) => (
          <button
            key={option.value}
            className={sort === option.value ? 'active' : ''}
            onClick={() => setSort(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="p-pills p-pills-sub">
        {DAY_OPTIONS.map((option) => (
          <button
            key={option.value}
            className={days === option.value ? 'active' : ''}
            onClick={() => setDays(option.value)}
          >
            {option.label}
          </button>
        ))}
        <span className="p-total">共 {total} 条</span>
      </div>

      {loading && <div className="p-loading">正在读取作品…</div>}
      {!loading && works.length === 0 && (
        <EmptyState
          icon="film"
          title="暂无作品"
          desc="点右上角「同步」拉取该账号最新作品（每次同步 ¥0.10/次，失败不扣费）。"
          actionLabel="立即同步"
          onAction={() => void syncNow()}
        />
      )}

      <div className="p-work-list">
        {works.map((work) => (
          <button
            key={work.aweme_id}
            className="p-work"
            onClick={() => onPush({ view: 'detail', accountId, awemeId: work.aweme_id })}
          >
            {work.cover_url ? (
              <img className="p-work-cover" loading="lazy" src={work.cover_url} alt="" />
            ) : (
              <span className="p-work-cover p-cover-empty"><Icon name="video" size={22} /></span>
            )}
            <span className="p-work-main">
              <span className="p-work-title">
                {work.is_new && <span className="p-badge new">新</span>}
                {work.desc_text || '（无标题）'}
              </span>
              <span className="p-work-meta">
                <span>{formatPublishTime(work.create_time)}</span>
                <span>{formatDuration(work.duration_ms)}</span>
                {work.transcript_status === 'done' && <span className="p-chip ok">已提取文案</span>}
              </span>
              <span className="p-work-stats">
                <span><em>赞</em>{formatCount(work.digg_count)}</span>
                <span><em>评</em>{formatCount(work.comment_count)}</span>
                <span><em>藏</em>{formatCount(work.collect_count)}</span>
                <span><em>转</em>{formatCount(work.share_count)}</span>
              </span>
            </span>
          </button>
        ))}
      </div>

      {works.length > 0 && works.length < total && (
        <button className="secondary p-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? '加载中…' : `加载更多（已显示 ${works.length}/${total}）`}
        </button>
      )}
      {works.length > 0 && works.length >= total && account && (account.aweme_count || 0) > (account.video_count || 0) && (
        <button className="secondary p-load-more" onClick={() => void loadRemotePage()} disabled={loadingMore || syncing}>
          {loadingMore
            ? '加载中…'
            : `加载更多作品（第 ${Math.max(1, toInt(account.synced_pages) || 1) + 1} 页 · ¥0.10/次）`}
        </button>
      )}
    </div>
  )
}
