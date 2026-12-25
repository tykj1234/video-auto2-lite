// 同行监控页面组装（电脑版）：左栏监控账号 + 右侧内容区在总览/作品/搜爆款/监控设置之间切换；添加对标、作品详情用弹窗。
// 各视图在 views/，标题栏、账号卡片、文案工作台在 components/。
import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { peer } from './peerApi'
import { PEER_CHANGED_EVENT, notifyPeerChanged, errorText, chargedSuffix, type PeerRoute } from './peerUi'
import { usePeerSyncState } from './usePeerSync'
import { EmptyState } from './components/EmptyState'
import { AccountCard } from './components/AccountCard'
import { PeerHome } from './views/PeerHome'
import { PeerAdd } from './views/PeerAdd'
import { PeerWorks } from './views/PeerWorks'
import { PeerDetail } from './views/PeerDetail'
import { PeerSettings } from './views/PeerSettings'
import { PeerSearch } from './views/PeerSearch'
import type { PeerAccount, PeerSyncProgress } from '../../../shared/peerTypes'
import { formatChargedCents } from '../../../shared/peerPure'
import type { PendingReferenceVideo } from '../../../shared/refVideo'

export interface PeerMonitorProps {
  onOpenProviderSettings: () => void
  onOpenRewrite: () => void
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
}

// 右侧内容区显示什么：总览 / 某账号的作品 / 搜爆款 / 监控设置。
export type PeerPane = 'home' | 'works' | 'search' | 'settings'

