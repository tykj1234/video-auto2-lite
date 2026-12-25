// 作品详情（电脑版用弹窗打开）：封面、数据和作品文案；文案校对与改写在 TranscriptWorkbench 里。
import { useEffect, useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { copyText, errorText } from '../peerUi'
import { PeerHeader } from '../components/PeerHeader'
import { TranscriptWorkbench } from '../components/TranscriptWorkbench'
import type { PeerRewrite, PeerTranscript, PeerWork } from '../../../../shared/peerTypes'
import { formatCount, formatDuration, formatPublishTime } from '../../../../shared/peerPure'
import type { PendingReferenceVideo } from '../../../../shared/refVideo'

export function PeerDetail({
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
  // 文案和改写记录读一次就交给工作台，之后由工作台自己维护。
  const [loaded, setLoaded] = useState<{ transcript: PeerTranscript | null; rewrites: PeerRewrite[]; text: string } | null>(null)
  const [loading, setLoading] = useState(true)
  // AI 校对/改写的错误由工作台上报，显示在工作台的「AI 改写」卡片里。
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const result = await peer.detail(awemeId)
        if (!alive) return
        setVideo(result.video)
        setLoaded({
          transcript: result.transcript,
          rewrites: result.rewrites,
          text: result.transcript?.corrected_text || result.video.desc_text || '',
        })
        setError('')
      } catch (err) {
        if (alive) setError(errorText(err))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [awemeId])

  async function doCopy(content: string, label: string) {
    if (!content.trim()) {
      onToast('没有可复制的内容')
      return
    }
    const ok = await copyText(content)
    onToast(ok ? `${label}已复制` : '复制失败，请手动选中文字复制')
  }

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

      <TranscriptWorkbench
        key={awemeId}
        work={video}
        initialTranscript={loaded?.transcript ?? null}
        initialRewrites={loaded?.rewrites ?? []}
        initialText={loaded?.text ?? ''}
        error={error}
        onError={setError}
        onCreateWithText={onCreateWithText}
        onToast={onToast}
      />
    </div>
  )
}
