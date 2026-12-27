// 同行监控移动端页面：总览 / 添加对标 / 监控账号 / 账号作品 / 作品详情 / 搜爆款 / 监控设置。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './icons'
import type { PeerView, SubRoute } from './routes'
import {
  estimatePeerChatCost,
  formatChargedCents,
  formatChatCostAmount,
  formatChatCostEstimate,
  formatChatUsage,
  formatChatUsageLine,
  formatCount,
  formatDuration,
  formatPublishTime,
  toInt,
  type ChatUsage,
  type PeerAccount,
  type PeerAccountStatus,
  type PeerResolveResult,
  type PeerRewrite,
  type PeerSearchItem,
  type PeerSearchMode,
  type PeerSortKey,
  type PeerSyncProgress,
  type PeerTranscript,
  type PeerWork,
} from './core/peer'
import {
  appendWorkDesc,
  formatBytes,
  localErrorHint,
  localProgressText,
  localResultSummary,
  type LocalModelStatus,
  type LocalProgress,
} from './core/localTranscribe'
import { withKeepAlive } from './core/keepAlive'
import { refVideoIssue, type PendingReferenceVideo } from '../../client/src/shared/refVideo'
import { MobileOptionPicker } from '../../client/src/renderer/src/pages/OptionPicker'

interface PeerMonitorProps {
  view: PeerView
  accountId?: string
  awemeId?: string
  onBack: () => void
  onPush: (route: SubRoute) => void
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
}

