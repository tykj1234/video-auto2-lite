// 电脑版桌面壳：侧边栏导航 + 各页面挂载。创作、作品页常驻挂载，切页只隐藏，草稿和列表状态不丢。
// 页面组件（创作/作品/设置/权属/关于）在 pages/ 里，与移动端共用；本文件只属于电脑版。
import { useEffect, useRef, useState } from 'react'
import dragonIcon from './assets/dragon-icon.png'
import { AboutPage } from './pages/AboutPage'
import { AccountCard } from './pages/AccountCard'
import { CreatePage } from './pages/CreatePage'
import { RightsPage } from './pages/RightsPage'
import { SettingsPage } from './pages/SettingsPage'
import { TasksPage } from './pages/TasksPage'
import { parseDraft, serializeDraft, type CreateDraft } from '../../shared/draft'
import { formatChargedCents } from '../../shared/peerPure'
import type { VideoTask } from '../../shared/types'
import type { PendingReferenceVideo } from '../../shared/refVideo'
import PeerMonitor from './peer/PeerMonitor'
import { PeerRewritePage } from './peer/views/PeerRewritePage'
import { startPeerDailyScheduler } from './peer/core/peerSettings'
import { loadPeerEnv } from './peer/peerEnv'
import { UpdateDialog } from './UpdateDialog'
import './styles-peer.css'
import './styles-desktop.css'

// 创作页草稿常驻：存在本地，重新挂载、切页或重启都不会丢。键名与 CreatePage 一致。
const CREATE_DRAFT_KEY = 'video2:create-draft:v1'

type Tab = 'create' | 'tasks' | 'peer' | 'rewrite' | 'settings' | 'rights' | 'about'

const NAV_ITEMS: Array<{ tab: Tab; label: string }> = [
  { tab: 'create', label: '视频创作' },
  { tab: 'tasks', label: '任务记录' },
  { tab: 'peer', label: '同行监控' },
  { tab: 'rewrite', label: '爆款改写' },
  { tab: 'settings', label: '设置' },
  { tab: 'rights', label: '作品权属' },
  { tab: 'about', label: '关于与更新' },
]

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

export default function DesktopShell() {
  const [tab, setTab] = useState<Tab>('create')
  // 已下载任务共享给任务记录页和创作页右侧面板：任一处下载，两边都显示「打开文件夹」。
  const [downloaded, setDownloaded] = useState<Record<string, string>>({})
  const markDownloaded = (taskId: string, path: string) => {
    setDownloaded((current) => ({ ...current, [taskId]: path }))
  }
  // 复用：把任务内容填进创作页表单（编号保持不变，提交即覆盖原任务）。
  const [reuseTarget, setReuseTarget] = useState<{ task: VideoTask; number: number } | null>(null)
  // 设置页保存或启用模型后递增，通知创作页重新拉取模型下拉。
  const [modelsVersion, setModelsVersion] = useState(0)
  // 同行监控「制作视频」带入文案后递增，强制创作页重新挂载以读取新草稿。
  const [createKey, setCreateKey] = useState(0)
  const [pendingRefVideo, setPendingRefVideo] = useState<PendingReferenceVideo | null>(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number | undefined>(undefined)

  const startReuse = (task: VideoTask, number: number) => {
    // 覆盖后旧产物就作废了，清掉这条任务的下载记录，避免重新生成后还显示旧文件。
    if (task.status === 'succeeded') {
      setDownloaded((current) => {
        if (!(task.id in current)) return current
        const next = { ...current }
        delete next[task.id]
        return next
      })
    }
    setReuseTarget({ task, number })
    setTab('create')
  }

  function showToast(message: string) {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2800)
  }

  useEffect(() => {
    return () => window.clearTimeout(toastTimer.current)
  }, [])

  // 每日 08:00 自动同步（同行监控设置里开启后生效）。
  useEffect(() => {
    startPeerDailyScheduler()
  }, [])

  useEffect(() => {
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ ok_count?: number; fail_count?: number; charged_cents?: number }>).detail || {}
      const fail = Number(detail.fail_count || 0)
      const charged = formatChargedCents(detail.charged_cents)
      showToast(`每日 08:00 自动同步完成：成功 ${Number(detail.ok_count || 0)} 个${fail ? `，失败 ${fail} 个` : ''}${charged ? `，扣费 ${charged}` : ''}`)
    }
    window.addEventListener('video2:peer-synced', onSynced)
    return () => window.removeEventListener('video2:peer-synced', onSynced)
  }, [])

  // 首次加载一次运行环境；进入同行监控、爆款改写或改过供应商后重新加载，费用预估才跟着当前供应商走。
  const isPeerTab = tab === 'peer' || tab === 'rewrite'
  useEffect(() => {
    void loadPeerEnv()
  }, [isPeerTab, modelsVersion])

  // 同行监控「制作视频」：把文案写进创作草稿并重挂创作页，切到创作页。
  function startCreateWithText(text: string, video?: PendingReferenceVideo) {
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
    setTab('create')
    showToast(video ? '文案和原视频已带入创作页，正在准备参考视频' : '文案已带入创作页，选好模型和素材后点生成')
  }

  return (
    <div
      className="app-shell"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <aside className="sidebar">
        <div className="brand">
          <div className="logo"><img src={dragonIcon} alt="" /></div>
          <div><strong>卧龙AI</strong><span>AI Video</span></div>
        </div>
        <nav>
          {NAV_ITEMS.map((item) => (
            <button
              key={item.tab}
              className={tab === item.tab ? 'active' : ''}
              onClick={() => setTab(item.tab)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        {/* 侧边栏底部账号卡片：登录状态、余额、充值与刷新，点一下进设置页 */}
        <div className="sidebar-account">
          <AccountCard variant="sidebar" onOpenSettings={() => setTab('settings')} onToast={showToast} />
        </div>
      </aside>
      <main className="content">
        {/* 创作页常驻挂载：切到其它页面时只隐藏，参考图/提示词等草稿不会丢 */}
        <div hidden={tab !== 'create'}>
          <CreatePage
            key={createKey}
            onOpenTasks={() => setTab('tasks')}
            onOpenSettings={() => setTab('settings')}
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
        {/* 任务页同样常驻挂载，切换页签不会丢掉筛选和列表状态 */}
        <div hidden={tab !== 'tasks'}>
          <TasksPage
            active={tab === 'tasks'}
            downloaded={downloaded}
            onDownloaded={markDownloaded}
            onReuse={startReuse}
          />
        </div>
        {/* 同行监控、爆款改写常驻挂载：切去创作页再回来，选中的账号和已粘贴的文案都还在 */}
        <div hidden={tab !== 'peer'}>
          <PeerMonitor
            onOpenProviderSettings={() => setTab('settings')}
            onOpenRewrite={() => setTab('rewrite')}
            onCreateWithText={startCreateWithText}
            onToast={showToast}
          />
        </div>
        {/* 包裹层不能带样式类：.peer-page 的 display 会压过 hidden 属性，页面就藏不住 */}
        <div hidden={tab !== 'rewrite'}>
          <div className="peer-page peer-rewrite">
            <PeerRewritePage onCreateWithText={startCreateWithText} onToast={showToast} />
          </div>
        </div>
        {tab === 'settings' && (
          <SettingsPage onModelsChanged={() => setModelsVersion((current) => current + 1)} />
        )}
        {tab === 'rights' && <RightsPage />}
        {tab === 'about' && <AboutPage />}
      </main>

      <UpdateDialog />
      {toast && <div className="app-toast">{toast}</div>}
    </div>
  )
}
