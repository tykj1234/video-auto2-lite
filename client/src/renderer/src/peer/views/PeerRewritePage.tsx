// 爆款改写（侧边栏独立页面）：粘贴抖音链接 → 解析作品 → 文案校对 → AI 改写。
import { useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { copyText, errorText } from '../peerUi'
import { EmptyState } from '../components/EmptyState'
import { PeerHeader } from '../components/PeerHeader'
import { TranscriptWorkbench } from '../components/TranscriptWorkbench'
import type { PeerRewrite, PeerTranscript, PeerWork } from '../../../../shared/peerTypes'
import { formatDuration } from '../../../../shared/peerPure'
import type { PendingReferenceVideo } from '../../../../shared/refVideo'

export function PeerRewritePage({
  onCreateWithText,
  onToast,
}: {
  onCreateWithText: (text: string, video?: PendingReferenceVideo) => void
  onToast: (message: string) => void
}) {
  const [input, setInput] = useState('')
  const [resolving, setResolving] = useState(false)
  const [work, setWork] = useState<PeerWork | null>(null)
  // 文案和改写记录读一次就交给工作台，之后由工作台自己维护。
  const [loaded, setLoaded] = useState<{ transcript: PeerTranscript | null; rewrites: PeerRewrite[]; text: string } | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  // 每解析成功一次加一，给工作台换 key：文案、改写记录、实际用量都回到刚读到的状态。
  const [parsedCount, setParsedCount] = useState(0)
  const [transcribing, setTranscribing] = useState(false)
  // 解析链接和 AI 校对/改写的错误都显示在链接表单下面；工作台通过 onError 上报。
  const [error, setError] = useState('')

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
    onToast('无法读取剪贴板，请按 Ctrl+V 粘贴')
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
      const result = await peer.resolve(link)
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
      const imported = await peer.importWork(result.work || fallback)
      setWork(imported)
      setLoaded(null)
      setLoadingDetail(true)
      try {
        const detail = await peer.detail(imported.aweme_id)
        setLoaded({
          transcript: detail.transcript,
          rewrites: detail.rewrites,
          text: detail.transcript?.corrected_text || detail.video.desc_text || '',
        })
      } finally {
        setLoadingDetail(false)
      }
      setParsedCount((value) => value + 1)
      onToast(result.resolved_by === 'local'
        ? '接口未解析出，已用本机解析成功，可开始提取文案'
        : (result.work?.desc_text ? '解析成功，可开始提取文案' : '解析成功'))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setResolving(false)
    }
  }

  async function doCopy(content: string, label: string) {
    if (!content.trim()) {
      onToast('没有可复制的内容')
      return
    }
    const ok = await copyText(content)
    onToast(ok ? `${label}已复制` : '复制失败，请手动选中文字复制')
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="爆款改写" subtitle="粘贴抖音链接 · 提取文案 · AI 校对 · 改写" />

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
          {resolving ? '解析中…' : work ? '重新解析链接' : '解析链接'}
        </button>
        {error && <div className="p-error">{error}</div>}
        <p className="p-hint">解析优先走供应商作品详情接口（未收录不扣费）；接口未收录或解析失败时自动改用本机解析抖音页面，不扣接口费。解析成功后可粘贴或本机提取文案，再 AI 校对、AI 改写。</p>
      </div>

      {!work && !loadingDetail && (
        <EmptyState
          icon="magic"
          title="粘贴链接开始改写"
          desc="复制抖音视频分享链接粘贴到上方，解析后粘贴口播文案，再一键 AI 校对与改写。"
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

          <TranscriptWorkbench
            key={`${work.aweme_id}:${parsedCount}`}
            work={work}
            initialTranscript={loaded?.transcript ?? null}
            initialRewrites={loaded?.rewrites ?? []}
            initialText={loaded?.text ?? work.desc_text ?? ''}
            onError={setError}
            onTranscribingChange={setTranscribing}
            onCreateWithText={onCreateWithText}
            onToast={onToast}
          />
        </>
      )}
    </div>
  )
}
