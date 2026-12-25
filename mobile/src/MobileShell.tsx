// 安卓版移动端新壳：底部 4 Tab（首页/创作/作品/我的）+ 版块化首页 + 二级页返回隐藏底栏。
// 创作页/任务页/设置页等复用桌面端组件，保持草稿与任务状态不丢。
import { useEffect, useRef, useState } from 'react'
import dragonIcon from '../../client/src/renderer/src/assets/dragon-icon.png'
import {
  AboutPage,
  CreatePage,
  RightsPage,
  SettingsPage,
  TasksPage,
} from '../../client/src/renderer/src/App'
import { AccountCard } from '../../client/src/renderer/src/pages/AccountCard'
import { parseDraft, serializeDraft, type CreateDraft } from '../../client/src/shared/draft'
import type { UpdateStatus, VideoTask } from '../../client/src/shared/types'
import type { PendingReferenceVideo } from '../../client/src/shared/refVideo'
import PeerMonitor from './PeerMonitor'
import { Icon } from './icons'
import { HOME_SECTIONS, ME_MENU, type HomeAction } from './homeSections'
import type { SubRoute, Tab } from './routes'

const CREATE_DRAFT_KEY = 'video2:create-draft:v1'

const NAV_ITEMS: Array<{ tab: Tab; label: string; icon: string }> = [
  { tab: 'home', label: '首页', icon: 'home' },
  { tab: 'create', label: '创作', icon: 'sparkle' },
  { tab: 'tasks', label: '作品', icon: 'film' },
  { tab: 'me', label: '我的', icon: 'user' },
]