const STATUS_TEXT: Record<PeerAccountStatus, string> = {
  pending: '待同步',
  syncing: '同步中',
  ok: '正常',
  failed: '失败',
  risk_paused: '已暂停',
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 实扣金额后缀：10 分 → 「，扣费 ¥0.10」；没有扣费信息时为空。 */
function chargedSuffix(cents?: number): string {
  const text = formatChargedCents(cents)
  return text ? `，扣费 ${text}` : ''
}

async function copyText(text: string): Promise<boolean> {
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

function PeerHeader({
  title,
  subtitle,
  onBack,
  right,
}: {
  title: string
  subtitle?: string
  onBack: () => void
  right?: ReactNode
}) {
  return (
    <header className="m-subhead">
      <button className="m-back" onClick={onBack} aria-label="返回">
        <Icon name="back" size={22} />
      </button>
      <div className="m-subhead-text">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {right ? <div className="m-subhead-right">{right}</div> : null}
    </header>
  )
}

function Avatar({ url, name, size = 44 }: { url?: string; name?: string; size?: number }) {
  const [broken, setBroken] = useState(false)
  const label = String(name || '抖').trim().slice(0, 1) || '抖'
  if (!url || broken) {
    return (
      <span className="p-avatar p-avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.4 }}>
        {label}
      </span>
    )
  }
  return (
    <img
      className="p-avatar"
      style={{ width: size, height: size }}
      src={url}
      alt=""
      onError={() => setBroken(true)}
    />
  )
}

function StatusBadge({ status }: { status: PeerAccountStatus }) {
  return <span className={`p-badge ${status}`}>{STATUS_TEXT[status] || status}</span>
}

function EmptyState({
  icon,
  title,
  desc,
  actionLabel,
  onAction,
}: {
  icon: string
  title: string
  desc: string
  actionLabel?: string
  onAction?: () => void
}) {
  return (
    <div className="p-empty">
      <span className="p-empty-icon"><Icon name={icon} size={28} /></span>
      <strong>{title}</strong>
      <p>{desc}</p>
      {actionLabel && onAction && (
        <button className="primary p-empty-btn" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  )
}

function AccountCard({
  account,
  busy,
  onOpen,
  onSync,
  onDelete,
  confirmDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  account: PeerAccount
  busy: boolean
  onOpen: () => void
  onSync: () => void
  onDelete?: () => void
  confirmDelete?: boolean
  onConfirmDelete?: () => void
  onCancelDelete?: () => void
}) {
  return (
    <div className="p-acc">
      <button className="p-acc-main" onClick={onOpen}>
        <Avatar url={account.avatar_url} name={account.nickname} size={46} />
        <span className="p-acc-info">
          <span className="p-acc-name">
            {account.nickname || '未命名账号'}
            {account.new_count > 0 && <span className="p-badge new">新 {account.new_count}</span>}
          </span>
          <span className="p-acc-meta">
            {account.unique_id ? `@${account.unique_id}` : account.platform_uid ? `UID ${account.platform_uid}` : '—'}
            {' · '}粉丝 {formatCount(account.follower_count)}
            {' · '}作品 {account.video_count || 0}
            {(account.aweme_count || 0) > (account.video_count || 0) ? ` / 共 ${formatCount(account.aweme_count)}` : ''}
          </span>
          <span className="p-acc-meta">
            <StatusBadge status={account.status} />
            <span className="p-acc-time">上次同步 {account.last_sync_at || '—'}</span>
          </span>
          {account.last_error && <span className="p-acc-error">{account.last_error.slice(0, 80)}</span>}
        </span>
      </button>
      <div className="p-acc-ops">
        {confirmDelete ? (
          <>
            <button className="p-op danger" onClick={onConfirmDelete}>确认删除</button>
            <button className="p-op" onClick={onCancelDelete}>取消</button>
          </>
        ) : (
          <>
            <button className="p-op" onClick={onSync} disabled={busy || account.status === 'syncing'}>
              <Icon name="sync" size={14} />
              {busy || account.status === 'syncing' ? '同步中' : '同步'}
            </button>
            <button className="p-op" onClick={onOpen}>作品</button>
            {onDelete && (
              <button className="p-op danger" onClick={onDelete}>
                <Icon name="trash" size={14} />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// ---------- 总览 ----------

function PeerHome({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: SubRoute) => void
  onToast: (message: string) => void
}) {
  const [accounts, setAccounts] = useState<PeerAccount[]>([])
  const [maxAccounts, setMaxAccounts] = useState(50)
  const [relayReady, setRelayReady] = useState(true)
  const [loading, setLoading] = useState(true)
  const [syncingId, setSyncingId] = useState('')

  async function load() {
    try {
      const result = await window.video2.peer.accounts()
      setAccounts(result.items)
      setMaxAccounts(result.max_accounts)
      setRelayReady(result.relay_ready)
    } catch (error) {
      onToast(`读取监控账号失败：${errorText(error)}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    const onSynced = () => void load()
    window.addEventListener('video2:peer-synced', onSynced)
    return () => window.removeEventListener('video2:peer-synced', onSynced)
  }, [])

  async function syncOne(id: string) {
    setSyncingId(id)
    try {
      const result = await withKeepAlive('peer-sync', '正在同步同行作品…', () => window.video2.peer.syncAccount(id))
      if (result.ok) onToast(`同步完成：共 ${result.total || 0} 条作品${chargedSuffix(result.charged_cents)}`)
      else onToast(`同步失败：${result.error || '请稍后重试'}`)
      await load()
    } catch (error) {
      onToast(`同步失败：${errorText(error)}`)
    } finally {
      setSyncingId('')
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader
        title="同行监控"
        subtitle="监控同行爆款作品，提取文案一键改写"
        onBack={onBack}
        right={(
          <button className="m-head-btn" onClick={() => onPush({ name: 'peer', view: 'settings' })} aria-label="监控设置">
            <Icon name="settings" size={20} />
          </button>
        )}
      />

      {!relayReady && (
        <div className="p-banner">
          <div>
            <strong>未配置供应商</strong>
            <p>同行监控通过供应商数据接口获取作品数据（按次计费），请先配置供应商与 API Key。</p>
          </div>
          <button className="primary" onClick={() => onPush({ name: 'settings' })}>去配置</button>
        </div>
      )}

      <div className="p-quick">
        <button className="p-quick-main" onClick={() => onPush({ name: 'peer', view: 'add' })}>
          <span className="p-quick-icon"><Icon name="plus" size={22} /></span>
          <span className="p-quick-text">
            <strong>添加对标</strong>
            <small>粘贴抖音视频链接/口令，或输入抖音号</small>
          </span>
          <Icon name="chevron" size={18} className="p-quick-arrow" />
        </button>
        <div className="p-quick-row">
          <button onClick={() => onPush({ name: 'peer', view: 'accounts' })}>
            <Icon name="users" size={18} />
            <span>监控账号</span>
            <em>{accounts.length}/{maxAccounts}</em>
          </button>
          <button onClick={() => onPush({ name: 'peer', view: 'search' })}>
            <Icon name="search" size={18} />
            <span>搜爆款</span>
            <em>按关键词</em>
          </button>
        </div>
      </div>

      <div className="p-section-head">
        <h2>监控账号</h2>
        {accounts.length > 0 && (
          <button className="m-link" onClick={() => onPush({ name: 'peer', view: 'accounts' })}>管理全部</button>
        )}
      </div>

      {loading && accounts.length === 0 && <div className="p-loading">正在读取监控账号…</div>}
      {!loading && accounts.length === 0 && (
        <EmptyState
          icon="radar"
          title="还没有监控账号"
          desc="添加一个对标账号，自动同步最近作品，查看点赞、评论、收藏、转发数据。"
          actionLabel="添加对标账号"
          onAction={() => onPush({ name: 'peer', view: 'add' })}
        />
      )}
      <div className="p-acc-list">
        {accounts.slice(0, 5).map((account) => (
          <AccountCard
            key={account.id}
            account={account}
            busy={syncingId === account.id}
            onOpen={() => onPush({ name: 'peer', view: 'works', accountId: account.id })}
            onSync={() => void syncOne(account.id)}
          />
        ))}
      </div>
    </div>
  )
}

// ---------- 添加对标 ----------

function PeerAdd({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: SubRoute) => void
  onToast: (message: string) => void
}) {
  const [input, setInput] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolved, setResolved] = useState<PeerResolveResult | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [showHelp, setShowHelp] = useState(false)

  async function pasteFromClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText()
        if (text && text.trim()) {
          setInput(text.trim())
          onToast('已粘贴剪贴板内容')
          return
        }
        onToast('剪贴板为空，请先在抖音复制分享链接')
        return
      }
    } catch {
      // 无剪贴板权限时提示手动粘贴。
    }
    onToast('无法读取剪贴板，请长按输入框手动粘贴')
  }

  async function resolve() {
    const link = input.trim()
    if (!link) {
      setError('请先粘贴抖音链接或输入抖音号')
      return
    }
    setResolving(true)
    setError('')
    setResolved(null)
    try {
      const result = await window.video2.peer.resolve(link)
      setResolved(result)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setResolving(false)
    }
  }

  async function add() {
    if (!resolved) return
    if (resolved.exists && resolved.account_id) {
      onPush({ name: 'peer', view: 'works', accountId: resolved.account_id })
      return
    }
    setAdding(true)
    setError('')
    try {
      const added = await window.video2.peer.addAccount(resolved.card)
      onToast(added.existed ? '该账号已在监控中，正在打开…' : '已添加，正在同步作品…')
      if (!added.existed) {
        const sync = await window.video2.peer.syncAccount(added.id)
        if (sync.ok) onToast(`同步完成：共 ${sync.total || 0} 条作品${chargedSuffix(sync.charged_cents)}`)
        else onToast(`账号已添加，同步失败：${sync.error || '请稍后手动同步'}`)
      }
      onPush({ name: 'peer', view: 'works', accountId: added.id })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setAdding(false)
    }
  }

  const card = resolved?.card

  return (
    <div className="m-page m-peer">
      <PeerHeader title="添加对标" subtitle="粘贴抖音视频链接/口令，或输入抖音号 / 平台数字用户 ID" onBack={onBack} />

      <div className="m-card p-form">
        <label className="p-label">视频分享链接 / 分享口令 / 抖音号 / 平台用户ID</label>
        <div className="p-input-wrap">
          <textarea
            rows={4}
            value={input}
            placeholder="例如：https://v.douyin.com/xxxx/ 或 https://www.douyin.com/video/7412345678901234567 或 cctvnews"
            onChange={(event) => setInput(event.target.value)}
          />
          <button className="p-paste-btn" onClick={() => void pasteFromClipboard()}>
            <Icon name="copy" size={14} />
            一键粘贴
          </button>
        </div>
        <button className="m-link p-help-toggle" onClick={() => setShowHelp((value) => !value)}>
          如何获取账号链接 / 抖音号？
        </button>
        {showHelp && (
          <div className="p-help">
            <p>方式一（推荐）：打开抖音找到对标账号的视频 → 分享 → 复制链接 → 回来点「一键粘贴」→「解析对标账号」。</p>
            <p>方式二：进入对标账号主页，头像下方「抖音号」复制或记下来，直接输入（不带 @）。</p>
            <p>说明：作品详情接口覆盖有限，若提示「该作品暂未收录」，改用抖音号添加即可（未收录不扣费）。</p>
          </div>
        )}
        <button className="primary p-full-btn" onClick={() => void resolve()} disabled={resolving}>
          {resolving ? '解析中…' : '解析对标账号'}
        </button>
        {error && <div className="p-error">{error}</div>}
      </div>

      {card && (
        <div className="m-card p-resolved">
          <div className="p-resolved-head">
            <Avatar url={card.avatar_url} name={card.nickname} size={54} />
            <div className="p-resolved-text">
              <strong>{card.nickname || '未命名账号'}</strong>
              <span>{card.unique_id ? `抖音号 ${card.unique_id}` : card.platform_uid ? `UID ${card.platform_uid}` : '—'}</span>
            </div>
          </div>
          <div className="p-resolved-stats">
            <div><strong>{formatCount(card.follower_count)}</strong><span>粉丝</span></div>
            {card.platform_uid && <div><strong>{card.platform_uid}</strong><span>平台用户ID</span></div>}
            <div>
              <strong>
                {resolved?.kind === 'video' ? '视频链接' : resolved?.kind === 'platform_uid' ? '用户ID' : '抖音号'}
              </strong>
              <span>解析方式</span>
            </div>
          </div>
          {resolved?.work?.desc_text && (
            <p className="p-signature">来源作品：{resolved.work.desc_text.slice(0, 80)}</p>
          )}
          {card.signature && <p className="p-signature">{card.signature}</p>}
          <button className="primary p-full-btn" onClick={() => void add()} disabled={adding}>
            {resolved?.exists
              ? '已在监控，去查看作品'
              : adding ? '正在添加并同步作品…' : '添加账号'}
          </button>
          <p className="p-hint">每次同步作品 ¥0.10/次（失败不扣费），单账号每次拉取最近 50 条作品；作品更多的可在作品页逐页加载（每页各 ¥0.10）。</p>
        </div>
      )}
    </div>
  )
}

// ---------- 监控账号管理 ----------

function PeerAccounts({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: SubRoute) => void
  onToast: (message: string) => void
}) {
  const [accounts, setAccounts] = useState<PeerAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [syncingId, setSyncingId] = useState('')
  const [syncingAll, setSyncingAll] = useState(false)
  const [progress, setProgress] = useState<PeerSyncProgress | null>(null)
  const [confirmId, setConfirmId] = useState('')

  async function load() {
    try {
      const result = await window.video2.peer.accounts()
      setAccounts(result.items)
    } catch (error) {
      onToast(`读取监控账号失败：${errorText(error)}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function syncOne(id: string) {
    setSyncingId(id)
    try {
      const result = await withKeepAlive('peer-sync', '正在同步同行作品…', () => window.video2.peer.syncAccount(id))
      if (result.ok) onToast(`同步完成：共 ${result.total || 0} 条作品（新增 ${result.inserted || 0}）${chargedSuffix(result.charged_cents)}`)
      else onToast(`同步失败：${result.error || '请稍后重试'}`)
      await load()
    } catch (error) {
      onToast(`同步失败：${errorText(error)}`)
    } finally {
      setSyncingId('')
    }
  }

  async function syncAll() {
    if (!accounts.length) return
    setSyncingAll(true)
    setProgress(null)
    try {
      const result = await withKeepAlive('peer-sync', '正在批量同步同行作品…', () => window.video2.peer.syncAll((next) => setProgress(next)))
      const charged = formatChargedCents(result.charged_cents)
      onToast(`批量同步完成：成功 ${result.ok_count} 个，失败 ${result.fail_count} 个${charged ? `，扣费 ${charged}` : ''}`)
      await load()
    } catch (error) {
      onToast(`全部同步失败：${errorText(error)}`)
    } finally {
      setSyncingAll(false)
      setProgress(null)
    }
  }

  async function remove(id: string) {
    try {
      await window.video2.peer.deleteAccount(id)
      setConfirmId('')
      onToast('已删除监控账号及其作品')
      await load()
    } catch (error) {
      onToast(`删除失败：${errorText(error)}`)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader
        title="监控账号"
        subtitle="管理已监控的对标账号，按需同步作品"
        onBack={onBack}
        right={(
          <button className="m-head-btn text" onClick={() => void syncAll()} disabled={syncingAll || !accounts.length}>
            <Icon name="sync" size={16} />
            {syncingAll ? '同步中' : '全部同步'}
          </button>
        )}
      />
      <div className="p-tip">每次同步 ¥0.10/次；点「全部同步」会走批量接口（每批最多 20 个账号），按成功账号数计费，失败账号不扣费，可稍后单独重试。</div>
      {progress && (
        <div className="m-card p-progress">
          <div className="p-progress-head">
            <span>正在批量同步第 {progress.batch_index}/{progress.batch_total} 批</span>
            <span>成功 {progress.ok} · 失败 {progress.failed}</span>
          </div>
          <div className="p-progress-bar">
            <span style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <p className="p-hint">已处理 {progress.done}/{progress.total}，按成功账号数扣费（¥0.10/成功账号），失败账号单独重试不会重复扣已成功的账号。</p>
        </div>
      )}
      {loading && <div className="p-loading">正在读取监控账号…</div>}
      {!loading && accounts.length === 0 && (
        <EmptyState
          icon="users"
          title="还没有监控账号"
          desc="先添加一个对标账号，之后可以在这里统一同步或删除。"
          actionLabel="添加对标账号"
          onAction={() => onPush({ name: 'peer', view: 'add' })}
        />
      )}
      <div className="p-acc-list">
        {accounts.map((account) => (
          <AccountCard
            key={account.id}
            account={account}
            busy={syncingId === account.id}
            onOpen={() => onPush({ name: 'peer', view: 'works', accountId: account.id })}
            onSync={() => void syncOne(account.id)}
            onDelete={() => setConfirmId(account.id)}
            confirmDelete={confirmId === account.id}
            onConfirmDelete={() => void remove(account.id)}
            onCancelDelete={() => setConfirmId('')}
          />
        ))}
      </div>
    </div>
  )
}

// ---------- 账号作品 ----------

const SORT_OPTIONS: Array<{ value: PeerSortKey; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'digg', label: '点赞多' },
  { value: 'comment', label: '评论多' },
  { value: 'collect', label: '收藏多' },
  { value: 'share', label: '转发多' },
]

const DAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '全部时间' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
]

function PeerWorks({
  accountId,
  onBack,
  onPush,
  onToast,
}: {
  accountId: string
  onBack: () => void
  onPush: (route: SubRoute) => void
  onToast: (message: string) => void
}) {
  const [account, setAccount] = useState<PeerAccount | null>(null)
  const [works, setWorks] = useState<PeerWork[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [sort, setSort] = useState<PeerSortKey>('default')
  const [days, setDays] = useState(0)
  const [q, setQ] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const size = 20

  async function loadAccount() {
    try {
      const result = await window.video2.peer.accounts()
      setAccount(result.items.find((item) => item.id === accountId) || null)
    } catch {
      // 账号信息仅用于顶部展示。
    }
  }

  async function fetchPage(nextPage: number, append: boolean) {
    try {
      const result = await window.video2.peer.works(accountId, { sort, order: 'desc', days, q, page: nextPage, size })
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
        await window.video2.peer.markRead(accountId)
      } catch {
        // 已读标记失败不影响列表。
      }
      if (alive) {
        await fetchPage(1, false)
        setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [accountId, sort, days, q])

  async function loadMore() {
    setLoadingMore(true)
    try {
      await fetchPage(page + 1, true)
    } finally {
      setLoadingMore(false)
    }
  }

  async function syncNow() {
    setSyncing(true)
    try {
      const result = await withKeepAlive('peer-sync', '正在同步同行作品…', () => window.video2.peer.syncAccount(accountId))
      if (result.ok) onToast(`同步完成：共 ${result.total || 0} 条作品（新增 ${result.inserted || 0}）${chargedSuffix(result.charged_cents)}`)
      else onToast(`同步失败：${result.error || '请稍后重试'}`)
      await loadAccount()
      await fetchPage(1, false)
    } catch (error) {
      onToast(`同步失败：${errorText(error)}`)
    } finally {
      setSyncing(false)
    }
  }

  // 远端翻页：account/works 的 page（每页最多 50 条、每页各扣一次 ¥0.10）。
  async function loadRemotePage() {
    if (!account) return
    const nextPage = Math.max(1, toInt(account.synced_pages) || 1) + 1
    setLoadingMore(true)
    try {
      const result = await window.video2.peer.syncAccount(accountId, nextPage)
      if (result.ok) {
        onToast(`第 ${nextPage} 页：新增 ${result.inserted || 0} 条作品${chargedSuffix(result.charged_cents)}`)
        await loadAccount()
        await fetchPage(1, false)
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
            onClick={() => onPush({ name: 'peer', view: 'detail', accountId, awemeId: work.aweme_id })}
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

// ---------- 作品详情 ----------

function PeerDetail({
  awemeId,
  onBack,
  onCreateWithText,
  onToast,
}: {
  awemeId: string
  onBack: () => void
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
}) {
  const [video, setVideo] = useState<PeerWork | null>(null)
  const [transcript, setTranscript] = useState<PeerTranscript | null>(null)
  const [rewrites, setRewrites] = useState<PeerRewrite[]>([])
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [proofreading, setProofreading] = useState(false)
  const [rewriting, setRewriting] = useState(false)
  const [proofreadActual, setProofreadActual] = useState<{ text: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rewriteActual, setRewriteActual] = useState<{ source: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rwCount, setRwCount] = useState(3)
  const [error, setError] = useState('')
  const [model, setModel] = useState<LocalModelStatus | null>(null)
  const [modelProgress, setModelProgress] = useState<LocalProgress | null>(null)
  const [downloadingModel, setDownloadingModel] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [transcribeProgress, setTranscribeProgress] = useState<LocalProgress | null>(null)
  const [localError, setLocalError] = useState('')
  const [localVideo, setLocalVideo] = useState<PendingReferenceVideo | null>(null)
  const [bringVideo, setBringVideo] = useState(false)
  const [preparingVideo, setPreparingVideo] = useState(false)
  const [videoProgress, setVideoProgress] = useState<LocalProgress | null>(null)
  const loadedRef = useRef(false)

  async function load(keepText = false) {
    try {
      const result = await window.video2.peer.detail(awemeId)
      setVideo(result.video)
      setTranscript(result.transcript)
      setRewrites(result.rewrites)
      if (!keepText && !loadedRef.current) {
        setText(result.transcript?.corrected_text || result.video.desc_text || '')
      }
      loadedRef.current = true
      setError('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(false)
  }, [awemeId])

  useEffect(() => {
    void (async () => {
      try {
        setModel(await window.video2.localAsr.status())
      } catch {
        // 读取本机模型状态失败时按未安装处理。
      }
    })()
  }, [])

  async function downloadModel(): Promise<boolean> {
    if (downloadingModel) return false
    setDownloadingModel(true)
    setLocalError('')
    setModelProgress(null)
    try {
      const status = await window.video2.localAsr.downloadModel(undefined, (next) => setModelProgress(next))
      setModel(status)
      return true
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载离线语音包失败：${hint}`)
      return false
    } finally {
      setDownloadingModel(false)
      setModelProgress(null)
    }
  }

  async function extractLocal() {
    if (!video || transcribing || downloadingModel) return
    if (video.is_image) {
      onToast('图文作品没有音轨，可直接用作品描述作为文案')
      return
    }
    if (!model?.installed) {
      const ready = await downloadModel()
      if (!ready) return
    }
    setTranscribing(true)
    setLocalError('')
    setTranscribeProgress(null)
    try {
      const result = await window.video2.localAsr.transcribe(video.video_url, awemeId, (next) => setTranscribeProgress(next))
      const textValue = String(result.text || '').trim()
      setText(textValue)
      if (result.video_path) {
        setLocalVideo({
          path: String(result.video_path),
          filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
          durationSec: Number(result.video_duration_sec || 0),
          size: Number(result.video_bytes || 0),
          width: Number(result.video_width || 0),
          height: Number(result.video_height || 0),
        })
      }
      // 识别完自动落库，避免用户忘记保存。
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, textValue)
        setTranscript(saved)
        setVideo((current) => (current ? { ...current, transcript_status: 'done' } : current))
      } catch {
        // 自动保存失败不影响展示，用户可手动点保存。
      }
      onToast(localResultSummary(result))
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(hint)
    } finally {
      setTranscribing(false)
      setTranscribeProgress(null)
    }
  }

  function fillDesc() {
    const desc = video?.desc_text || ''
    const result = appendWorkDesc(text, desc)
    if (result.action === 'empty') {
      onToast('这条作品没有作品描述')
      return
    }
    if (result.action === 'skip') {
      onToast('作品描述已在文案中')
      return
    }
    setText(result.text)
    onToast(result.action === 'append' ? '已追加到文案末尾（未覆盖原文案）' : '已带入作品描述')
  }

  async function cancelLocal() {
    try {
      await window.video2.localAsr.cancel()
      onToast('正在取消本机转写…')
    } catch {
      // 忽略取消失败。
    }
  }

  async function saveText() {
    if (!text.trim()) {
      onToast('文案不能为空')
      return
    }
    setSaving(true)
    try {
      const saved = await window.video2.peer.saveTranscript(awemeId, text.trim())
      setTranscript(saved)
      setVideo((current) => (current ? { ...current, transcript_status: 'done' } : current))
      onToast('文案已保存')
    } catch (err) {
      onToast(`保存失败：${errorText(err)}`)
    } finally {
      setSaving(false)
    }
  }

  async function doCopy(content: string, label: string) {
    if (!content.trim()) {
      onToast('没有可复制的内容')
      return
    }
    const ok = await copyText(content)
    onToast(ok ? `${label}已复制` : '复制失败，请长按手动复制')
  }

  async function doProofread() {
    if (proofreading) return
    if (!text.trim()) {
      onToast('请先提取或填写文案，再点 AI 校对')
      return
    }
    setProofreading(true)
    setError('')
    try {
      const result = await withKeepAlive('peer-proofread', '正在 AI 校对文案…', () => window.video2.peer.proofread(text.trim()))
      const corrected = String(result.text || '').trim()
      setText(corrected)
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, corrected)
        setTranscript(saved)
        setVideo((current) => (current ? { ...current, transcript_status: 'done' } : current))
      } catch {
        // 自动保存失败不影响展示，用户可手动点保存。
      }
      setProofreadActual({ text: corrected, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`AI 校对完成（${result.model}${usageText ? `，${usageText}` : ''}），已自动保存`)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      setProofreading(false)
    }
  }

  async function doRewrite() {
    if (!text.trim()) {
      onToast('请先填写或提取文案，再点 AI 改写')
      return
    }
    setRewriting(true)
    setError('')
    const sourceText = text
    try {
      // 先把当前文案落库，避免改写基于旧文案。
      if (text.trim() !== (transcript?.corrected_text || '')) {
        await window.video2.peer.saveTranscript(awemeId, text.trim())
      }
      const result = await withKeepAlive('peer-rewrite', '正在 AI 改写文案…', () => window.video2.peer.rewrite(awemeId, { count: rwCount }))
      setRewriteActual({ source: sourceText, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`改写完成：${result.items.length} 条（${result.model}${usageText ? `，${usageText}` : ''}）`)
      await load(true)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      setRewriting(false)
    }
  }

  async function prepareVideoForCreate(workUrl: string, isImage: boolean): Promise<PendingReferenceVideo | null> {
    if (localVideo) {
      const issue = refVideoIssue(localVideo)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      return localVideo
    }
    if (!model?.supported || isImage) {
      onToast('当前环境暂不支持自动下载原视频，请在创作页手动上传参考视频')
      return null
    }
    setPreparingVideo(true)
    setLocalError('')
    setVideoProgress(null)
    try {
      const result = await window.video2.localAsr.downloadVideo(workUrl, awemeId, (next) => setVideoProgress(next))
      const prepared: PendingReferenceVideo = {
        path: String(result.video_path || ''),
        filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
        durationSec: Number(result.duration_sec || 0),
        size: Number(result.video_bytes || 0),
        width: Number(result.width || 0),
        height: Number(result.height || 0),
      }
      if (!prepared.path) throw new Error('原视频下载失败')
      const issue = refVideoIssue(prepared)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      setLocalVideo(prepared)
      return prepared
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载原视频失败：${hint}`)
      return null
    } finally {
      setPreparingVideo(false)
      setVideoProgress(null)
    }
  }

  async function makeVideo(content: string, saveFirst: boolean) {
    if (preparingVideo) return
    const value = content.trim()
    if (!value) {
      onToast('文案为空，无法带入创作页')
      return
    }
    if (saveFirst) {
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, value)
        setTranscript(saved)
      } catch {
        // 保存失败不阻断带入创作页。
      }
    }
    let referenceVideo: PendingReferenceVideo | undefined
    if (bringVideo && video && !video.is_image) {
      const prepared = await prepareVideoForCreate(video.video_url, video.is_image)
      if (!prepared) return
      referenceVideo = prepared
    }
    onCreateWithText(value, referenceVideo)
  }

  const hasText = Boolean(text.trim())
  const proofreadEstimate = hasText ? estimatePeerChatCost('proofread', text) : null
  const rewriteEstimate = hasText ? estimatePeerChatCost('rewrite', text, rwCount) : null
  const proofreadEstimateText = proofreadEstimate ? formatChatCostEstimate(proofreadEstimate) : ''
  const rewriteEstimateText = rewriteEstimate ? formatChatCostEstimate(rewriteEstimate) : ''
  const proofreadCostTag = proofreadEstimate && proofreadEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(proofreadEstimate.estimated_cost)}`
    : ''
  const rewriteCostTag = rewriteEstimate && rewriteEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(rewriteEstimate.estimated_cost)}`
    : ''
  const proofreadActualLine = proofreadActual && proofreadActual.text === text
    ? formatChatUsageLine(proofreadActual.usage, proofreadActual.cost, proofreadActual.model)
    : ''
  const rewriteActualLine = rewriteActual && rewriteActual.source === text
    ? formatChatUsageLine(rewriteActual.usage, rewriteActual.cost, rewriteActual.model)
    : ''

  if (loading) {
    return (
      <div className="m-page m-peer">
        <PeerHeader title="作品详情" subtitle="提取文案 · AI 改写 · 制作视频" onBack={onBack} />
        <div className="p-loading">正在读取作品详情…</div>
      </div>
    )
  }

  if (!video) {
    return (
      <div className="m-page m-peer">
        <PeerHeader title="作品详情" onBack={onBack} />
        <div className="p-error">{error || '作品不存在或已被删除'}</div>
      </div>
    )
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="作品详情" subtitle="提取文案 · AI 改写 · 制作视频" onBack={onBack} />

      {video.cover_url && (
        <div className="m-card p-cover-card">
          <img className="p-detail-cover" src={video.cover_url} alt="" />
        </div>
      )}

      <div className="m-card p-detail-info">
        <div className="p-detail-account">
          <strong>{video.account_nickname || '对标账号'}</strong>
          <span>{formatPublishTime(video.create_time)} · 时长 {formatDuration(video.duration_ms)}{video.is_image ? ' · 图文' : ''}</span>
        </div>
        <div className="p-stat-grid">
          <div><strong>{formatCount(video.digg_count)}</strong><span>点赞</span></div>
          <div><strong>{formatCount(video.comment_count)}</strong><span>评论</span></div>
          <div><strong>{formatCount(video.collect_count)}</strong><span>收藏</span></div>
          <div><strong>{formatCount(video.share_count)}</strong><span>转发</span></div>
        </div>
        <div className="p-detail-ops">
          <button className="secondary" onClick={() => void doCopy(video.video_url, '作品链接')}>
            <Icon name="link" size={15} />复制链接
          </button>
          <button className="secondary" onClick={() => void window.video2.app.openExternal(video.video_url)}>
            <Icon name="external" size={15} />看原视频
          </button>
        </div>
      </div>

      <div className="m-card p-detail-block">
        <div className="p-block-head">
          <strong>标题 / 作品文案</strong>
        </div>
        <p className="p-desc-text">{video.desc_text || '（作品没有文字描述）'}</p>
      </div>

      <div className="m-card p-detail-block">
        <textarea
          className="p-textarea"
          rows={6}
          value={text}
          placeholder="点下方「本机提取文案」自动识别口播，或粘贴/带入作品描述作为改写基础"
          onChange={(event) => setText(event.target.value)}
        />
        <p className="p-hint">
          本机离线转写：视频在本机下载、抽音频、本地识别，不上传到供应商、不扣数据接口费用；识别后可先点「AI 校对」修正同音字和标点，再 AI 改写。
        </p>

        {model && !model.supported && (
          <p className="p-hint">本机离线转写仅在安卓 App 可用；当前环境可手动粘贴或带入作品描述作为文案。</p>
        )}

        {model?.supported && !model.installed && (
          <div className="p-model-box">
            <div className="p-model-info">
              <strong>首次使用需先下载离线语音包（约 240MB）</strong>
              <span>点下方「本机提取文案」会自动下载语音包（含运行库合计约 300MB），下载完成后自动开始识别口播文案；一次下载长期可用，视频与音频只在本机处理，不上传、不扣接口费。</span>
            </div>
            {downloadingModel && (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{modelProgress ? localProgressText(modelProgress) : '正在下载离线语音包…'}</span>
                  <span>{Math.round(modelProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(modelProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">建议在 WiFi 下下载；下载完成后会自动继续提取文案，无需再次点击；中断后再次点击可断点续传。</p>
              </div>
            )}
          </div>
        )}

        {model?.supported && model.installed && (
          <div className="p-model-box ready">
            <div className="p-model-info">
              <strong>离线语音包已就绪</strong>
              <span>{model.model || 'SenseVoice int8'} · {formatBytes(model.model_size)} · 点下方「本机提取文案」开始，视频与音频只在本机处理</span>
            </div>
          </div>
        )}

        {video.is_image && (
          <p className="p-hint">图文作品没有音轨，可直接点「带入作品描述」作为文案。</p>
        )}

        {transcribing && (
          <div className="p-progress">
            <div className="p-progress-head">
              <span>{transcribeProgress ? localProgressText(transcribeProgress) : '准备本机转写…'}</span>
              <span>{Math.round(transcribeProgress?.percent || 0)}%</span>
            </div>
            <div className="p-progress-bar">
              <span style={{ width: `${Math.max(0, Math.min(100, Math.round(transcribeProgress?.percent || 0)))}%` }} />
            </div>
            <p className="p-hint">全在本机处理，不消耗供应商流量；长视频耗时略久，请保持页面在前台。</p>
          </div>
        )}

        {preparingVideo && (
          <div className="p-progress">
            <div className="p-progress-head">
              <span>{videoProgress ? localProgressText(videoProgress) : '正在准备原视频…'}</span>
              <span>{Math.round(videoProgress?.percent || 0)}%</span>
            </div>
            <div className="p-progress-bar">
              <span style={{ width: `${Math.max(0, Math.min(100, Math.round(videoProgress?.percent || 0)))}%` }} />
            </div>
            <p className="p-hint">原视频只在本机下载，带入创作页后作为参考视频上传。</p>
          </div>
        )}

        {localError && <div className="p-error">{localError}</div>}

        {model?.supported && !video.is_image && (
          <div className="p-local-ops">
            {transcribing ? (
              <button className="secondary p-full-btn" onClick={() => void cancelLocal()}>取消本机转写</button>
            ) : downloadingModel ? (
              <button className="secondary p-full-btn" disabled>
                <Icon name="radar" size={15} />正在下载离线语音包…
              </button>
            ) : (
              <button className="primary p-full-btn" onClick={() => void extractLocal()} disabled={saving}>
                <Icon name="magic" size={16} />本机提取文案（离线，不耗流量）
              </button>
            )}
          </div>
        )}

        <div className="p-local-ops">
          <button
            className="secondary p-full-btn"
            onClick={() => void doProofread()}
            disabled={proofreading || transcribing || !text.trim()}
          >
            <Icon name="magic" size={16} />
            {proofreading ? 'AI 校对中…' : proofreadCostTag ? `AI 校对 · ${proofreadCostTag}` : 'AI 校对'}
          </button>
        </div>
        {proofreading ? (
          <p className="p-cost">正在请求供应商对话模型校对，约 5~20 秒，请稍候…</p>
        ) : proofreadActualLine ? (
          <p className="p-cost actual">{proofreadActualLine}</p>
        ) : proofreadEstimateText ? (
          <p className="p-cost">{proofreadEstimateText}</p>
        ) : (
          <p className="p-cost muted">提取或填写文案后显示费用预估</p>
        )}

        {!video.is_image && model?.supported && (
          <label className="p-bring-video">
            <input
              type="checkbox"
              checked={bringVideo}
              onChange={(event) => setBringVideo(event.target.checked)}
              disabled={transcribing || preparingVideo}
            />
            <span>
              同时带入原视频作参考视频
              <small>需使用支持参考视频的模型；原视频可能按输入时长计费，超过 15/30 秒、50MB 或低于 480P 暂不能带入。</small>
            </span>
          </label>
        )}

        <div className="p-btn-grid">
          <button className="secondary" onClick={fillDesc} disabled={!video.desc_text}>
            {text.trim() && !text.includes((video.desc_text || '').trim()) ? '追加作品描述' : '带入作品描述'}
          </button>
          <button className="secondary" onClick={() => void doCopy(text, '文案')}>复制文案</button>
          <button className="secondary" onClick={() => void makeVideo(text, true)} disabled={preparingVideo}>制作视频</button>
          <button className="primary" onClick={() => void saveText()} disabled={saving}>
            {saving ? '保存中…' : '保存文案'}
          </button>
        </div>
      </div>

      <div className="m-card p-detail-block">
        <div className="p-block-head">
          <strong>AI 改写</strong>
          <span className="p-chip">供应商模型</span>
        </div>
        <p className="p-hint">基于上方文案生成改写变体，使用当前启用供应商的对话模型。</p>
        <div className="p-rewrite-ops">
          <MobileOptionPicker
            title="改写条数"
            value={String(rwCount)}
            options={[1, 2, 3].map((count) => ({ value: String(count), label: `${count} 条` }))}
            onChange={(value) => setRwCount(Number(value))}
            disabled={rewriting}
            className="rewrite-count-picker"
          />
          <button className="primary" onClick={() => void doRewrite()} disabled={rewriting}>
            <Icon name="magic" size={16} />
            {rewriting ? '改写中…' : rewriteCostTag ? `AI 改写 · ${rewriteCostTag}` : 'AI 改写'}
          </button>
        </div>
        {rewriting ? (
          <p className="p-cost">正在请求供应商模型生成改写，约 10~40 秒，请稍候…</p>
        ) : rewriteActualLine ? (
          <p className="p-cost actual">{rewriteActualLine}</p>
        ) : rewriteEstimateText ? (
          <p className="p-cost">{rewriteEstimateText}</p>
        ) : (
          <p className="p-cost muted">提取或填写文案后显示费用预估</p>
        )}
        {error && <div className="p-error">{error}</div>}
        {rewrites.map((rewrite) => (
          <div className="p-rw-card" key={rewrite.id}>
            <div className="p-rw-head">
              <span className="p-chip accent">{rewrite.angle || '改写'}</span>
              <span className="p-rw-time">{rewrite.created_at}</span>
            </div>
            <p className="p-rw-content">{rewrite.content}</p>
            <div className="p-rw-ops">
              <button className="p-op" onClick={() => void doCopy(rewrite.content, '改写稿')}>
                <Icon name="copy" size={14} />复制
              </button>
              <button className="p-op accent" onClick={() => void makeVideo(rewrite.content, false)} disabled={preparingVideo}>
                <Icon name="video" size={14} />制作视频
              </button>
            </div>
          </div>
        ))}
        {!rewriting && rewrites.length === 0 && (
          <div className="p-empty-inline">还没有改写结果，点上方「AI 改写」生成。</div>
        )}
      </div>
    </div>
  )
}

// ---------- 监控设置 ----------

function PeerSettings({
  onBack,
  onToast,
  onOpenProviderSettings,
}: {
  onBack: () => void
  onToast: (message: string) => void
  onOpenProviderSettings: () => void
}) {
  const [autoSync, setAutoSync] = useState(false)
  const [lastAutoSync, setLastAutoSync] = useState('')
  const [providerName, setProviderName] = useState('')
  const [providerBase, setProviderBase] = useState('')
  const [relayReady, setRelayReady] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [model, setModel] = useState<LocalModelStatus | null>(null)
  const [modelProgress, setModelProgress] = useState<LocalProgress | null>(null)
  const [downloadingModel, setDownloadingModel] = useState(false)
  const [deletingModel, setDeletingModel] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        const [settings, relay, localModel] = await Promise.all([
          window.video2.peer.settings(),
          window.video2.api.relaySettings(),
          window.video2.localAsr.status(),
        ])
        setAutoSync(Boolean(settings.auto_sync))
        setLastAutoSync(settings.last_auto_sync_date || '')
        setProviderName(relay.provider_name || '')
        setProviderBase(relay.base_url || '')
        setRelayReady(Boolean(relay.has_api_key))
        setModel(localModel)
      } catch {
        // 读取失败按默认展示。
      } finally {
        setLoaded(true)
      }
    })()
  }, [])

  async function downloadModel() {
    if (downloadingModel) return
    setDownloadingModel(true)
    setLocalError('')
    setModelProgress(null)
    try {
      const status = await window.video2.localAsr.downloadModel(undefined, (next) => setModelProgress(next))
      setModel(status)
      onToast('离线语音包已就绪，可在作品详情页本机提取文案')
    } catch (error) {
      const hint = localErrorHint(errorText(error))
      setLocalError(hint)
      onToast(`下载离线语音包失败：${hint}`)
    } finally {
      setDownloadingModel(false)
      setModelProgress(null)
    }
  }

  async function removeModel() {
    if (deletingModel || downloadingModel) return
    setDeletingModel(true)
    setLocalError('')
    try {
      await window.video2.localAsr.deleteModel()
      setModel(await window.video2.localAsr.status())
      onToast('离线语音包已删除')
    } catch (error) {
      onToast(`删除失败：${errorText(error)}`)
    } finally {
      setDeletingModel(false)
    }
  }

  async function toggleAutoSync() {
    const next = !autoSync
    setAutoSync(next)
    try {
      const saved = await window.video2.peer.saveSettings({ auto_sync: next })
      setAutoSync(Boolean(saved.auto_sync))
      setLastAutoSync(saved.last_auto_sync_date || '')
      onToast(next ? '已开启每日 08:00 自动同步（会产生少量供应商数据接口费用）' : '已关闭每日 08:00 自动同步')
    } catch (error) {
      setAutoSync(!next)
      onToast(`设置失败：${errorText(error)}`)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="监控设置" subtitle="供应商数据接口 · 每日自动同步与计费说明" onBack={onBack} />

      <div className="m-card p-form">
        <div className="p-switch-row">
          <div className="p-switch-text">
            <strong>每日 08:00 自动同步</strong>
            <span>开启后每天 8 点自动同步全部监控账号；App 未打开时会在当天再次打开后补跑一次。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            className={`p-switch${autoSync ? ' on' : ''}`}
            onClick={() => void toggleAutoSync()}
          >
            <span />
          </button>
        </div>
        <p className="p-fee-hint">
          开启后每次同步会调用供应商数据接口，按成功账号数计费（¥0.10/成功账号），失败不扣费；会产生少量费用，具体以供应商价格为准。
        </p>
        {lastAutoSync && <p className="p-hint">最近自动同步日期：{lastAutoSync}</p>}
      </div>

      <div className="m-card p-form">
        <div className="p-block-head">
          <strong>本机离线语音包</strong>
          <span className={`p-chip ${model?.installed ? 'ok' : ''}`}>
            {!model ? '检查中…' : !model.supported ? '仅安卓 App' : model.installed ? '已安装' : '未安装'}
          </span>
        </div>
        {model?.installed ? (
          <>
            <p className="p-provider-line">{model.model || 'SenseVoice int8'} · {formatBytes(model.model_size)}</p>
            <p className="p-hint">
              作品详情页可点「本机提取文案」：视频下载、抽音频、语音识别全部在本机完成，不上传视频/音频，不消耗供应商流量，也不产生接口费用。
            </p>
            <button className="secondary p-full-btn" onClick={() => void removeModel()} disabled={deletingModel || downloadingModel}>
              <Icon name="trash" size={15} />{deletingModel ? '删除中…' : '删除离线语音包'}
            </button>
          </>
        ) : (
          <>
            <p className="p-hint">
              首次使用需下载 SenseVoice int8 离线语音包（约 240MB，建议 WiFi）；下载后转写完全在本机运行，不占供应商流量、不产生接口费用。
            </p>
            {downloadingModel ? (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{modelProgress ? localProgressText(modelProgress) : '正在下载离线语音包…'}</span>
                  <span>{Math.round(modelProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(modelProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">中断后再次点击可继续下载（支持断点续传）。</p>
              </div>
            ) : (
              <button className="secondary p-full-btn" onClick={() => void downloadModel()} disabled={!model?.supported}>
                <Icon name="radar" size={15} />
                {model?.supported ? '下载离线语音包（约 240MB）' : '仅安卓 App 支持下载'}
              </button>
            )}
            {localError && <div className="p-error">{localError}</div>}
          </>
        )}
      </div>

      <div className="m-card p-form">
        <div className="p-block-head">
          <strong>供应商数据接口</strong>
          <span className={`p-chip ${relayReady ? 'ok' : ''}`}>
            {loaded ? (relayReady ? '已就绪' : '未配置') : '检查中…'}
          </span>
        </div>
        {relayReady ? (
          <>
            <p className="p-provider-line">{providerName || '当前供应商'}{providerBase ? ` · ${providerBase}` : ''}</p>
            <p className="p-hint">数据接口与 AI 改写共用当前启用的供应商 Key，费用从供应商余额按次扣除，无需单独配置上游数据 Key。</p>
          </>
        ) : (
          <>
            <p className="p-hint">还没有配置供应商和 API Key，同行监控与 AI 改写都无法使用。</p>
            <button className="primary p-full-btn" onClick={onOpenProviderSettings}>去配置供应商与模型</button>
          </>
        )}
      </div>

      <div className="m-card p-detail-block">
        <div className="p-block-head"><strong>使用说明</strong></div>
        <ul className="p-notes">
          <li>同行监控走供应商数据接口（/v1/data/douyin/*），统一 ¥0.10/次、只成功才扣费；上游未收录、参数错误、余额不足都不扣费。</li>
          <li>批量同步每批最多 20 个账号，按成功账号数计费；失败账号单独重试不会重复扣已成功的账号。</li>
          <li>单账号每次最多拉取最近 50 条作品，可用 page 逐页加载（每页各 ¥0.10）；最多监控 50 个账号。</li>
          <li>AI 改写使用同一供应商的对话模型，按模型计费；API Key 只保存在本机，不会上传到卧龙服务器。</li>
          <li>文案提取走本机离线语音包：视频与音频不离开手机，只有 AI 改写时发送文字到供应商。</li>
        </ul>
      </div>
    </div>
  )
}

// ---------- 搜爆款 ----------

const SEARCH_STORE_KEY = 'video2:peer:search:v1'

interface PeerSearchState {
  keyword: string
  items: PeerSearchItem[]
  at: string
  mode: PeerSearchMode
  sort: 'like' | 'general'
  days: number
}

function loadSearchState(): PeerSearchState | null {
  try {
    const raw = window.sessionStorage.getItem(SEARCH_STORE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PeerSearchState>
    if (!parsed || !Array.isArray(parsed.items)) return null
    const days = [0, 7, 30, 90].includes(Number(parsed.days)) ? Number(parsed.days) : 0
    return {
      keyword: String(parsed.keyword || ''),
      items: parsed.items,
      at: String(parsed.at || ''),
      mode: parsed.mode === 'realtime' ? 'realtime' : 'cache',
      sort: parsed.sort === 'general' ? 'general' : 'like',
      days,
    }
  } catch {
    return null
  }
}

function saveSearchState(state: PeerSearchState) {
  try {
    window.sessionStorage.setItem(SEARCH_STORE_KEY, JSON.stringify(state))
  } catch {
    // 忽略会话存储失败。
  }
}

const SEARCH_DAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '不限时间' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
]

function PeerSearch({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: SubRoute) => void
  onToast: (message: string) => void
}) {
  const initial = loadSearchState()
  const [input, setInput] = useState(initial?.keyword || '')
  const [keyword, setKeyword] = useState(initial?.keyword || '')
  const [items, setItems] = useState<PeerSearchItem[]>(initial?.items || [])
  const [searchAt, setSearchAt] = useState(initial?.at || '')
  const [mode, setMode] = useState<PeerSearchMode>(initial?.mode || 'cache')
  const [sort, setSort] = useState<'like' | 'general'>(initial?.sort || 'like')
  const [days, setDays] = useState<number>(initial?.days || 0)
  const [resultMode, setResultMode] = useState<PeerSearchMode>(initial?.mode || 'cache')
  const [hasMore, setHasMore] = useState(false)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')

  async function doSearch() {
    const word = input.trim()
    if (!word) {
      setError('请输入搜索关键词')
      return
    }
    setSearching(true)
    setError('')
    try {
      const result = await window.video2.peer.search(word, { mode, sort, days })
      const at = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      setKeyword(word)
      setItems(result.items)
      setSearchAt(at)
      setResultMode(result.mode)
      setHasMore(result.has_more)
      saveSearchState({ keyword: word, items: result.items, at, mode, sort, days })
      const charged = formatChargedCents(result.charged_cents)
      onToast(`搜到 ${result.items.length} 条${result.mode === 'realtime' ? '实时' : ''}作品${result.billed ? `（本次已按次计费${charged ? ` ${charged}` : ''}）` : ''}`)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      setSearching(false)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="搜爆款" subtitle="按关键词搜抖音热门作品，支持实时档排序与时间筛选" onBack={onBack} />

      <div className="p-search">
        <Icon name="search" size={16} />
        <input
          value={input}
          placeholder="输入关键词，例如：爆款文案 / 零食测评"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void doSearch()
          }}
        />
        <button onClick={() => void doSearch()} disabled={searching}>{searching ? '搜索中' : '搜索'}</button>
      </div>
      <div className="p-pills p-search-mode">
        <button className={mode === 'cache' ? 'active' : ''} onClick={() => setMode('cache')}>爆款缓存</button>
        <button className={mode === 'realtime' ? 'active' : ''} onClick={() => setMode('realtime')}>实时搜索</button>
      </div>
      {mode === 'realtime' && (
        <>
          <div className="p-pills">
            <button className={sort === 'like' ? 'active' : ''} onClick={() => setSort('like')}>最多点赞</button>
            <button className={sort === 'general' ? 'active' : ''} onClick={() => setSort('general')}>综合</button>
          </div>
          <div className="p-pills">
            {SEARCH_DAY_OPTIONS.map((option) => (
              <button
                key={option.value}
                className={days === option.value ? 'active' : ''}
                onClick={() => setDays(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="p-tip">
        {mode === 'realtime'
          ? '实时搜索按关键词实时抓取（覆盖不稳定，部分词可能无结果）；每次 ¥0.10/次，失败不扣费。切换排序/时间后点「搜索」生效。'
          : '每次搜索 ¥0.10/次，上游未收录或失败不扣费。'}
      </div>
      {error && <div className="p-error">{error}</div>}
      {searching && <div className="p-loading">正在搜索热门作品…</div>}
      {!searching && keyword && (
        <div className="p-section-head">
          <h2>「{keyword}」结果</h2>
          <span className="p-total">
            {resultMode === 'realtime' ? '实时 · ' : ''}{items.length} 条{searchAt ? ` · ${searchAt}` : ''}
          </span>
        </div>
      )}
      {!searching && keyword && resultMode === 'realtime' && hasMore && (
        <div className="p-tip">还有更多结果（翻页暂未开放），可加关键词缩小范围。</div>
      )}
      {!searching && keyword && items.length === 0 && (
        <EmptyState
          icon="search"
          title="没有搜到作品"
          desc={resultMode === 'realtime'
            ? '实时档覆盖不稳定，换个更宽泛的关键词或切回「爆款缓存」再试试。'
            : '换个更宽泛的关键词再试试，或检查供应商余额是否充足。'}
        />
      )}
      <div className="p-work-list">
        {items.map((item) => (
          <button
            key={item.aweme_id}
            className="p-work"
            onClick={() => onPush({ name: 'peer', view: 'detail', awemeId: item.aweme_id })}
          >
            {item.cover_url ? (
              <img className="p-work-cover" loading="lazy" src={item.cover_url} alt="" />
            ) : (
              <span className="p-work-cover p-cover-empty"><Icon name="video" size={22} /></span>
            )}
            <span className="p-work-main">
              <span className="p-work-title">{item.title || item.desc_text || '（无标题）'}</span>
              <span className="p-work-meta">
                <span>{item.author_nickname || '未知作者'}</span>
                {item.follower_count > 0 && <span>粉丝 {formatCount(item.follower_count)}</span>}
                <span>{formatPublishTime(item.create_time)}</span>
              </span>
              <span className="p-work-stats">
                {item.play_count > 0 && <span><em>播</em>{formatCount(item.play_count)}</span>}
                <span><em>赞</em>{formatCount(item.digg_count)}</span>
                <span><em>评</em>{formatCount(item.comment_count)}</span>
                <span><em>藏</em>{formatCount(item.collect_count)}</span>
                <span><em>转</em>{formatCount(item.share_count)}</span>
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

// ---------- 爆款改写（粘贴抖音链接 → 解析 → 本机提取文案 → AI 校对 → AI 改写） ----------

function PeerRewritePage({
  onBack,
  onCreateWithText,
  onToast,
}: {
  onBack: () => void
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
}) {
  const [input, setInput] = useState('')
  const [resolving, setResolving] = useState(false)
  const [work, setWork] = useState<PeerWork | null>(null)
  const [transcript, setTranscript] = useState<PeerTranscript | null>(null)
  const [rewrites, setRewrites] = useState<PeerRewrite[]>([])
  const [text, setText] = useState('')
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [saving, setSaving] = useState(false)
  const [proofreading, setProofreading] = useState(false)
  const [rewriting, setRewriting] = useState(false)
  const [proofreadActual, setProofreadActual] = useState<{ text: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rewriteActual, setRewriteActual] = useState<{ source: string; usage: ChatUsage | null; cost: number | null; model: string } | null>(null)
  const [rwCount, setRwCount] = useState(3)
  const [error, setError] = useState('')
  const [model, setModel] = useState<LocalModelStatus | null>(null)
  const [modelProgress, setModelProgress] = useState<LocalProgress | null>(null)
  const [downloadingModel, setDownloadingModel] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [transcribeProgress, setTranscribeProgress] = useState<LocalProgress | null>(null)
  const [localError, setLocalError] = useState('')
  const [localVideo, setLocalVideo] = useState<PendingReferenceVideo | null>(null)
  const [bringVideo, setBringVideo] = useState(false)
  const [preparingVideo, setPreparingVideo] = useState(false)
  const [videoProgress, setVideoProgress] = useState<LocalProgress | null>(null)
  const [autoExtract, setAutoExtract] = useState(false)

  const awemeId = work?.aweme_id || ''

  useEffect(() => {
    void (async () => {
      try {
        setModel(await window.video2.localAsr.status())
      } catch {
        // 读取本机模型状态失败时按未安装处理。
      }
    })()
  }, [])

  // 解析成功后自动提取口播文案，直接替换文案区（没装语音包会先自动下载）。
  useEffect(() => {
    if (!autoExtract || !work || model === null) return
    setAutoExtract(false)
    if (work.is_image || !model.supported) return
    void extractLocal()
  }, [autoExtract, work, model])

  async function pasteFromClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const value = await navigator.clipboard.readText()
        if (value && value.trim()) {
          setInput(value.trim())
          onToast('已粘贴剪贴板内容')
          return
        }
        onToast('剪贴板为空，请先在抖音复制分享链接')
        return
      }
    } catch {
      // 无剪贴板权限时提示手动粘贴。
    }
    onToast('无法读取剪贴板，请长按输入框手动粘贴')
  }

  async function parseLink() {
    const link = input.trim()
    if (!link) {
      setError('请先粘贴抖音视频分享链接')
      return
    }
    setResolving(true)
    setError('')
    try {
      const result = await window.video2.peer.resolve(link)
      const resolvedId = String(result.work?.aweme_id || result.source_video_id || '').trim()
      if (result.kind !== 'video' || !resolvedId) {
        setError('请粘贴抖音视频分享链接/分享口令（账号或主页链接无法改写）')
        return
      }
      const fallback: PeerWork = {
        aweme_id: resolvedId,
        account_id: '',
        account_nickname: result.card.nickname || '',
        desc_text: '',
        cover_url: '',
        video_url: `https://www.douyin.com/video/${resolvedId}`,
        duration_ms: 0,
        create_time: 0,
        digg_count: 0,
        comment_count: 0,
        collect_count: 0,
        share_count: 0,
        is_image: false,
        is_new: false,
        transcript_status: 'none',
        synced_at: '',
      }
      const imported = await window.video2.peer.importWork(result.work || fallback)
      setWork(imported)
      setRewrites([])
      setProofreadActual(null)
      setRewriteActual(null)
      setLocalError('')
      setLoadingDetail(true)
      try {
        const detail = await window.video2.peer.detail(imported.aweme_id)
        setTranscript(detail.transcript)
        setRewrites(detail.rewrites)
        setText(detail.transcript?.corrected_text || detail.video.desc_text || '')
      } finally {
        setLoadingDetail(false)
      }
      setAutoExtract(true)
      onToast(result.resolved_by === 'local' ? '本机解析成功' : '解析成功')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setResolving(false)
    }
  }

  async function downloadModel(): Promise<boolean> {
    if (downloadingModel) return false
    setDownloadingModel(true)
    setLocalError('')
    setModelProgress(null)
    try {
      const status = await window.video2.localAsr.downloadModel(undefined, (next) => setModelProgress(next))
      setModel(status)
      return true
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载离线语音包失败：${hint}`)
      return false
    } finally {
      setDownloadingModel(false)
      setModelProgress(null)
    }
  }

  async function extractLocal() {
    if (!work || transcribing || downloadingModel) return
    if (work.is_image) {
      onToast('图文作品没有音轨，可直接用作品描述作为文案')
      return
    }
    if (!model?.installed) {
      const ready = await downloadModel()
      if (!ready) return
    }
    setTranscribing(true)
    setLocalError('')
    setTranscribeProgress(null)
    try {
      const result = await window.video2.localAsr.transcribe(work.video_url, awemeId, (next) => setTranscribeProgress(next))
      const textValue = String(result.text || '').trim()
      setText(textValue)
      if (result.video_path) {
        setLocalVideo({
          path: String(result.video_path),
          filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
          durationSec: Number(result.video_duration_sec || 0),
          size: Number(result.video_bytes || 0),
          width: Number(result.video_width || 0),
          height: Number(result.video_height || 0),
        })
      }
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, textValue)
        setTranscript(saved)
        setWork((current) => (current ? { ...current, transcript_status: 'done' } : current))
      } catch {
        // 自动保存失败不影响展示，用户可手动点保存。
      }
      onToast(localResultSummary(result))
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(hint)
    } finally {
      setTranscribing(false)
      setTranscribeProgress(null)
    }
  }

  function fillDesc() {
    const desc = work?.desc_text || ''
    const result = appendWorkDesc(text, desc)
    if (result.action === 'empty') {
      onToast('这条作品没有作品描述')
      return
    }
    if (result.action === 'skip') {
      onToast('作品描述已在文案中')
      return
    }
    setText(result.text)
    onToast(result.action === 'append' ? '已追加到文案末尾（未覆盖原文案）' : '已带入作品描述')
  }

  async function cancelLocal() {
    try {
      await window.video2.localAsr.cancel()
      onToast('正在取消本机转写…')
    } catch {
      // 忽略取消失败。
    }
  }

  async function saveText() {
    if (!awemeId) return
    if (!text.trim()) {
      onToast('文案不能为空')
      return
    }
    setSaving(true)
    try {
      const saved = await window.video2.peer.saveTranscript(awemeId, text.trim())
      setTranscript(saved)
      setWork((current) => (current ? { ...current, transcript_status: 'done' } : current))
      onToast('文案已保存')
    } catch (err) {
      onToast(`保存失败：${errorText(err)}`)
    } finally {
      setSaving(false)
    }
  }

  async function doCopy(content: string, label: string) {
    if (!content.trim()) {
      onToast('没有可复制的内容')
      return
    }
    const ok = await copyText(content)
    onToast(ok ? `${label}已复制` : '复制失败，请长按手动复制')
  }

  async function doProofread() {
    if (proofreading) return
    if (!text.trim()) {
      onToast('请先提取或填写文案，再点 AI 校对')
      return
    }
    setProofreading(true)
    setError('')
    try {
      const result = await withKeepAlive('peer-proofread', '正在 AI 校对文案…', () => window.video2.peer.proofread(text.trim()))
      const corrected = String(result.text || '').trim()
      setText(corrected)
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, corrected)
        setTranscript(saved)
        setWork((current) => (current ? { ...current, transcript_status: 'done' } : current))
      } catch {
        // 自动保存失败不影响展示，用户可手动点保存。
      }
      setProofreadActual({ text: corrected, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`AI 校对完成（${result.model}${usageText ? `，${usageText}` : ''}），已自动保存`)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      setProofreading(false)
    }
  }

  async function doRewrite() {
    if (!awemeId) return
    if (!text.trim()) {
      onToast('请先提取或填写文案，再点 AI 改写')
      return
    }
    setRewriting(true)
    setError('')
    const sourceText = text
    try {
      if (text.trim() !== (transcript?.corrected_text || '')) {
        await window.video2.peer.saveTranscript(awemeId, text.trim())
      }
      const result = await withKeepAlive('peer-rewrite', '正在 AI 改写文案…', () => window.video2.peer.rewrite(awemeId, { count: rwCount }))
      setRewriteActual({ source: sourceText, usage: result.usage, cost: result.cost, model: result.model })
      const usageText = formatChatUsage(result.usage, result.cost)
      onToast(`改写完成：${result.items.length} 条（${result.model}${usageText ? `，${usageText}` : ''}）`)
      const detail = await window.video2.peer.detail(awemeId)
      setRewrites(detail.rewrites)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      setRewriting(false)
    }
  }

  async function prepareVideoForCreate(workUrl: string, isImage: boolean): Promise<PendingReferenceVideo | null> {
    if (localVideo) {
      const issue = refVideoIssue(localVideo)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      return localVideo
    }
    if (!model?.supported || isImage) {
      onToast('当前环境暂不支持自动下载原视频，请在创作页手动上传参考视频')
      return null
    }
    setPreparingVideo(true)
    setLocalError('')
    setVideoProgress(null)
    try {
      const result = await window.video2.localAsr.downloadVideo(workUrl, awemeId, (next) => setVideoProgress(next))
      const prepared: PendingReferenceVideo = {
        path: String(result.video_path || ''),
        filename: String(result.video_name || `${awemeId || 'video'}.mp4`),
        durationSec: Number(result.duration_sec || 0),
        size: Number(result.video_bytes || 0),
        width: Number(result.width || 0),
        height: Number(result.height || 0),
      }
      if (!prepared.path) throw new Error('原视频下载失败')
      const issue = refVideoIssue(prepared)
      if (issue) {
        setLocalError(issue)
        onToast(issue)
        return null
      }
      setLocalVideo(prepared)
      return prepared
    } catch (err) {
      const hint = localErrorHint(errorText(err))
      setLocalError(hint)
      onToast(`下载原视频失败：${hint}`)
      return null
    } finally {
      setPreparingVideo(false)
      setVideoProgress(null)
    }
  }

  async function makeVideo(content: string, saveFirst: boolean) {
    if (preparingVideo) return
    const value = content.trim()
    if (!value) {
      onToast('文案为空，无法带入创作页')
      return
    }
    if (saveFirst && awemeId) {
      try {
        const saved = await window.video2.peer.saveTranscript(awemeId, value)
        setTranscript(saved)
      } catch {
        // 保存失败不阻断带入创作页。
      }
    }
    let referenceVideo: PendingReferenceVideo | undefined
    if (bringVideo && work && !work.is_image) {
      const prepared = await prepareVideoForCreate(work.video_url, work.is_image)
      if (!prepared) return
      referenceVideo = prepared
    }
    onCreateWithText(value, referenceVideo)
  }

  const hasText = Boolean(text.trim())
  const proofreadEstimate = hasText ? estimatePeerChatCost('proofread', text) : null
  const rewriteEstimate = hasText ? estimatePeerChatCost('rewrite', text, rwCount) : null
  const proofreadEstimateText = proofreadEstimate ? formatChatCostEstimate(proofreadEstimate) : ''
  const rewriteEstimateText = rewriteEstimate ? formatChatCostEstimate(rewriteEstimate) : ''
  const proofreadCostTag = proofreadEstimate && proofreadEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(proofreadEstimate.estimated_cost)}`
    : ''
  const rewriteCostTag = rewriteEstimate && rewriteEstimate.estimated_cost !== null
    ? `约${formatChatCostAmount(rewriteEstimate.estimated_cost)}`
    : ''
  const proofreadActualLine = proofreadActual && proofreadActual.text === text
    ? formatChatUsageLine(proofreadActual.usage, proofreadActual.cost, proofreadActual.model)
    : ''
  const rewriteActualLine = rewriteActual && rewriteActual.source === text
    ? formatChatUsageLine(rewriteActual.usage, rewriteActual.cost, rewriteActual.model)
    : ''

  return (
    <div className="m-page m-peer">
      <PeerHeader title="爆款改写" subtitle="粘贴抖音链接 · 提取文案 · AI 校对 · 改写" onBack={onBack} />

      <div className="m-card p-form">
        <label className="p-label">抖音视频分享链接 / 分享口令</label>
        <div className="p-input-wrap">
          <textarea
            rows={3}
            value={input}
            placeholder="在抖音点分享 → 复制链接，回来粘贴到这里，例如：https://v.douyin.com/xxxx/"
            onChange={(event) => setInput(event.target.value)}
          />
          <button className="p-paste-btn" onClick={() => void pasteFromClipboard()}>
            <Icon name="copy" size={14} />
            一键粘贴
          </button>
        </div>
        <button className="primary p-full-btn" onClick={() => void parseLink()} disabled={resolving || transcribing}>
          {resolving ? '解析中…' : work ? '重新解析文案' : '解析文案'}
        </button>
        {error && <div className="p-error">{error}</div>}
        <p className="p-hint">点「解析文案」会自动解析作品并把口播文案提取出来直接填入下方：优先本机解析抖音分享页（不耗接口费），失败再用供应商接口兜底；首次提取需下载离线语音包（约 240MB，一次下载长期可用）。</p>
      </div>

      {!work && !loadingDetail && (
        <EmptyState
          icon="magic"
          title="粘贴链接开始改写"
          desc="复制抖音视频分享链接粘贴到上方，解析后本机提取口播文案，再一键 AI 校对与改写。"
        />
      )}

      {loadingDetail && <div className="p-loading">正在读取作品文案…</div>}

      {work && !loadingDetail && (
        <>
          <div className="m-card p-detail-info">
            <div className="p-detail-account">
              <strong>{work.account_nickname || '来源作品'}</strong>
              <span>
                {work.aweme_id}
                {work.duration_ms > 0 ? ` · 时长 ${formatDuration(work.duration_ms)}` : ''}
              </span>
            </div>
            <p className="p-desc-text">{work.desc_text || '（作品没有文字描述）'}</p>
            <div className="p-detail-ops">
              <button className="secondary" onClick={() => void doCopy(work.video_url, '作品链接')}>
                <Icon name="link" size={15} />复制链接
              </button>
              <button className="secondary" onClick={() => void window.video2.app.openExternal(work.video_url)}>
                <Icon name="external" size={15} />看原视频
              </button>
            </div>
          </div>

          <div className="m-card p-detail-block">
            <textarea
              className="p-textarea"
              rows={6}
              value={text}
              placeholder="点下方「本机提取文案」自动识别口播，或粘贴/带入作品描述作为改写基础"
              onChange={(event) => setText(event.target.value)}
            />
            <p className="p-hint">
              本机离线转写：视频在本机下载、抽音频、本地识别，不上传到供应商、不扣数据接口费用；识别后可先点「AI 校对」修正同音字和标点，再 AI 改写。
            </p>

            {model && !model.supported && (
              <p className="p-hint">本机离线转写仅在安卓 App 可用；当前环境可手动粘贴或带入作品描述作为文案。</p>
            )}

            {model?.supported && !model.installed && (
              <div className="p-model-box">
                <div className="p-model-info">
                  <strong>首次使用需先下载离线语音包（约 240MB）</strong>
                  <span>点下方「本机提取文案」会自动下载语音包（含运行库合计约 300MB），下载完成后自动开始识别口播文案；一次下载长期可用，视频与音频只在本机处理，不上传、不扣接口费。</span>
                </div>
                {downloadingModel && (
                  <div className="p-progress">
                    <div className="p-progress-head">
                      <span>{modelProgress ? localProgressText(modelProgress) : '正在下载离线语音包…'}</span>
                      <span>{Math.round(modelProgress?.percent || 0)}%</span>
                    </div>
                    <div className="p-progress-bar">
                      <span style={{ width: `${Math.max(0, Math.min(100, Math.round(modelProgress?.percent || 0)))}%` }} />
                    </div>
                    <p className="p-hint">建议在 WiFi 下下载；下载完成后会自动继续提取文案，无需再次点击；中断后再次点击可断点续传。</p>
                  </div>
                )}
              </div>
            )}

            {model?.supported && model.installed && (
              <div className="p-model-box ready">
                <div className="p-model-info">
                  <strong>离线语音包已就绪</strong>
                  <span>{model.model || 'SenseVoice int8'} · {formatBytes(model.model_size)} · 点下方「本机提取文案」开始，视频与音频只在本机处理</span>
                </div>
              </div>
            )}

            {work.is_image && (
              <p className="p-hint">图文作品没有音轨，可直接点「带入作品描述」作为文案。</p>
            )}

            {transcribing && (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{transcribeProgress ? localProgressText(transcribeProgress) : '准备本机转写…'}</span>
                  <span>{Math.round(transcribeProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(transcribeProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">全在本机处理，不消耗供应商流量；长视频耗时略久，请保持页面在前台。</p>
              </div>
            )}

            {preparingVideo && (
              <div className="p-progress">
                <div className="p-progress-head">
                  <span>{videoProgress ? localProgressText(videoProgress) : '正在准备原视频…'}</span>
                  <span>{Math.round(videoProgress?.percent || 0)}%</span>
                </div>
                <div className="p-progress-bar">
                  <span style={{ width: `${Math.max(0, Math.min(100, Math.round(videoProgress?.percent || 0)))}%` }} />
                </div>
                <p className="p-hint">原视频只在本机下载，带入创作页后作为参考视频上传。</p>
              </div>
            )}

            {localError && <div className="p-error">{localError}</div>}

            {model?.supported && !work.is_image && (
              <div className="p-local-ops">
                {transcribing ? (
                  <button className="secondary p-full-btn" onClick={() => void cancelLocal()}>取消本机转写</button>
                ) : downloadingModel ? (
                  <button className="secondary p-full-btn" disabled>
                    <Icon name="radar" size={15} />正在下载离线语音包…
                  </button>
                ) : (
                  <button className="primary p-full-btn" onClick={() => void extractLocal()} disabled={saving}>
                    <Icon name="magic" size={16} />本机提取文案（离线，不耗流量）
                  </button>
                )}
              </div>
            )}

            <div className="p-local-ops">
              <button
                className="secondary p-full-btn"
                onClick={() => void doProofread()}
                disabled={proofreading || transcribing || !text.trim()}
              >
                <Icon name="magic" size={16} />
                {proofreading ? 'AI 校对中…' : proofreadCostTag ? `AI 校对 · ${proofreadCostTag}` : 'AI 校对'}
              </button>
            </div>
            {proofreading ? (
              <p className="p-cost">正在请求供应商对话模型校对，约 5~20 秒，请稍候…</p>
            ) : proofreadActualLine ? (
              <p className="p-cost actual">{proofreadActualLine}</p>
            ) : proofreadEstimateText ? (
              <p className="p-cost">{proofreadEstimateText}</p>
            ) : (
              <p className="p-cost muted">提取或填写文案后显示费用预估</p>
            )}

            {!work.is_image && model?.supported && (
              <label className="p-bring-video">
                <input
                  type="checkbox"
                  checked={bringVideo}
                  onChange={(event) => setBringVideo(event.target.checked)}
                  disabled={transcribing || preparingVideo}
                />
                <span>
                  同时带入原视频作参考视频
                  <small>需使用支持参考视频的模型；原视频可能按输入时长计费，超过 15/30 秒、50MB 或低于 480P 暂不能带入。</small>
                </span>
              </label>
            )}

            <div className="p-btn-grid">
              <button className="secondary" onClick={fillDesc} disabled={!work.desc_text}>
                {text.trim() && !text.includes((work.desc_text || '').trim()) ? '追加作品描述' : '带入作品描述'}
              </button>
              <button className="secondary" onClick={() => void doCopy(text, '文案')}>复制文案</button>
              <button className="secondary" onClick={() => void makeVideo(text, true)} disabled={preparingVideo}>制作视频</button>
              <button className="primary" onClick={() => void saveText()} disabled={saving}>
                {saving ? '保存中…' : '保存文案'}
              </button>
            </div>
          </div>

          <div className="m-card p-detail-block">
            <div className="p-block-head">
              <strong>AI 改写</strong>
              <span className="p-chip">供应商模型</span>
            </div>
            <p className="p-hint">基于上方文案生成改写变体，使用当前启用供应商的对话模型。</p>
            <div className="p-rewrite-ops">
              <MobileOptionPicker
                title="改写条数"
                value={String(rwCount)}
                options={[1, 2, 3].map((count) => ({ value: String(count), label: `${count} 条` }))}
                onChange={(value) => setRwCount(Number(value))}
                disabled={rewriting}
                className="rewrite-count-picker"
              />
              <button className="primary" onClick={() => void doRewrite()} disabled={rewriting}>
                <Icon name="magic" size={16} />
                {rewriting ? '改写中…' : rewriteCostTag ? `AI 改写 · ${rewriteCostTag}` : 'AI 改写'}
              </button>
            </div>
            {rewriting ? (
              <p className="p-cost">正在请求供应商模型生成改写，约 10~40 秒，请稍候…</p>
            ) : rewriteActualLine ? (
              <p className="p-cost actual">{rewriteActualLine}</p>
            ) : rewriteEstimateText ? (
              <p className="p-cost">{rewriteEstimateText}</p>
            ) : (
              <p className="p-cost muted">提取或填写文案后显示费用预估</p>
            )}
            {rewrites.map((rewrite) => (
              <div className="p-rw-card" key={rewrite.id}>
                <div className="p-rw-head">
                  <span className="p-chip accent">{rewrite.angle || '改写'}</span>
                  <span className="p-rw-time">{rewrite.created_at}</span>
                </div>
                <p className="p-rw-content">{rewrite.content}</p>
                <div className="p-rw-ops">
                  <button className="p-op" onClick={() => void doCopy(rewrite.content, '改写稿')}>
                    <Icon name="copy" size={14} />复制
                  </button>
                  <button className="p-op accent" onClick={() => void makeVideo(rewrite.content, false)} disabled={preparingVideo}>
                    <Icon name="video" size={14} />制作视频
                  </button>
                </div>
              </div>
            ))}
            {!rewriting && rewrites.length === 0 && (
              <div className="p-empty-inline">还没有改写结果，点上方「AI 改写」生成。</div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ---------- 入口 ----------

export default function PeerMonitor(props: PeerMonitorProps) {
  const { view } = props
  if (view === 'add') {
    return <PeerAdd onBack={props.onBack} onPush={props.onPush} onToast={props.onToast} />
  }
  if (view === 'accounts') {
    return <PeerAccounts onBack={props.onBack} onPush={props.onPush} onToast={props.onToast} />
  }
  if (view === 'works' && props.accountId) {
    return (
      <PeerWorks
        accountId={props.accountId}
        onBack={props.onBack}
        onPush={props.onPush}
        onToast={props.onToast}
      />
    )
  }
  if (view === 'detail' && props.awemeId) {
    return (
      <PeerDetail
        awemeId={props.awemeId}
        onBack={props.onBack}
        onCreateWithText={props.onCreateWithText}
        onToast={props.onToast}
      />
    )
  }
  if (view === 'search') {
    return <PeerSearch onBack={props.onBack} onPush={props.onPush} onToast={props.onToast} />
  }
  if (view === 'rewrite') {
    return (
      <PeerRewritePage
        onBack={props.onBack}
        onCreateWithText={props.onCreateWithText}
        onToast={props.onToast}
      />
    )
  }
  if (view === 'settings') {
    return (
      <PeerSettings
        onBack={props.onBack}
        onToast={props.onToast}
        onOpenProviderSettings={() => props.onPush({ name: 'settings' })}
      />
    )
  }
  return <PeerHome onBack={props.onBack} onPush={props.onPush} onToast={props.onToast} />
}
