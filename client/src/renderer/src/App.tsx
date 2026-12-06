import { useEffect, useState } from 'react'
import type {
  ClientSettings,
  GeneratorInfo,
  ModelPricing,
  ReferenceImage,
  RelayModel,
  RelaySettings,
  UpdateStatus,
  VideoTask,
} from '../../shared/types'

type Tab = 'create' | 'tasks' | 'settings' | 'about'

const STATUS_TEXT: Record<VideoTask['status'], string> = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

function errorText(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  void window.video2.app.log('error', 'ui', text).catch(() => undefined)
  return text
}

function cny(value: number) {
  return `¥${value.toFixed(2).replace(/\.?0+$/, '')}`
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

function priceDetail(pricing: ModelPricing | null | undefined, duration: number, resolution: string) {
  if (!pricing) return ''
  if (pricing.mode === 'per_second') {
    const unit = pricing.by_resolution?.[resolution] ?? pricing.amount ?? 0
    return `按秒计价：${cny(unit)}/秒，当前 ${duration} 秒约 ${cny(unit * duration)}`
  }
  if (pricing.mode === 'per_request') {
    return `按次计价：${cny(pricing.amount || 0)}/次`
  }
  if (pricing.estimate_5s) {
    return `按 Token 计费：${duration} 秒约 ${cny(pricing.estimate_5s * duration / 5)}（估算，实际以账单为准）`
  }
  return `按 Token 计费：${cny(pricing.price_1k || 0)}/1K Token，实际以账单为准`
}

function CreatePage() {
  const [generators, setGenerators] = useState<GeneratorInfo[]>([])
  const [generatorKind, setGeneratorKind] = useState('fengping')
  const [model, setModel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [duration, setDuration] = useState(5)
  const [aspectRatio, setAspectRatio] = useState('9:16')
  const [resolution, setResolution] = useState('720p')
  const [references, setReferences] = useState<ReferenceImage[]>([])
  const [videos, setVideos] = useState<ReferenceImage[]>([])
  const [audios, setAudios] = useState<ReferenceImage[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const generator = generators.find((item) => item.kind === generatorKind) || generators[0]
  const modelInfo = generator?.models.find((item) => item.value === model)
  const videoCap = modelInfo?.ref_video_cap || 0
  const audioCap = modelInfo?.ref_audio_cap || 0

  useEffect(() => {
    window.video2.api.models().then((result) => {
      setGenerators(result.models)
      const first = result.models[0]
      if (first) {
        setGeneratorKind(first.kind)
        setModel(first.models[0]?.value || '')
        setDuration(first.models[0]?.durations?.[0] || first.duration_steps?.[0] || 5)
        setAspectRatio(first.aspect_ratios?.[0] || '9:16')
        setResolution(first.resolutions?.[0] || '720p')
      }
    }).catch((error) => setMessage(errorText(error)))
  }, [])

  async function selectReferences() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectReferences()
      const uploaded: ReferenceImage[] = []
      for (const path of paths) uploaded.push(await window.video2.api.uploadReference(path))
      setReferences((current) => [...current, ...uploaded])
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectVideos() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectVideos()
      const uploaded: ReferenceImage[] = []
      for (const path of paths) uploaded.push(await window.video2.api.uploadReferenceVideo(path))
      setVideos((current) => [...current, ...uploaded].slice(0, videoCap))
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectAudios() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectAudios()
      const uploaded: ReferenceImage[] = []
      for (const path of paths) uploaded.push(await window.video2.api.uploadReferenceAudio(path))
      setAudios((current) => [...current, ...uploaded].slice(0, audioCap))
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (!prompt.trim()) {
      setMessage('请先填写画面描述')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const created = await window.video2.api.createTask({
        prompt,
        model,
        duration,
        aspect_ratio: aspectRatio,
        resolution,
        reference_ids: references.map((item) => item.reference_id),
        reference_video_ids: videoCap ? videos.map((item) => item.reference_id) : [],
        reference_audio_ids: audioCap ? audios.map((item) => item.reference_id) : [],
      })
      setPrompt('')
      setReferences([])
      setVideos([])
      setAudios([])
      setMessage(`任务已提交：${created.task_id}。可以直接继续提交下一条。`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page">
      <div className="page-head">
        <div>
          <h1>视频创作</h1>
          <p>上传参考图，描述画面，选择模型后提交生成。</p>
        </div>
        <span className="pill">Lite</span>
      </div>

      <div className="create-layout">
        <div className="card form-card">
          <label className="field">
            <span>生成渠道</span>
            <select value={generatorKind} onChange={(event) => {
              const kind = event.target.value
              setGeneratorKind(kind)
              const next = generators.find((item) => item.kind === kind)
              setModel(next?.models[0]?.value || '')
              setDuration(next?.models[0]?.durations?.[0] || 5)
            }}>
              {generators.map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)}
            </select>
          </label>

          <label className="field">
            <span>模型</span>
            <select value={model} onChange={(event) => {
              const nextModel = event.target.value
              const nextInfo = generator?.models.find((item) => item.value === nextModel)
              setModel(nextModel)
              if (!nextInfo?.durations?.includes(duration)) {
                setDuration(nextInfo?.durations?.[0] || 5)
              }
            }}>
              {generator?.models.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}{item.pricing ? ` · ${item.pricing.label}` : ''}
                </option>
              ))}
            </select>
          </label>
          {generator && generator.models.length === 0 && (
            <div className="notice">
              尚未同步模型。请先到“设置 → 中转 API”配置地址和 Key，拉取模型并勾选保存。
            </div>
          )}
          {modelInfo?.pricing && (
            <div className="price-hint">{priceDetail(modelInfo.pricing, duration, resolution)}</div>
          )}

          <div className="field-row">
            <label className="field">
              <span>时长</span>
              <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
                {(modelInfo?.durations?.length
                  ? modelInfo.durations
                  : generator?.duration_steps || generator?.durations || [5, 10, 15]
                ).map((value) => (
                  <option key={value} value={value}>{value} 秒</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>画面比例</span>
              <select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value)}>
                {(generator?.aspect_ratios || ['9:16', '16:9', '1:1']).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>清晰度</span>
              <select value={resolution} onChange={(event) => setResolution(event.target.value)}>
                {(generator?.resolutions || ['720p']).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="reference-head">
            <div>
              <strong>参考图</strong>
              <span>最多 {modelInfo?.ref_image_cap || generator?.ref_image_cap || 9} 张，总计不超过 20MB</span>
            </div>
            <button className="secondary" onClick={selectReferences} disabled={busy}>上传图片</button>
          </div>
          <div className="reference-grid">
            {references.map((item, index) => (
              <div className="reference-item" key={item.reference_id}>
                {item.preview && <img src={item.preview} alt={`图片${index + 1}`} />}
                <span>图片{index + 1}</span>
                <small>{item.filename}</small>
                <button onClick={() => setReferences((current) => current.filter((ref) => ref.reference_id !== item.reference_id))}>移除</button>
              </div>
            ))}
            {references.length === 0 && <div className="empty-reference">尚未上传参考图</div>}
          </div>

          <div className="reference-head">
            <div>
              <strong>参考视频</strong>
              <span>
                {videoCap
                  ? `最多 ${videoCap} 个，单条 ≤15 秒、总时长 ≤15 秒，像素不低于 480P`
                  : '当前模型不支持参考视频'}
              </span>
            </div>
            <button
              className="secondary"
              onClick={selectVideos}
              disabled={busy || !videoCap || videos.length >= videoCap}
            >
              上传视频
            </button>
          </div>
          <div className="reference-grid media-grid">
            {videos.map((item, index) => (
              <div className="reference-item" key={item.reference_id}>
                <span>视频{index + 1}</span>
                <small>{item.filename}</small>
                <button onClick={() => setVideos((current) => current.filter((ref) => ref.reference_id !== item.reference_id))}>移除</button>
              </div>
            ))}
            {videos.length === 0 && <div className="empty-reference">{videoCap ? '尚未上传参考视频' : '不可用'}</div>}
          </div>

          <div className="reference-head">
            <div>
              <strong>参考音频</strong>
              <span>
                {audioCap
                  ? `最多 ${audioCap} 段，WAV/MP3，每段 2–15 秒、合计 ≤15 秒，必须搭配参考图`
                  : '当前模型不支持参考音频'}
              </span>
            </div>
            <button
              className="secondary"
              onClick={selectAudios}
              disabled={busy || !audioCap || audios.length >= audioCap}
            >
              上传音频
            </button>
          </div>
          <div className="reference-grid media-grid">
            {audios.map((item, index) => (
              <div className="reference-item" key={item.reference_id}>
                <span>音频{index + 1}</span>
                <small>{item.filename}</small>
                <button onClick={() => setAudios((current) => current.filter((ref) => ref.reference_id !== item.reference_id))}>移除</button>
              </div>
            ))}
            {audios.length === 0 && <div className="empty-reference">{audioCap ? '尚未上传参考音频' : '不可用'}</div>}
          </div>

          <label className="field">
            <span>画面描述</span>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="描述主体、动作、镜头、光线和风格。可使用 @图片1、@视频1、@音频1 引用参考素材。"
              rows={7}
            />
          </label>

          {message && <div className="message">{message}</div>}
          <button className="primary submit" onClick={submit} disabled={busy || !model}>
            {busy ? '处理中…' : '提交生成'}
          </button>
        </div>

        <aside className="card tips-card">
          <h2>使用建议</h2>
          <ul>
            <li>人物、商品、场景图分开上传，效果更稳定。</li>
            <li>提示词中按顺序使用 @图片1、@图片2。</li>
            <li>首版只做参考图生视频，不包含文案、图片和声音生成。</li>
            <li>任务提交后可在“任务记录”查看进度和下载成片。</li>
          </ul>
        </aside>
      </div>
    </section>
  )
}

function TasksPage() {
  const [tasks, setTasks] = useState<VideoTask[]>([])
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [previewing, setPreviewing] = useState('')
  const [preview, setPreview] = useState<{ taskId: string; url: string } | null>(null)
  const [downloaded, setDownloaded] = useState<Record<string, string>>({})
  const [detailTask, setDetailTask] = useState<VideoTask | null>(null)
  const [recovering, setRecovering] = useState('')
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

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [])

  async function retry(taskId: string) {
    try {
      await window.video2.api.retryTask(taskId)
      await load()
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function download(taskId: string) {
    try {
      const path = await window.video2.api.downloadTask(taskId)
      setDownloaded((current) => ({ ...current, [taskId]: path }))
      setMessage(`已下载：${path}`)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function recover(taskId: string) {
    setRecovering(taskId)
    setMessage('')
    try {
      const result = await window.video2.api.recoverTask(taskId)
      setDetailTask(result.task)
      await load()
      if (result.status === 'succeeded') setMessage('上游任务已完成，成片已捞回')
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
      {message && <div className="message">{message}</div>}

      {tasks.some((task) => task.status === 'succeeded') && (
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
          <article className="card task-card" key={task.id}>
            <div className="task-top">
              <div>
                <strong>{task.model}</strong>
                <small>{task.id}</small>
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
            <div className="task-actions">
              <button className="secondary" onClick={() => setDetailTask(task)}>详情</button>
              {task.status === 'failed' && (
                task.provider_task_id ? (
                  <button className="secondary" onClick={() => recover(task.id)} disabled={recovering === task.id}>
                    {recovering === task.id ? '核对中…' : '核对上游'}
                  </button>
                ) : (
                  <button className="secondary" onClick={() => retry(task.id)}>重试</button>
                )
              )}
              {task.status === 'succeeded' && (
                <>
                  <button className="secondary" onClick={() => showPreview(task.id)} disabled={previewing === task.id}>
                    {previewing === task.id ? '加载中…' : '预览'}
                  </button>
                  <button className="primary" onClick={() => download(task.id)}>下载视频</button>
                  {downloaded[task.id] && (
                    <button className="secondary" onClick={() => window.video2.app.showInFolder(downloaded[task.id])}>
                      打开文件夹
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
              <span>服务端路径</span>
              <div>
                <code>{detailTask.output_path || '—'}</code>
                {detailTask.output_path && <button className="link-button" onClick={() => copyText(detailTask.output_path!, '路径')}>复制</button>}
              </div>
            </div>
            <label className="field">
              <span>提示词</span>
              <textarea value={detailTask.prompt} readOnly rows={4} />
            </label>
            {detailTask.error && <div className="error">{detailTask.error}</div>}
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

function SettingsPage() {
  const [settings, setSettings] = useState<ClientSettings>({ serverUrl: '', accessToken: '', downloadDir: '' })
  const [relay, setRelay] = useState<RelaySettings | null>(null)
  const [relayBaseUrl, setRelayBaseUrl] = useState('')
  const [relayApiKey, setRelayApiKey] = useState('')
  const [providerName, setProviderName] = useState('当前中转')
  const [providerType, setProviderType] = useState<'fengping' | 'generic'>('fengping')
  const [relayModels, setRelayModels] = useState<string[]>([])
  const [modelCandidates, setModelCandidates] = useState<RelayModel[]>([])
  const [selectedModels, setSelectedModels] = useState<string[]>([])
  const [logPath, setLogPath] = useState('')
  const [clientMessage, setClientMessage] = useState('')
  const [relayMessage, setRelayMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function loadRelay() {
    const current = await window.video2.api.relaySettings()
    setRelay(current)
    setRelayBaseUrl(current.base_url)
    setRelayApiKey('')
    setProviderName(current.provider_name || '当前中转')
    setProviderType(current.provider_type || 'fengping')
    setRelayModels(current.model_ids)
    setSelectedModels(current.model_ids)
    return current
  }

  useEffect(() => {
    window.video2.app.logPath().then(setLogPath).catch(() => undefined)
    window.video2.settings.get()
      .then(async (saved) => {
        setSettings(saved)
        if (saved.accessToken) await loadRelay()
      })
      .catch((error) => setClientMessage(errorText(error)))
  }, [])

  async function persistClient() {
    const saved = await window.video2.settings.save(settings)
    setSettings(saved)
    return saved
  }

  async function save() {
    setBusy(true)
    setClientMessage('')
    try {
      await persistClient()
      setClientMessage('客户端连接设置已保存')
    } catch (error) {
      setClientMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function test() {
    setBusy(true)
    setClientMessage('')
    try {
      await persistClient()
      const [result, appVersion] = await Promise.all([
        window.video2.api.health(),
        window.video2.app.version(),
      ])
      const serverCore = result.version.split('.').slice(0, 2).join('.')
      const clientCore = appVersion.split('.').slice(0, 2).join('.')
      if (serverCore !== clientCore) {
        setClientMessage(`版本不兼容：客户端 v${appVersion}，服务端 v${result.version}`)
      } else {
        setClientMessage(`Lite 服务连接成功：${result.status} / v${result.version}`)
      }
    } catch (error) {
      setClientMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveRelay() {
    setBusy(true)
    setRelayMessage('')
    try {
      await persistClient()
      const result = await window.video2.api.saveRelaySettings({
        base_url: relayBaseUrl,
        api_key: relayApiKey,
        model_ids: selectedModels.length ? selectedModels : relay?.model_ids || [],
        ref_mode: relay?.ref_mode || 'multi',
        provider_name: providerName,
        provider_type: providerType,
      })
      setRelay(result.settings)
      setRelayBaseUrl(result.settings.base_url)
      setRelayModels(result.settings.model_ids)
      setSelectedModels(result.settings.model_ids)
      setRelayApiKey('')
      setRelayMessage('中转配置已保存到服务端')
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function testRelay() {
    setBusy(true)
    setRelayMessage('')
    try {
      await persistClient()
      const result = await window.video2.api.testRelay({ base_url: relayBaseUrl, api_key: relayApiKey })
      setRelayMessage(result.message)
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function syncModels() {
    setBusy(true)
    setRelayMessage('')
    try {
      await persistClient()
      if (!relay?.has_api_key && !relayApiKey) {
        throw new Error('请先填写并保存中转 API Key')
      }
      if (relayApiKey) {
        const saved = await window.video2.api.saveRelaySettings({
          base_url: relayBaseUrl,
          api_key: relayApiKey,
          model_ids: relay?.model_ids || [],
          ref_mode: relay?.ref_mode || 'multi',
          provider_name: providerName,
          provider_type: providerType,
        })
        setRelay(saved.settings)
        setRelayBaseUrl(saved.settings.base_url)
        setProviderName(saved.settings.provider_name)
        setProviderType(saved.settings.provider_type)
        setRelayApiKey('')
      }
      const result = await window.video2.api.syncRelayModels()
      const current = relay?.model_ids || []
      const candidates = result.video_models
      setModelCandidates(candidates)
      setSelectedModels(candidates.map((item) => item.id).filter((id) => current.includes(id)))
      setRelayMessage(`拉取到 ${candidates.length} 个视频模型，请勾选后保存`)
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveSelectedModels() {
    if (selectedModels.length === 0) {
      setRelayMessage('请至少勾选一个视频模型')
      return
    }
    setBusy(true)
    setRelayMessage('')
    try {
      await persistClient()
      const result = await window.video2.api.saveRelaySettings({
        base_url: relayBaseUrl,
        api_key: '',
        model_ids: selectedModels,
        ref_mode: relay?.ref_mode || 'multi',
        provider_name: providerName,
        provider_type: providerType,
      })
      setRelay(result.settings)
      setRelayBaseUrl(result.settings.base_url)
      setProviderName(result.settings.provider_name)
      setProviderType(result.settings.provider_type)
      setRelayModels(result.settings.model_ids)
      setSelectedModels(result.settings.model_ids)
      setRelayMessage(`已启用 ${result.settings.model_ids.length} 个视频模型，生成页下拉已更新`)
    } catch (error) {
      setRelayMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  function toggleModel(modelId: string) {
    setSelectedModels((current) => current.includes(modelId)
      ? current.filter((item) => item !== modelId)
      : [...current, modelId])
  }

  async function chooseDir() {
    const path = await window.video2.settings.selectDownloadDir()
    if (path) setSettings((current) => ({ ...current, downloadDir: path }))
  }

  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>配置 Lite 服务连接、中转 API 和下载目录。</p>
        </div>
      </div>

      <div className="settings-stack">
        <div className="card form-card">
          <div className="section-title">
            <strong>本地后端（Lite 服务）</strong>
            <span>普通使用无需修改，启动脚本会自动填入令牌</span>
          </div>
          <label className="field">
            <span>后端服务地址</span>
            <input value={settings.serverUrl} onChange={(event) => setSettings({ ...settings, serverUrl: event.target.value })} />
          </label>
          <label className="field">
            <span>访问令牌</span>
            <input type="password" value={settings.accessToken} onChange={(event) => setSettings({ ...settings, accessToken: event.target.value })} />
          </label>
          <label className="field">
            <span>输出根目录</span>
            <div className="inline-actions">
              <input value={settings.downloadDir} onChange={(event) => setSettings({ ...settings, downloadDir: event.target.value })} />
              <button className="secondary" onClick={chooseDir}>选择</button>
            </div>
          </label>
          <div className="path-hint">视频会保存到：输出根目录\output\日期\任务ID\任务ID.mp4</div>
          <div className="notice">
            把代码发给其他用户后，对方先双击“启动服务端.bat”，再双击“启动客户端.bat”。客户端会自动读取 server\.env 的访问令牌，不需要手填。只有后端换了电脑或端口时，才需要修改服务地址。
          </div>
          <div className="actions">
            <button className="secondary" onClick={test} disabled={busy}>测试 Lite 连接</button>
            <button className="primary" onClick={save} disabled={busy}>保存客户端设置</button>
          </div>
          {clientMessage && <div className="message">{clientMessage}</div>}
        </div>

        <div className="card form-card">
          <div className="section-title">
            <strong>中转 API</strong>
            <span>Key 只保存在服务端，客户端不会读取明文</span>
          </div>
          <label className="field">
            <span>供应商名称</span>
            <input value={providerName} onChange={(event) => setProviderName(event.target.value)} placeholder="当前中转" />
          </label>
          <label className="field">
            <span>供应商类型</span>
            <select value={providerType} onChange={(event) => setProviderType(event.target.value as 'fengping' | 'generic')}>
              <option value="fengping">风平 / NewAPI 视频兼容（参考视频、直传、统计）</option>
              <option value="generic">通用兼容（仅模型列表和视频提交）</option>
            </select>
          </label>
          <label className="field">
            <span>中转地址</span>
            <input value={relayBaseUrl} onChange={(event) => setRelayBaseUrl(event.target.value)} placeholder="https://relay.example.com 或 https://relay.example.com/v1" />
          </label>
          <div className="path-hint">
            可以填写根地址或带 /v1 的地址。通用兼容仅支持 OpenAI/NewAPI 风格模型列表和视频提交；其它协议需要修改服务端 generators 适配层。
          </div>
          <label className="field">
            <span>中转 API Key</span>
            <input
              type="password"
              value={relayApiKey}
              onChange={(event) => setRelayApiKey(event.target.value)}
              placeholder={relay?.api_key_masked ? `已保存：${relay.api_key_masked}，留空则保持不变` : 'sk-t-...'}
            />
          </label>
          <div className="model-note">
            <span>当前模型</span>
            <strong>{relayModels.length ? `${relayModels.length} 个已同步视频模型` : '尚未同步模型'}</strong>
          </div>
          {relayModels.length > 0 && (
            <div className="model-chips">
              {relayModels.slice(0, 16).map((item) => <span key={item}>{item}</span>)}
            </div>
          )}
          <div className="notice">
            中转 API Key 目前无法查询余额和价格，只能验证 Key、拉取模型和执行生成。余额请登录中转门户查看。
          </div>
          <div className="actions">
            <button className="secondary" onClick={testRelay} disabled={busy}>测试中转</button>
            <button className="secondary" onClick={saveRelay} disabled={busy}>保存中转配置</button>
            <button className="primary" onClick={syncModels} disabled={busy}>拉取模型列表</button>
          </div>

          {modelCandidates.length > 0 && (
            <div className="model-picker">
              <div className="model-picker-head">
                <div>
                  <strong>选择要启用的模型</strong>
                  <span>价格仅供参考，成功率来自最近任务</span>
                </div>
                <div>
                  <span>已选 {selectedModels.length} / {modelCandidates.length}</span>
                  <button className="link-button" onClick={() => setSelectedModels(modelCandidates.map((item) => item.id))}>全选</button>
                  <button className="link-button" onClick={() => setSelectedModels([])}>清空</button>
                </div>
              </div>
              <div className="model-options">
                {modelCandidates.map((item) => (
                  <label className="model-option" key={item.id}>
                    <input
                      type="checkbox"
                      checked={selectedModels.includes(item.id)}
                      onChange={() => toggleModel(item.id)}
                    />
                    <div className="model-option-text">
                      <span>{item.id}</span>
                      <small>
                        {item.pricing?.label ? `参考价 ${item.pricing.label}` : '价格未知'}
                        {' · '}
                        {item.stats
                          ? `成功率 ${Math.round(item.stats.success_rate * 100)}%（${item.stats.total} 条）`
                          : '成功率暂无'}
                      </small>
                    </div>
                  </label>
                ))}
              </div>
              <div className="actions">
                <button className="primary" onClick={saveSelectedModels} disabled={busy || selectedModels.length === 0}>
                  保存所选模型（{selectedModels.length}）
                </button>
              </div>
            </div>
          )}

          {relayMessage && <div className="message">{relayMessage}</div>}
        </div>

        <div className="card form-card">
          <div className="section-title">
            <strong>运行日志</strong>
            <span>报错时会自动写入文件</span>
          </div>
          <label className="field">
            <span>客户端日志</span>
            <input value={logPath} readOnly />
          </label>
          <div className="actions">
            <button className="secondary" onClick={() => window.video2.app.openLogs()}>打开日志目录</button>
          </div>
          <div className="notice">
            服务端日志位于 server\data\logs\server.log。提交任务失败时，请把任务 ID 和这两个日志一并保留。
          </div>
        </div>

      </div>
    </section>
  )
}

function AboutPage() {
  const [version, setVersion] = useState('')
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [sourceText, setSourceText] = useState('')
  const [sourceMessage, setSourceMessage] = useState('')

  useEffect(() => {
    window.video2.app.version().then(setVersion)
    window.video2.updater.status().then(setStatus)
    window.video2.app.getUpdateSources()
      .then((urls) => setSourceText(urls.join('\n')))
      .catch(() => undefined)
    return window.video2.updater.onStatus(setStatus)
  }, [])

  async function saveUpdateSources() {
    try {
      const saved = await window.video2.app.saveUpdateSources(
        sourceText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
      )
      setSourceText(saved.join('\n'))
      setSourceMessage(`已保存 ${saved.length} 个镜像源`)
    } catch (error) {
      setSourceMessage(errorText(error))
    }
  }

  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>关于与更新</h1>
          <p>启动后自动检查并后台下载更新，确认后安装重启。</p>
        </div>
      </div>
      <div className="card form-card">
        <div className="about-row"><span>当前版本</span><strong>v{version || '…'}</strong></div>
        <div className="about-row"><span>最新版本</span><strong>{status?.version || '—'}</strong></div>
        {status?.enabled === false && (
          <div className="notice">开发模式不执行更新检查。自动更新只对打包安装版生效。</div>
        )}
        {status?.progress && (
          <div className="progress"><div style={{ width: `${status.progress.percent}%` }} /></div>
        )}
        {status?.error && <div className="error">{status.error}</div>}
        <div className="actions">
          <button
            className="secondary"
            onClick={() => window.video2.updater.check()}
            disabled={status?.enabled === false || status?.checking || status?.downloading}
          >
            {status?.checking ? '检查中…' : '检查更新'}
          </button>
          {status?.available && !status.downloaded && (
            <button className="primary" onClick={() => window.video2.updater.download()} disabled={status.downloading}>
              {status.downloading ? '下载中…' : '下载更新'}
            </button>
          )}
          {status?.downloaded && (
            <button className="primary" onClick={() => window.video2.updater.install()}>安装并重启</button>
          )}
          <button className="secondary" onClick={() => window.video2.app.openReleases()}>历史版本 / 手动回退</button>
        </div>
        <div className="notice">
          自动更新没有可靠回滚。如需回退，请在历史版本中下载旧安装包覆盖安装；本地配置和任务数据会保留。
        </div>
      </div>

      <div className="card form-card">
        <div className="section-title">
          <strong>更新镜像源</strong>
          <span>一行一个 HTTPS 地址，客户端会自动测速并选择可用源</span>
        </div>
        <label className="field">
          <span>镜像地址</span>
          <textarea
            value={sourceText}
            onChange={(event) => setSourceText(event.target.value)}
            rows={4}
            placeholder={'https://your-r2-domain.example.com/\nhttps://your-server.example.com/video2/'}
          />
        </label>
        <div className="path-hint">
          默认始终保留 GitHub 官方源作为兜底。镜像目录必须包含 latest.yml 和对应安装包。
        </div>
        {sourceMessage && <div className="message">{sourceMessage}</div>}
        <div className="actions">
          <button className="primary" onClick={saveUpdateSources}>保存镜像源</button>
        </div>
      </div>
    </section>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>('create')
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="logo">V2</div>
          <div><strong>VideoAuto2</strong><span>Lite Client</span></div>
        </div>
        <nav>
          <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>视频创作</button>
          <button className={tab === 'tasks' ? 'active' : ''} onClick={() => setTab('tasks')}>任务记录</button>
          <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>设置</button>
          <button className={tab === 'about' ? 'active' : ''} onClick={() => setTab('about')}>关于与更新</button>
        </nav>
      </aside>
      <main className="content">
        {tab === 'create' && <CreatePage />}
        {tab === 'tasks' && <TasksPage />}
        {tab === 'settings' && <SettingsPage />}
        {tab === 'about' && <AboutPage />}
      </main>
    </div>
  )
}