function formatSize(bytes: number): string {
  const n = Number(bytes || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

function emptyDraft(): CreateDraft {
  return {
    model: '',
    prompt: '',
    duration: 5,
    aspectRatio: '9:16',
    resolution: '720p',
    references: [],
    videos: [],
    audios: [],
  }
}

export default function MobileShell() {
  const [tab, setTab] = useState<Tab>('home')
  const [stack, setStack] = useState<SubRoute[]>([])
  const [version, setVersion] = useState('')
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number | undefined>(undefined)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [ignoredVersion, setIgnoredVersion] = useState('')

  // 复用桌面端创作页/任务页所需的状态（与 App.tsx 同契约）。
  const [downloaded, setDownloaded] = useState<Record<string, string>>({})
  const [reuseTarget, setReuseTarget] = useState<{ task: VideoTask; number: number } | null>(null)
  const [pendingRefVideo, setPendingRefVideo] = useState<PendingReferenceVideo | null>(null)
  const [modelsVersion, setModelsVersion] = useState(0)
  const [createKey, setCreateKey] = useState(0)

  // 首页统计：监控账号 / 监控作品 / 创作任务。
  const [stats, setStats] = useState({ accounts: 0, works: 0, tasks: 0 })

  const sub = stack.length ? stack[stack.length - 1] : null
  const updateVersion = updateStatus?.version || ''
  const updateVisible = Boolean(
    updateStatus?.available && updateVersion && updateVersion !== ignoredVersion,
  )

  // 系统返回键/侧滑返回：更新弹窗先关闭，二级页逐级返回，Tab 页回到首页，首页再交给系统最小化。
  const backStateRef = useRef({ stack, tab, updateVisible, updateVersion })
  backStateRef.current = { stack, tab, updateVisible, updateVersion }
  useEffect(() => {
    const handler = () => {
      const current = backStateRef.current
      if (current.updateVisible) {
        setIgnoredVersion(current.updateVersion)
        return true
      }
      if (current.stack.length > 0) {
        setStack((items) => items.slice(0, -1))
        return true
      }
      if (current.tab !== 'home') {
        setStack([])
        setTab('home')
        return true
      }
      return false
    }
    const host = window as unknown as { __wolongHandleBack?: () => boolean }
    host.__wolongHandleBack = handler
    return () => {
      if (host.__wolongHandleBack === handler) delete host.__wolongHandleBack
    }
  }, [])

  function showToast(message: string) {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2800)
  }

  useEffect(() => {
    return () => window.clearTimeout(toastTimer.current)
  }, [])

  useEffect(() => {
    window.video2.app.version().then(setVersion).catch(() => undefined)
  }, [])

  // 监听自动更新状态：启动后自动检查并下载，有新版本时弹窗提示安装。
  useEffect(() => {
    let alive = true
    window.video2.updater.status()
      .then((next) => {
        if (alive) setUpdateStatus(next)
      })
      .catch(() => undefined)
    const off = window.video2.updater.onStatus((next) => {
      if (alive) setUpdateStatus(next)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  function dismissUpdate() {
    if (!updateVersion) return
    setIgnoredVersion(updateVersion)
    if (updateStatus?.downloading) showToast('更新包在后台继续下载，可在「关于与更新」里安装')
    else if (updateStatus?.downloaded) showToast('本次已忽略，可在「关于与更新」里安装')
  }

  // 有视频生成任务进行中时开启前台保活服务，切后台/锁屏也能继续等结果。
  useEffect(() => {
    let stopped = false
    let keepActive = false
    const tick = async () => {
      try {
        const tasks = await window.video2.api.tasks()
        if (stopped) return
        const active = tasks.some((task: VideoTask) => task.status === 'queued' || task.status === 'running')
        if (active === keepActive) return
        keepActive = active
        if (active) await window.video2.keepAlive.start('tasks', '正在生成视频…')
        else await window.video2.keepAlive.stop('tasks')
      } catch {
        // 轮询失败不影响界面。
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 4000)
    return () => {
      stopped = true
      window.clearInterval(timer)
      void window.video2.keepAlive.stop('tasks')
    }
  }, [])

  // 每日 08:00 自动同步完成时给个提示（调度在 core/peer.ts 里）。
  useEffect(() => {
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ ok_count?: number; fail_count?: number; charged_cents?: number }>).detail || {}
      const fail = Number(detail.fail_count || 0)
      const charged = Number(detail.charged_cents || 0)
      showToast(`每日 08:00 自动同步完成：成功 ${Number(detail.ok_count || 0)} 个${fail ? `，失败 ${fail} 个` : ''}${charged > 0 ? `，扣费 ¥${(charged / 100).toFixed(2)}` : ''}`)
    }
    window.addEventListener('video2:peer-synced', onSynced)
    return () => window.removeEventListener('video2:peer-synced', onSynced)
  }, [])

  useEffect(() => {
    if (tab !== 'home' || sub) return
    let alive = true
    void (async () => {
      try {
        const peer = await window.video2.peer.stats()
        const tasks = (await window.video2.api.tasks()) as { tasks: VideoTask[] }
        if (!alive) return
        setStats({
          accounts: peer.accounts,
          works: peer.works,
          tasks: Array.isArray(tasks?.tasks) ? tasks.tasks.length : 0,
        })
      } catch {
        // 首页统计只是辅助信息，失败不打扰。
      }
    })()
    return () => {
      alive = false
    }
  }, [tab, sub, stack.length])

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [tab, stack.length])

  function pushSub(route: SubRoute) {
    setStack((current) => [...current, route])
  }

  function back() {
    setStack((current) => current.slice(0, -1))
  }

  function switchTab(next: Tab) {
    setStack([])
    setTab(next)
  }

  const markDownloaded = (taskId: string, path: string) => {
    setDownloaded((current) => ({ ...current, [taskId]: path }))
  }

  // 复用：把任务内容填进创作页表单。
  const startReuse = (task: VideoTask, number: number) => {
    if (task.status === 'succeeded') {
      setDownloaded((current) => {
        if (!(task.id in current)) return current
        const next = { ...current }
        delete next[task.id]
        return next
      })
    }
    setReuseTarget({ task, number })
    setStack([])
    setTab('create')
  }

  // 同行监控「制作视频」：把文案写进创作草稿并重挂创作页，切到创作 Tab。
  const startCreateWithText = (text: string, video?: PendingReferenceVideo) => {
    const content = String(text || '').trim()
    if (!content) {
      showToast('文案为空，无法带入创作页')
      return
    }
    const draft = parseDraft(window.localStorage.getItem(CREATE_DRAFT_KEY)) || emptyDraft()
    const next: CreateDraft = { ...draft, prompt: content }
    try {
      const payload = serializeDraft(next)
      if (payload) window.localStorage.setItem(CREATE_DRAFT_KEY, payload)
    } catch {
      // 本地存储写入失败时仍切换页面，用户可手动粘贴。
    }
    setPendingRefVideo(video || null)
    setCreateKey((value) => value + 1)
    setStack([])
    setTab('create')
    showToast(video ? '文案和原视频已带入创作页，正在准备参考视频' : '文案已带入创作页，选好模型和素材后点生成')
  }

  function handleAction(action: HomeAction) {
    if (action.type === 'tab') {
      switchTab(action.tab)
      return
    }
    pushSub(action.route)
  }

  const homePage = (
    <section className="m-page m-home">
      <header className="m-hero">
        <div className="m-hero-top">
          <div className="m-brand">
            <div className="m-logo"><img src={dragonIcon} alt="" /></div>
            <div>
              <strong>卧龙AI</strong>
              <span>AI Video · 安卓版</span>
            </div>
          </div>
          <span className="m-ver">v{version || '…'}</span>
        </div>
        <p className="m-hero-tag">视频创作 · 同行爆款监控 · 一个 App 搞定</p>
        <div className="m-stats">
          <button onClick={() => pushSub({ name: 'peer', view: 'accounts' })}>
            <strong>{stats.accounts}</strong>
            <span>监控账号</span>
          </button>
          <button onClick={() => pushSub({ name: 'peer', view: 'home' })}>
            <strong>{stats.works}</strong>
            <span>监控作品</span>
          </button>
          <button onClick={() => switchTab('tasks')}>
            <strong>{stats.tasks}</strong>
            <span>创作任务</span>
          </button>
        </div>
      </header>

      <AccountCard variant="mobile" onOpenSettings={() => pushSub({ name: 'settings' })} onToast={showToast} />

      {HOME_SECTIONS.map((section) => (
        <section className="m-section" key={section.id}>
          <div className="m-section-head">
            <div>
              <h2>{section.title}</h2>
              <p>{section.subtitle}</p>
            </div>
          </div>
          <div className="m-grid">
            {section.items.map((item) => (
              <button
                key={item.id}
                className={`m-entry m-entry-${item.tint || 'cyan'}`}
                onClick={() => handleAction(item.action)}
              >
                {item.badge && (
                  <span className={`m-badge ${item.badge === 'HOT' ? 'hot' : 'new'}`}>{item.badge}</span>
                )}
                <span className="m-entry-icon"><Icon name={item.icon} size={22} /></span>
                <strong>{item.label}</strong>
                <span className="m-entry-desc">{item.desc}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </section>
  )

  const mePage = (
    <section className="m-page m-me">
      <header className="m-hero m-hero-me">
        <div className="m-hero-top">
          <div className="m-brand">
            <div className="m-logo"><img src={dragonIcon} alt="" /></div>
            <div>
              <strong>卧龙AI</strong>
              <span>安卓版 v{version || '…'}</span>
            </div>
          </div>
          <span className="m-ver">本机独立运行</span>
        </div>
        <p className="m-hero-tag">供应商 Key、任务与素材都保存在本机，不依赖电脑。</p>
      </header>

      <AccountCard variant="mobile" onOpenSettings={() => pushSub({ name: 'settings' })} onToast={showToast} />

      {ME_MENU.map((group) => (
        <div className="m-menu-group" key={group.title}>
          <span className="m-menu-title">{group.title}</span>
          <div className="m-card m-menu-card">
            {group.items.map((item) => (
              <button key={item.id} className="m-menu-item" onClick={() => handleAction(item.action)}>
                <span className="m-menu-icon"><Icon name={item.icon} size={19} /></span>
                <span className="m-menu-text">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                <Icon name="chevron" size={16} className="m-menu-arrow" />
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="m-foot-note">卧龙AI · 安卓版 v{version || '…'}</p>
    </section>
  )

  function renderSub() {
    if (!sub) return null
    if (sub.name === 'peer') {
      return (
        <PeerMonitor
          key={`${sub.view}-${sub.accountId || ''}-${sub.awemeId || ''}`}
          view={sub.view}
          accountId={sub.accountId}
          awemeId={sub.awemeId}
          onBack={back}
          onPush={pushSub}
          onCreateWithText={startCreateWithText}
          onToast={showToast}
        />
      )
    }
    const title = sub.name === 'settings' ? '设置' : sub.name === 'rights' ? '作品权属' : '关于与更新'
    return (
      <div className="m-sub-page">
        <div className="m-backbar">
          <button onClick={back}>
            <Icon name="back" size={18} />
            返回{title}
          </button>
        </div>
        {sub.name === 'settings' && (
          <SettingsPage onModelsChanged={() => setModelsVersion((value) => value + 1)} />
        )}
        {sub.name === 'rights' && <RightsPage />}
        {sub.name === 'about' && <AboutPage />}
      </div>
    )
  }

  return (
    <div className={`m-app${sub ? ' m-sub-open' : ''}`}>
      <main className="m-main">
        {/* 创作页常驻挂载：切到其它页面只隐藏，参考图/提示词等草稿不会丢 */}
        <div hidden={Boolean(sub) || tab !== 'create'}>
          <CreatePage
            key={createKey}
            onOpenTasks={() => switchTab('tasks')}
            onOpenSettings={() => pushSub({ name: 'settings' })}
            onBack={() => switchTab('home')}
            downloaded={downloaded}
            onDownloaded={markDownloaded}
            reuseTarget={reuseTarget}
            onReuseConsumed={() => setReuseTarget(null)}
            onReuse={startReuse}
            modelsVersion={modelsVersion}
            pendingRefVideo={pendingRefVideo}
            onPendingRefVideoConsumed={() => setPendingRefVideo(null)}
          />
        </div>
        {/* 作品（任务）页常驻挂载，切页不丢筛选和列表状态 */}
        <div hidden={Boolean(sub) || tab !== 'tasks'}>
          <TasksPage
            active={!sub && tab === 'tasks'}
            downloaded={downloaded}
            onDownloaded={markDownloaded}
            onReuse={startReuse}
          />
        </div>
        {!sub && tab === 'home' && homePage}
        {!sub && tab === 'me' && mePage}
        {sub && renderSub()}
      </main>

      {!sub && (
        <nav className="m-bottom">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.tab}
              className={tab === item.tab ? 'active' : ''}
              onClick={() => switchTab(item.tab)}
            >
              <Icon name={item.icon} size={22} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      {updateVisible && updateStatus && (
        <div className="m-update-mask">
          <div className="m-update-dialog" role="dialog" aria-modal="true" aria-label="应用更新">
            <div className="m-update-head">
              <span className="m-update-badge">发现新版本</span>
              <h3>v{updateStatus.version}</h3>
              <p>当前版本 v{version || '…'}，覆盖安装不会丢失本地数据</p>
            </div>
            {updateStatus.releaseNotes && (
              <div className="m-update-notes">{updateStatus.releaseNotes}</div>
            )}
            {updateStatus.downloading && updateStatus.progress && (
              <div className="m-update-progress">
                <div className="m-update-progress-meta">
                  <span>{updateStatus.progress.percent.toFixed(0)}%</span>
                  <span>
                    {formatSize(updateStatus.progress.transferred)} / {formatSize(updateStatus.progress.total)}
                    {updateStatus.progress.bytesPerSecond > 0
                      ? ` · ${formatSize(updateStatus.progress.bytesPerSecond)}/s`
                      : ''}
                  </span>
                </div>
                <div className="m-update-progress-bar">
                  <span style={{ width: `${Math.max(2, updateStatus.progress.percent)}%` }} />
                </div>
              </div>
            )}
            <p className={`m-update-state${updateStatus.error ? ' is-error' : ''}`}>
              {updateStatus.error
                ? updateStatus.error
                : updateStatus.installing
                  ? '正在调起系统安装器…'
                  : updateStatus.downloaded
                    ? '安装包已下载完成，点击「安装更新」即可覆盖安装。'
                    : updateStatus.downloading
                      ? '正在自动下载更新安装包，请稍候…'
                      : '准备下载更新安装包…'}
            </p>
            <div className="m-update-actions">
              {updateStatus.downloaded ? (
                <button
                  className="primary"
                  disabled={Boolean(updateStatus.installing)}
                  onClick={() => void window.video2.updater.install()}
                >
                  {updateStatus.installing ? '正在安装…' : '安装更新'}
                </button>
              ) : updateStatus.downloading ? (
                <button className="primary is-busy" disabled>
                  下载中{updateStatus.progress ? ` ${updateStatus.progress.percent.toFixed(0)}%` : '…'}
                </button>
              ) : (
                <button className="primary" onClick={() => void window.video2.updater.download()}>
                  {updateStatus.error ? '重试下载' : '立即更新'}
                </button>
              )}
              {!updateStatus.installing && (
                <button className="secondary" onClick={dismissUpdate}>
                  本次忽略
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {toast && <div className="m-toast">{toast}</div>}
    </div>
  )
}
