// 任务记录页（两端共用）：任务列表、筛选、预览、下载。
import { useEffect, useState } from 'react'
import type { VideoTask } from '../../../shared/types'
import { isMobileClient, errorText, cny } from './common'
import { STATUS_TEXT, taskNumberMap, MessageText, TaskErrorBlock } from './taskUi'

function videoUrlExpired(url?: string | null): boolean {
  if (!url) return false
  try {
    const params = new URL(url).searchParams
    const rawDate = params.get('X-Tos-Date') || ''
    const expires = Number(params.get('X-Tos-Expires') || 0)
    if (!rawDate || !expires) return false
    const match = rawDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/)
    if (!match) return false
    const signedAt = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    )
    return signedAt + expires * 1000 <= Date.now()
  } catch {
    return false
  }
}


function waitMediaEvent(target: HTMLMediaElement, event: string, timeoutMs = 12000) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('读取视频首帧超时'))
    }, timeoutMs)
    const onDone = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('无法读取视频首帧'))
    }
    const cleanup = () => {
      window.clearTimeout(timer)
      target.removeEventListener(event, onDone)
      target.removeEventListener('error', onError)
    }
    target.addEventListener(event, onDone, { once: true })
    target.addEventListener('error', onError, { once: true })
  })
}


async function createVideoThumbnail(bytes: ArrayBuffer): Promise<string> {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
  const video = document.createElement('video')
  video.src = url
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  try {
    await waitMediaEvent(video, 'loadedmetadata')
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    video.currentTime = duration > 0.3 ? Math.min(1, Math.max(0.1, duration / 5)) : 0
    await waitMediaEvent(video, 'seeked').catch(() => undefined)
    const width = 320
    const height = Math.max(1, Math.round(width * (video.videoHeight || 9) / (video.videoWidth || 16)))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')?.drawImage(video, 0, 0, width, height)
    return canvas.toDataURL('image/jpeg', 0.72)
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}


export function TasksPage({
  downloaded,
  onDownloaded,
  onReuse,
  active = true,
}: {
  downloaded: Record<string, string>
  onDownloaded: (taskId: string, path: string) => void
  onReuse: (task: VideoTask, number: number) => void
  active?: boolean
}) {
  const [tasks, setTasks] = useState<VideoTask[]>([])
  const taskNo = taskNumberMap(tasks)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [previewing, setPreviewing] = useState('')
  const [preview, setPreview] = useState<{ taskId: string; url: string } | null>(null)
  const [detailTask, setDetailTask] = useState<VideoTask | null>(null)
  const [recovering, setRecovering] = useState('')
  const [downloading, setDownloading] = useState('')
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbsBusy, setThumbsBusy] = useState(false)

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url)
    }
  }, [preview])

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try {
      const result = await window.video2.api.tasks()
      setTasks(result.tasks)
      setDetailTask((current) => current
        ? result.tasks.find((task: VideoTask) => task.id === current.id) || current
        : null)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // 页面常驻挂载：切走时停止轮询但保留筛选和列表状态，切回立即刷新。
  useEffect(() => {
    if (!active) return
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [active])

  async function download(taskId: string) {
    if (downloading === taskId) return
    setDownloading(taskId)
    setMessage(isMobileClient() ? '正在准备视频，请稍候…' : '正在下载视频…')
    try {
      const path = await window.video2.api.downloadTask(taskId)
      onDownloaded(taskId, path)
      setMessage(`已下载：${path}`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setDownloading('')
    }
  }

  async function recover(taskId: string, refreshUrl = false) {
    setRecovering(taskId)
    setMessage('')
    try {
      const result = await window.video2.api.recoverTask(taskId, refreshUrl)
      setDetailTask(result.task)
      await load()
      if (result.status === 'succeeded') {
        setMessage(
          result.recovered
            ? '上游任务已完成，成片已捞回'
            : refreshUrl ? '视频地址已刷新' : '视频地址已获取',
        )
      }
      else if (result.status === 'failed') setMessage('上游任务确认失败')
      else setMessage(`上游任务仍在 ${result.status}，请稍后再核对`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setRecovering('')
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      setMessage(`${label}已复制`)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function openVideoUrl(url: string) {
    try {
      await window.video2.app.openExternal(url)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function loadThumbnails() {
    const targets = tasks.filter((task) => task.status === 'succeeded').slice(0, 6)
    if (targets.length === 0) {
      setMessage('暂无可生成缩略图的成片')
      return
    }
    setThumbsBusy(true)
    setMessage('正在读取最近成片首帧…')
    try {
      const created: Record<string, string> = {}
      for (const task of targets) {
        if (thumbs[task.id]) continue
        try {
          const bytes = await window.video2.api.previewTask(task.id)
          created[task.id] = await createVideoThumbnail(bytes)
          setThumbs((current) => ({ ...current, [task.id]: created[task.id] }))
        } catch {
          // 单条失败不影响其它成片。
        }
      }
      setMessage(`缩略图已加载 ${Object.keys(created).length} 条`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setThumbsBusy(false)
    }
  }

  async function showPreview(taskId: string) {
    setPreviewing(taskId)
    setMessage('')
    try {
      const bytes = await window.video2.api.previewTask(taskId)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      setPreview({ taskId, url })
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setPreviewing('')
    }
  }

  function closePreview() {
    setPreview(null)
  }

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>任务记录</h1>
          <p>查看生成状态、失败原因和下载成片。</p>
        </div>
        <button className="secondary" onClick={() => load()} disabled={loading}>{loading ? '刷新中…' : '刷新'}</button>
      </div>
      {message && <div className="message"><MessageText text={message} /></div>}

      {!isMobileClient() && tasks.some((task) => task.status === 'succeeded') && (
        <div className="gallery card">
          <div className="gallery-head">
            <div>
              <strong>最近成片</strong>
              <span>最多加载最近 6 条视频的首帧缩略图</span>
            </div>
            <button className="secondary" onClick={loadThumbnails} disabled={thumbsBusy}>
              {thumbsBusy ? '读取中…' : '加载缩略图'}
            </button>
          </div>
          <div className="thumb-grid">
            {tasks.filter((task) => task.status === 'succeeded').slice(0, 6).map((task) => (
              <button className="thumb-card" key={task.id} onClick={() => showPreview(task.id)}>
                {thumbs[task.id]
                  ? <img src={thumbs[task.id]} alt={task.model} />
                  : <div className="thumb-placeholder">点击加载缩略图</div>}
                <span>{task.model}</span>
                <small>{task.duration}s · {task.aspect_ratio}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="task-list">
        {tasks.map((task) => (
          <article
            className="card task-card"
            key={task.id}
            onClick={() => setDetailTask(task)}
            title="点击查看任务详情"
          >
            <div className="task-top">
              <div className="task-title">
                <span className="task-no">#{taskNo[task.id]}</span>
                <strong>{task.model}</strong>
              </div>
              <span className={`status status-${task.status}`}>{STATUS_TEXT[task.status]}</span>
            </div>
            <p>{task.prompt}</p>
            <div className="task-meta">
              <span>{task.duration}s</span>
              <span>{task.aspect_ratio}</span>
              <span>{task.resolution}</span>
              <span>{task.reference_ids.length} 张参考图</span>
              {task.reference_video_ids?.length > 0 && <span>{task.reference_video_ids.length} 个参考视频</span>}
              {task.reference_audio_ids?.length > 0 && <span>{task.reference_audio_ids.length} 段参考音频</span>}
              {Number(task.total_tokens || 0) > 0 && <span>{task.total_tokens} tokens</span>}
              {Number(task.total_seconds || 0) > 0 && <span>计费 {Number(task.total_seconds).toFixed(1)} 秒</span>}
              {task.cost_estimate != null && <span>约 {cny(Number(task.cost_estimate))}</span>}
              {Number(task.attempts || 0) > 1 && <span>第 {task.attempts} 次尝试</span>}
            </div>
            {task.error && <div className="error">{task.error}</div>}
            <div className="task-actions" onClick={(event) => event.stopPropagation()}>
              <button className="secondary" onClick={() => setDetailTask(task)}>详情</button>
              {task.status === 'failed' && task.provider_task_id && (
                <button className="secondary" onClick={() => recover(task.id)} disabled={recovering === task.id}>
                  {recovering === task.id ? '捞回中…' : '手动捞回'}
                </button>
              )}
              <button
                className="secondary"
                onClick={() => onReuse(task, taskNo[task.id])}
                title="把提示词和素材填回创作页，提交会覆盖这条任务并重新排队，编号不变"
              >
                复用
              </button>
              {task.status === 'succeeded' && (
                <>
                  <button className="secondary" onClick={() => showPreview(task.id)} disabled={previewing === task.id}>
                    {previewing === task.id ? '加载中…' : '预览'}
                  </button>
                  <button
                    className={`primary${downloading === task.id ? ' is-busy' : ''}`}
                    onClick={() => download(task.id)}
                    disabled={downloading === task.id}
                  >
                    {downloading === task.id ? '下载中…' : '下载视频'}
                  </button>
                  {task.video_url && !videoUrlExpired(task.video_url) && (
                    <button
                      className="secondary"
                      onClick={() => openVideoUrl(task.video_url!)}
                      title="上游临时签名地址，通常 24 小时有效"
                    >
                      视频地址
                    </button>
                  )}
                  {downloaded[task.id] && (
                    <button
                      className="secondary"
                      onClick={() => window.video2.app.showInFolder(downloaded[task.id])}
                    >
                      {isMobileClient() ? '打开视频' : '打开文件夹'}
                    </button>
                  )}
                </>
              )}
            </div>
          </article>
        ))}
        {tasks.length === 0 && <div className="card empty">暂无任务</div>}
      </div>

      {preview && (
        <div className="preview-overlay" onClick={closePreview}>
          <div className="preview-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>视频预览</strong>
              <button className="secondary" onClick={closePreview}>关闭</button>
            </div>
            <video src={preview.url} controls autoPlay playsInline />
            <small>{preview.taskId}</small>
          </div>
        </div>
      )}

      {detailTask && (
        <div className="preview-overlay" onClick={() => setDetailTask(null)}>
          <div className="preview-dialog detail-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>任务详情</strong>
              <button className="secondary" onClick={() => setDetailTask(null)}>关闭</button>
            </div>
            {detailTask.error && <TaskErrorBlock message={detailTask.error} />}
            <div className="detail-grid">
              <span>任务 ID</span>
              <div><code>{detailTask.id}</code><button className="link-button" onClick={() => copyText(detailTask.id, '任务 ID')}>复制</button></div>
              <span>状态</span><strong>{STATUS_TEXT[detailTask.status]}</strong>
              <span>模型</span><strong>{detailTask.model}</strong>
              <span>供应商</span><strong>{detailTask.provider_name || '—'}</strong>
              <span>创建时间</span><strong>{detailTask.created_at}</strong>
              <span>开始时间</span><strong>{detailTask.started_at || '—'}</strong>
              <span>结束时间</span><strong>{detailTask.finished_at || '—'}</strong>
              <span>尝试次数</span><strong>{detailTask.attempts || 0}</strong>
              <span>上游任务 ID</span>
              <div>
                <code>{detailTask.provider_task_id || '—'}</code>
                {detailTask.provider_task_id && <button className="link-button" onClick={() => copyText(detailTask.provider_task_id!, '上游任务 ID')}>复制</button>}
              </div>
              <span>服务端缓存</span>
              <div>
                <code>{detailTask.output_path || '—'}</code>
                {detailTask.output_path && <button className="link-button" onClick={() => copyText(detailTask.output_path!, '缓存路径')}>复制</button>}
              </div>
              <span>视频地址</span>
              <div>
                <code>{detailTask.video_url || '—'}</code>
                {detailTask.video_url && (
                  <>
                    <button className="link-button" onClick={() => copyText(detailTask.video_url!, '视频地址')}>复制</button>
                    {videoUrlExpired(detailTask.video_url)
                      ? <span className="expired-label">已过期</span>
                      : <button className="link-button" onClick={() => openVideoUrl(detailTask.video_url!)}>打开</button>}
                  </>
                )}
              </div>
            </div>
            <div className="path-hint" style={{ marginTop: 0 }}>
              服务端缓存用于预览和下载；点击“下载视频”后保存到设置中的输出目录。
            </div>
            {detailTask.video_url && (
              <div className="path-hint" style={{ marginTop: 0 }}>
                视频地址是上游临时签名地址，通常 24 小时有效；过期后请使用本地预览或下载，缓存不受影响。
              </div>
            )}
            {detailTask.status === 'failed' && !detailTask.provider_task_id && (
              <div className="path-hint" style={{ marginTop: 0 }}>
                该任务没有上游任务 ID，无法手动捞回；可以直接重试。
              </div>
            )}
            {detailTask.provider_task_id && (detailTask.status === 'failed' || !detailTask.video_url) && (
              <div className="actions">
                <button className="secondary" onClick={() => recover(detailTask.id)} disabled={recovering === detailTask.id}>
                  {recovering === detailTask.id
                    ? '捞回中…'
                    : detailTask.status === 'failed' ? '手动捞回' : '获取视频地址'}
                </button>
              </div>
            )}
            <label className="field">
              <span>提示词</span>
              <textarea className="detail-prompt" value={detailTask.prompt} readOnly rows={4} />
            </label>
            <div className="detail-usage">
              <span>usage</span>
              <pre>{JSON.stringify(detailTask.usage || {}, null, 2)}</pre>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