export default function PeerMonitor({
  onOpenProviderSettings,
  onOpenRewrite,
  onCreateWithText,
  onToast,
}: PeerMonitorProps) {
  const [pane, setPane] = useState<PeerPane>('home')
  const [accountId, setAccountId] = useState('')
  const [accounts, setAccounts] = useState<PeerAccount[]>([])
  const [relayReady, setRelayReady] = useState(true)
  const [loading, setLoading] = useState(true)
  const [progress, setProgress] = useState<PeerSyncProgress | null>(null)
  const [confirmId, setConfirmId] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [detail, setDetail] = useState<{ awemeId: string } | null>(null)
  // 详情弹窗里保存过文案后加一，让作品列表重新读库，更新「已提取文案」标记。
  const [worksVersion, setWorksVersion] = useState(0)
  // 同步状态集中在一处：哪个账号在同步、是否批量中，左栏、作品页、全部同步按钮共用。
  const syncState = usePeerSyncState()
  const syncBusy = syncState.batch || syncState.accounts.length > 0

  async function load() {
    try {
      const result = await peer.accounts()
      setAccounts(result.items)
      setRelayReady(result.relay_ready)
    } catch (error) {
      onToast(`读取监控账号失败：${errorText(error)}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    const reload = () => void load()
    // 右侧作品列表同步/标记已读、每日自动同步完成后，左栏的统计跟着刷新。
    window.addEventListener(PEER_CHANGED_EVENT, reload)
    window.addEventListener('video2:peer-synced', reload)
    return () => {
      window.removeEventListener(PEER_CHANGED_EVENT, reload)
      window.removeEventListener('video2:peer-synced', reload)
    }
  }, [])

  function closeDetail() {
    setDetail(null)
    setWorksVersion((value) => value + 1)
  }

  // Esc 关闭弹窗：详情优先，其次添加对标。
  useEffect(() => {
    if (!detail && !addOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (detail) {
        setDetail(null)
        setWorksVersion((value) => value + 1)
      } else {
        setAddOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail, addOpen])

  const activeAccount = accounts.find((item) => item.id === accountId) || null

  async function syncOne(id: string) {
    try {
      const result = await peer.syncAccount(id)
      if (result.ok) onToast(`同步完成：共 ${result.total || 0} 条作品（新增 ${result.inserted || 0}）${chargedSuffix(result.charged_cents)}`)
      else onToast(`同步失败：${result.error || '请稍后重试'}`)
      // 左栏和总览的统计都监听这个事件，各自刷新。
      notifyPeerChanged()
    } catch (error) {
      onToast(`同步失败：${errorText(error)}`)
    }
  }

  async function syncAll() {
    if (!accounts.length || syncBusy) return
    setProgress(null)
    try {
      const result = await peer.syncAll((next) => setProgress(next))
      const charged = formatChargedCents(result.charged_cents)
      const firstError = result.errors && result.errors.length ? `；首个失败原因：${result.errors[0].slice(0, 60)}` : ''
      onToast(`批量同步完成：成功 ${result.ok_count} 个，失败 ${result.fail_count} 个${charged ? `，扣费 ${charged}` : ''}${firstError}`)
      notifyPeerChanged()
    } catch (error) {
      onToast(`全部同步失败：${errorText(error)}`)
    } finally {
      setProgress(null)
    }
  }

  async function remove(id: string) {
    try {
      await peer.deleteAccount(id)
      setConfirmId('')
      // 右侧正显示它的作品时回到总览。
      if (pane === 'works' && id === accountId) {
        setAccountId('')
        setPane('home')
      }
      onToast('已删除监控账号及其作品')
      notifyPeerChanged()
    } catch (error) {
      onToast(`删除失败：${errorText(error)}`)
    }
  }

  /** 视图内部的跳转都收拢到这里：弹窗类打开弹窗，内容类切右侧内容区。 */
  async function push(route: PeerRoute) {
    switch (route.view) {
      case 'add':
        setAddOpen(true)
        return
      case 'detail':
        if (route.awemeId) {
          setAddOpen(false)
          setDetail({ awemeId: route.awemeId })
        }
        return
      case 'works':
        if (!route.accountId) return
        setAddOpen(false)
        // 刚添加的账号要先读回来，左栏和右侧才有这条记录。
        await load()
        setAccountId(route.accountId)
        setPane('works')
        return
      case 'rewrite':
        onOpenRewrite()
        return
      case 'search':
        setPane('search')
        return
      case 'settings':
        setPane('settings')
        return
      default:
        setPane('home')
    }
  }

  const back = () => setPane('home')

  return (
    <div className="peer-page">
      <header className="m-subhead peer-head">
        <div className="m-subhead-text">
          <h1>同行监控</h1>
          <p>监控同行爆款作品，提取文案一键改写</p>
        </div>
        <div className="m-subhead-right">
          <button className="secondary" onClick={() => void syncAll()} disabled={syncBusy || !accounts.length}>
            <Icon name="sync" size={16} />
            {syncState.batch ? '同步中' : '全部同步'}
          </button>
          <button className="primary" onClick={() => setAddOpen(true)}>
            <Icon name="plus" size={16} />
            添加对标
          </button>
        </div>
      </header>

      {progress && (
        <div className="m-card p-progress">
          <div className="p-progress-head">
            <span>正在批量同步第 {progress.batch_index}/{progress.batch_total} 批</span>
            <span>成功 {progress.ok} · 失败 {progress.failed}</span>
          </div>
          <div className="p-progress-bar">
            <span style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
        </div>
      )}

      <div className="peer-layout">
        <aside className="peer-rail">
          <div className="peer-rail-head">
            <span>监控账号 {accounts.length}</span>
            {!relayReady && (
              <button className="m-link" onClick={onOpenProviderSettings}>配置供应商</button>
            )}
          </div>
          {loading && <div className="p-loading">正在读取监控账号…</div>}
          {!loading && accounts.length === 0 && (
            <EmptyState
              icon="radar"
              title="还没有监控账号"
              desc="添加一个对标账号，自动同步最近作品，查看点赞、评论、收藏、转发数据。"
              actionLabel="添加对标账号"
              onAction={() => setAddOpen(true)}
            />
          )}
          <div className="p-acc-list">
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                active={pane === 'works' && account.id === accountId}
                busy={syncState.batch || syncState.accounts.includes(account.id)}
                onOpen={() => void push({ view: 'works', accountId: account.id })}
                onSync={() => void syncOne(account.id)}
                onDelete={() => setConfirmId(account.id)}
                confirmDelete={confirmId === account.id}
                onConfirmDelete={() => void remove(account.id)}
                onCancelDelete={() => setConfirmId('')}
              />
            ))}
          </div>
        </aside>

        <section className="peer-main">
          {pane === 'works' && activeAccount ? (
            <PeerWorks
              key={activeAccount.id}
              accountId={activeAccount.id}
              refreshToken={worksVersion}
              onBack={back}
              onPush={push}
              onToast={onToast}
            />
          ) : pane === 'search' ? (
            <PeerSearch onBack={back} onPush={push} onToast={onToast} />
          ) : pane === 'settings' ? (
            <PeerSettings onBack={back} onToast={onToast} onOpenProviderSettings={onOpenProviderSettings} />
          ) : (
            <PeerHome onPush={push} onOpenProviderSettings={onOpenProviderSettings} />
          )}
        </section>
      </div>

      {addOpen && (
        <div className="peer-modal-mask" onClick={() => setAddOpen(false)}>
          <div className="peer-modal" onClick={(event) => event.stopPropagation()}>
            <PeerAdd onBack={() => setAddOpen(false)} onPush={push} onToast={onToast} />
          </div>
        </div>
      )}

      {detail && (
        <div className="peer-modal-mask" onClick={closeDetail}>
          <div className="peer-modal peer-modal-wide" onClick={(event) => event.stopPropagation()}>
            <PeerDetail
              awemeId={detail.awemeId}
              onBack={closeDetail}
              onCreateWithText={(text, video) => {
                closeDetail()
                onCreateWithText(text, video)
              }}
              onToast={onToast}
            />
          </div>
        </div>
      )}
    </div>
  )
}
