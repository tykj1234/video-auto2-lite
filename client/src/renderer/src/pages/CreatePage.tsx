// 创作页（两端共用）：选模型、填提示词、上传素材、提交生成。
import { useEffect, useRef, useState, type DragEvent } from 'react'
import type { GeneratorInfo, ModelInfo, ProviderProfile, ReferenceImage, VideoTask } from '../../../shared/types'
import { matchModelQuery, normalizeModelText } from '../../../shared/modelSearch'
import { durationOptionsFor, nearestDuration } from '../../../shared/modelDuration'
import { planMaterialDrop, type MaterialKind } from '../../../shared/materialDrop'
import { parseDraft, serializeDraft, type CreateDraft, type DraftMedia } from '../../../shared/draft'
import { aliasResolution } from '../../../shared/modelResolution'
import { accountStateOf } from '../../../shared/account'
import { pickRefVideoModel, refVideoIssue, type PendingReferenceVideo } from '../../../shared/refVideo'
import { isMobileClient, errorText } from './common'
import { STATUS_TEXT, taskNumberMap, DOWNLOAD_HINT, MessageText, TaskErrorBlock } from './taskUi'
import { modelTagsText, modelLatencyShort, modelStatsText, modelStatsShort, modelPriceLabel, priceDetail, resolutionPricesText, resolutionUnitPrice, modelCapabilitiesText } from './modelLabels'
import { useRelayBalance, balanceText } from './relayBalance'
import { RelayRechargeDialog } from './RelayRechargeDialog'
import { renumberMentions, mentionsMaterial } from './promptHtml'
import { PromptEditor } from './PromptEditor'
import { MobileModelPicker, MODEL_PRESETS, type BillingFilter } from './ModelPicker'
import { MobileOptionPicker } from './OptionPicker'

// 创作页草稿常驻：存在本地，重新挂载、切页或重启都不会丢。
const CREATE_DRAFT_KEY = 'video2:create-draft:v1'

function restoredMedia(items: DraftMedia[] | undefined): ReferenceImage[] {
  return (items || []).map((item) => ({ ...item, size: item.size ?? 0 }))
}


/** 建议口播字数：按 15 秒约 110 字等比换算（5 秒约 37 字、10 秒约 73 字、30 秒约 220 字）。 */
function suggestedNarrationWords(duration: number): number {
  const seconds = Number(duration)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.round((seconds * 110) / 15)
}


/** created_at（2026-12-13 23:40:05）压成 12/13 23:40。 */
function shortTime(value?: string): string {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  return match ? `${match[2]}/${match[3]} ${match[4]}:${match[5]}` : ''
}


export function CreatePage({
  onOpenTasks,
  onBack,
  downloaded,
  onDownloaded,
  reuseTarget,
  onReuseConsumed,
  onReuse,
  modelsVersion = 0,
  onOpenSettings,
  pendingRefVideo,
  onPendingRefVideoConsumed,
}: {
  onOpenTasks?: () => void
  /** 安卓端：创作页顶部返回按钮（回到首页）。 */
  onBack?: () => void
  /** 未登录时提示条上的「去登录」：跳到设置页的账号与 API Key。 */
  onOpenSettings?: () => void
  downloaded: Record<string, string>
  onDownloaded: (taskId: string, path: string) => void
  reuseTarget: { task: VideoTask; number: number } | null
  onReuseConsumed: () => void
  onReuse: (task: VideoTask, number: number) => void
  modelsVersion?: number
  /** 同行监控「制作视频」勾选带入的原视频：自动切模型并上传为参考视频。 */
  pendingRefVideo?: PendingReferenceVideo | null
  onPendingRefVideoConsumed?: () => void
}) {
  const restoredDraft = useRef(parseDraft(window.localStorage.getItem(CREATE_DRAFT_KEY))).current
  const [generators, setGenerators] = useState<GeneratorInfo[]>([])
  const [generatorKind, setGeneratorKind] = useState('newapi')
  const [model, setModel] = useState(restoredDraft?.model || '')
  const [prompt, setPrompt] = useState(restoredDraft?.prompt || '')
  const [duration, setDuration] = useState(restoredDraft?.duration || 5)
  const [aspectRatio, setAspectRatio] = useState(restoredDraft?.aspectRatio || '9:16')
  const [resolution, setResolution] = useState(restoredDraft?.resolution || '720p')
  const [references, setReferences] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.references))
  const [videos, setVideos] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.videos))
  const [audios, setAudios] = useState<ReferenceImage[]>(restoredMedia(restoredDraft?.audios))
  const [providers, setProviders] = useState<ProviderProfile[]>([])
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [activeProviderId, setActiveProviderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [modelRefreshing, setModelRefreshing] = useState(false)
  const modelRefreshingRef = useRef(false)
  const startupRefreshDone = useRef(false)
  const [message, setMessage] = useState('')
  const [rechargeOpen, setRechargeOpen] = useState(false)
  // 提示词放大编辑弹层：草稿确认后才写回创作页。
  const [expandedPrompt, setExpandedPrompt] = useState(false)
  const [promptDraft, setPromptDraft] = useState('')
  // 移除被引用素材时，把提示显示在对应素材卡片下面，5 秒后自动消失。
  const [removeHint, setRemoveHint] = useState<{ id: string; text: string } | null>(null)
  // 移除素材前统一弹确认：删除后编号会重排，避免误删。
  const [pendingRemove, setPendingRemove] = useState<{
    kind: '图片' | '视频' | '音频'
    index: number
    name: string
  } | null>(null)
  // 侧栏任务详情：成功/失败都能看，提示词按原样展示。
  const [sideDetail, setSideDetail] = useState<VideoTask | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const dragDepth = useRef(0)
  const [dropUploading, setDropUploading] = useState(0)
  // 提交成功后锁定 5 秒，按钮显示倒计时，防止连点重复提交。
  const [submitCooldown, setSubmitCooldown] = useState(0)
  const submitLockRef = useRef(false)
  const [pendingVideoUploading, setPendingVideoUploading] = useState(false)

  useEffect(() => {
    if (submitCooldown <= 0) return
    const timer = window.setTimeout(() => {
      setSubmitCooldown((value) => Math.max(0, value - 1))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [submitCooldown])

  // 草稿只存了素材元数据（本地存储超限时预览图会被裁掉）时，启动后从本机素材库补回参考图预览。
  useEffect(() => {
    const missing = references.filter((item) => !item.preview)
    if (!missing.length) return
    let alive = true
    void Promise.all(
      missing.map((item) => window.video2.api.referenceMedia(item.reference_id).catch(() => null)),
    ).then((loaded) => {
      if (!alive) return
      const previews = new Map<string, string>()
      for (const item of loaded) {
        if (item?.preview) previews.set(item.reference_id, item.preview)
      }
      if (!previews.size) return
      setReferences((current) =>
        current.map((item) =>
          !item.preview && previews.has(item.reference_id)
            ? { ...item, preview: previews.get(item.reference_id) as string }
            : item,
        ),
      )
    })
    return () => {
      alive = false
    }
  }, [])

  const generator = generators.find((item) => item.kind === generatorKind) || generators[0]
  const modelInfo = generator?.models.find((item) => item.value === model)
  const [billingFilter, setBillingFilter] = useState<BillingFilter>('all')
  const [refVideoOnly, setRefVideoOnly] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const filteredModels = (billing: BillingFilter, query: string, refOnly = refVideoOnly) =>
    (generator?.models || []).filter((item) =>
      (billing === 'all' || item.pricing?.mode === billing)
      && (!refOnly || Number(item.ref_video_cap || 0) > 0)
      && matchModelQuery(item, query),
    )
  const billingModels = filteredModels(billingFilter, modelQuery, refVideoOnly)

  // 筛选/搜索后如果当前模型不在结果里，自动切到第一个可用模型并同步时长、清晰度。
  function ensureModelInList(list: ModelInfo[]) {
    if (list.length === 0 || list.some((item) => item.value === model)) return
    const first = list[0]
    setModel(first.value)
    const nextResolution = first.resolutions?.includes(resolution)
      ? resolution
      : (first.resolutions?.[0] || resolution)
    const nextDurations = durationOptionsFor(first, first.durations?.length ? first.durations : [duration], nextResolution)
    if (!nextDurations.includes(duration)) setDuration(nearestDuration(nextDurations, duration))
    if (nextResolution !== resolution) setResolution(nextResolution)
  }

  function applyBillingFilter(next: BillingFilter) {
    setBillingFilter(next)
    ensureModelInList(filteredModels(next, modelQuery, refVideoOnly))
  }

  function applyModelQuery(next: string) {
    setModelQuery(next)
    ensureModelInList(filteredModels(billingFilter, next, refVideoOnly))
  }

  function applyRefVideoOnly(next: boolean) {
    setRefVideoOnly(next)
    const list = filteredModels(billingFilter, modelQuery, next)
    ensureModelInList(list)
    if (next && list.length === 0) setMessage('当前筛选条件下没有支持参考视频的模型，可清空搜索或切回「全部」')
  }

  /** 选中某个模型：同步把清晰度、时长修正到该模型支持的档位（下拉和手机弹层共用）。 */
  function selectModel(nextModel: string) {
    const nextInfo = generator?.models.find((item) => item.value === nextModel)
    const nextResolution = nextInfo?.resolutions?.includes(resolution)
      ? resolution
      : (nextInfo?.resolutions?.[0] || resolution)
    const nextDurations = durationOptionsFor(
      nextInfo,
      nextInfo?.durations?.length ? nextInfo.durations : [duration],
      nextResolution,
    )
    setModel(nextModel)
    if (!nextDurations.includes(duration)) {
      setDuration(nearestDuration(nextDurations, duration))
    }
    if (nextResolution !== resolution) setResolution(nextResolution)
  }
  const videoCap = modelInfo?.ref_video_cap || 0
  const audioCap = modelInfo?.ref_audio_cap || 0

  // 草稿里已有参考视频、但当前模型不支持时，模型列表加载后自动切到第一个支持参考视频的模型。
  const refVideoAutoSwitched = useRef(false)
  useEffect(() => {
    if (refVideoAutoSwitched.current) return
    const models = generator?.models || []
    if (!models.length) return
    refVideoAutoSwitched.current = true
    if (videos.length === 0 || Number(modelInfo?.ref_video_cap || 0) > 0) return
    const eligible = models.find((item) => Number(item.ref_video_cap || 0) > 0)
    if (!eligible) return
    selectModel(eligible.value)
    setMessage(`当前模型不支持参考视频，已自动切换到支持参考视频的模型：${eligible.label}`)
  }, [generator, modelInfo, videos.length])

  // 同行监控带入的原视频：先校验大小/分辨率/时长，自动选支持参考视频的模型，再上传为参考视频。
  const pendingVideoHandled = useRef('')
  useEffect(() => {
    if (!pendingRefVideo || !generator?.models?.length) return
    const key = `${pendingRefVideo.path}|${pendingRefVideo.filename}|${pendingRefVideo.size || 0}`
    if (pendingVideoHandled.current === key) return
    pendingVideoHandled.current = key
    const finish = () => onPendingRefVideoConsumed?.()
    const issue = refVideoIssue(pendingRefVideo)
    if (issue) {
      setMessage(issue)
      finish()
      return
    }
    const picked = pickRefVideoModel(generator.models, model, pendingRefVideo.durationSec || 0)
    if (!picked) {
      setMessage(
        (pendingRefVideo.durationSec || 0) > 15
          ? '当前供应商没有支持 30 秒参考视频的模型，原视频未带入；文案已带入'
          : '当前供应商没有支持参考视频的模型，原视频未带入；文案已带入',
      )
      finish()
      return
    }
    if (picked.value !== model) {
      selectModel(picked.value)
      setBillingFilter('all')
      setModelQuery('')
      setRefVideoOnly(false)
    }
    const cap = Number(picked.ref_video_cap || 0)
    if (cap <= 0) {
      setMessage('当前模型不支持参考视频，原视频未带入；文案已带入')
      finish()
      return
    }
    if (videos.length >= cap) {
      setMessage(`参考视频最多 ${cap} 个，已选满，原视频未带入；可移除已有视频后重试`)
      finish()
      return
    }
    setPendingVideoUploading(true)
    setMessage(`已自动切换到支持参考视频的模型：${picked.label}，正在上传原视频…`)
    void (async () => {
      try {
        const rawPath = window.video2Peer?.prepareReferenceVideo
          ? await window.video2Peer.prepareReferenceVideo(pendingRefVideo.path, pendingRefVideo.filename)
          : pendingRefVideo.path
        const uploaded = await window.video2.api.uploadReferenceVideo(rawPath)
        setVideos((current) => (current.length >= cap ? current : [...current, uploaded]))
        setMessage(`已带入原视频作参考视频：${pendingRefVideo.filename}（当前模型：${picked.label}）`)
      } catch (error) {
        setMessage(`原视频带入失败：${errorText(error)}`)
      } finally {
        setPendingVideoUploading(false)
        finish()
      }
    })()
  }, [pendingRefVideo, generator, model, videos.length])
  // 提示词上限优先用供应商 prompt_max_chars，缺失时按网关默认 30000。
  const promptLimit = Number(modelInfo?.prompt_max_chars || 0) || 30000
  const isSeedance25 = /seedance[-_.]?2[-_.]5/i.test(model)
  const activeProvider = providers.find((item) => item.active)
  const {
    result: relayBalance,
    loading: balanceLoading,
    refresh: refreshBalance,
  } = useRelayBalance(
    Boolean(activeProvider?.default_relay),
    activeProvider?.id || '',
    activeProvider?.base_url || '',
  )
  const allDurationOptions = modelInfo?.durations?.length
    ? modelInfo.durations
    : generator?.duration_steps || generator?.durations || [5, 10, 15]
  const durationOptions = durationOptionsFor(modelInfo, allDurationOptions, resolution)
  const resolutionDurationRule = modelInfo?.duration_by_resolution?.[resolution]
    || modelInfo?.duration_by_resolution?.[resolution.toLowerCase()]
  const durationScoped = Boolean(resolutionDurationRule?.length)
  const resolutionOptions = modelInfo?.resolutions?.length
    ? modelInfo.resolutions
    : generator?.resolutions || ['720p']
  const durationIndex = Math.max(0, durationOptions.indexOf(duration))

  // 切换模型/清晰度、异步目录到达或复用旧任务后，自动修正到当前档位合法值。
  useEffect(() => {
    if (!modelInfo || !durationOptions.length || durationOptions.includes(duration)) return
    const next = nearestDuration(durationOptions, duration)
    setDuration(next)
    if (durationScoped) {
      setMessage(`已按 ${resolution} 的时长限制调整为 ${next} 秒`)
    }
  }, [modelInfo, resolution, duration, durationOptions, durationScoped])

  // 模型支持的清晰度变了（例如上游只给 720p）时，把失联的旧档位切回第一档，
  // 避免下拉显示 720p、实际提交的仍是旧 1080p。
  useEffect(() => {
    if (!resolutionOptions.length || resolutionOptions.includes(resolution)) return
    // 旧草稿或旧缓存里的 720p 等同档别名优先映射（如 720p → 768p），避免直接掉到 480p。
    const mapped = aliasResolution(resolution, resolutionOptions)
    setResolution(mapped || resolutionOptions[0])
  }, [modelInfo, resolution, resolutionOptions])

  function applyGenerators(models: GeneratorInfo[]) {
    setGenerators(models)
    const first = models[0]
    const available = new Set(
      models.flatMap((item: GeneratorInfo) => item.models.map((entry) => entry.value)),
    )
    setGeneratorKind(first?.kind || 'newapi')
    // 已有草稿时保留用户选的模型：仅当它不在新列表里才回落到默认，避免提交失效模型。
    setModel((current) => (current && available.has(current) ? current : first?.models[0]?.value || ''))
    if (!restoredDraft) {
      setDuration(first?.models[0]?.durations?.[0] || first?.duration_steps?.[0] || 5)
      setAspectRatio(first?.aspect_ratios?.[0] || '9:16')
      setResolution(first?.models[0]?.resolutions?.[0] || first?.resolutions?.[0] || '720p')
    }
  }

  async function loadGenerators() {
    try {
      const result = await window.video2.api.models()
      applyGenerators(result.models)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function refreshModelInfo(silent = false) {
    if (modelRefreshingRef.current) return
    modelRefreshingRef.current = true
    setModelRefreshing(true)
    try {
      const result = await window.video2.api.refreshModels()
      applyGenerators(result.models)
      if (!silent) setMessage('模型信息已更新')
    } catch (error) {
      if (!silent) setMessage(errorText(error))
    } finally {
      modelRefreshingRef.current = false
      setModelRefreshing(false)
    }
  }

  // 提示词、参考素材和基础参数写入本地草稿，切模型、切页或重启后自动恢复。
  useEffect(() => {
    const draft: CreateDraft = {
      model, prompt, duration, aspectRatio, resolution, references, videos, audios,
    }
    const save = (value: CreateDraft) => {
      const payload = serializeDraft(value)
      if (payload) window.localStorage.setItem(CREATE_DRAFT_KEY, payload)
      else window.localStorage.removeItem(CREATE_DRAFT_KEY)
    }
    try {
      save(draft)
    } catch {
      // 预览图多到超出本地存储上限时，退化为只保存素材元数据。
      try {
        const slim = (items: ReferenceImage[]) => items.map((item) => ({
          reference_id: item.reference_id,
          filename: item.filename,
          compressed: item.compressed,
          original_size: item.original_size,
          size: item.size,
        }))
        save({ ...draft, references: slim(references), videos: slim(videos), audios: slim(audios) })
      } catch {
        // 本地存储不可用时不影响正常编辑。
      }
    }
  }, [model, prompt, duration, aspectRatio, resolution, references, videos, audios])

  useEffect(() => {
    void loadGenerators()
    window.video2.api.providers()
      .then((result) => {
        setProviders(result.providers)
        const active = result.providers.find((item) => item.active)
        setActiveProviderId(active?.id || '')
      })
      .catch((error) => setMessage(errorText(error)))
      .finally(() => setProvidersLoaded(true))
  }, [modelsVersion])

  // 启动时后台强制刷新一次模型价格/能力，成功后静默更新下拉，不打扰正常使用。
  useEffect(() => {
    if (startupRefreshDone.current) return
    startupRefreshDone.current = true
    void refreshModelInfo(true)
  }, [])

  useEffect(() => {
    if (!removeHint) return
    const timer = window.setTimeout(() => setRemoveHint(null), 5000)
    return () => window.clearTimeout(timer)
  }, [removeHint])

  // 侧栏只展示最近 6 条，但编号必须按全部任务算，否则侧栏编号会从 1 重来。
  const [allSideTasks, setAllSideTasks] = useState<VideoTask[]>([])
  const sideTasks = allSideTasks.slice(0, 6)
  const taskNumbers = taskNumberMap(allSideTasks)
  // 复用模式：记住被复用的任务 id 和编号，提交时覆盖原任务而不是新建。
  const [reuseId, setReuseId] = useState('')
  const [reuseNo, setReuseNo] = useState(0)

  useEffect(() => {
    if (!reuseTarget) return
    void applyReuse(reuseTarget.task, reuseTarget.number)
    onReuseConsumed()
  }, [reuseTarget])

  async function applyReuse(task: VideoTask, number: number) {
    setModel(task.model)
    setPrompt(task.prompt)
    setDuration(task.duration)
    setAspectRatio(task.aspect_ratio)
    setResolution(task.resolution)
    setReuseId(task.id)
    setReuseNo(number)
    try {
      const load = (ids: string[] | undefined) =>
        Promise.all((ids || []).map((id) => window.video2.api.referenceMedia(id)))
      const [images, vids, auds] = await Promise.all([
        load(task.reference_ids),
        load(task.reference_video_ids),
        load(task.reference_audio_ids),
      ])
      setReferences(images)
      setVideos(vids)
      setAudios(auds)
      setMessage(`可直接改提示词和素材，点「生成」会覆盖这条任务（编号不变）建议先下载原视频`)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  async function loadSideTasks() {
    try {
      const result = await window.video2.api.tasks()
      setAllSideTasks(result.tasks)
    } catch {
      // 侧栏任务只是辅助信息，失败不打扰主流程。
    }
  }

  // 创作页右侧任务面板：进页面加载一次，之后每 8 秒刷新进度。
  useEffect(() => {
    void loadSideTasks()
    const timer = window.setInterval(() => void loadSideTasks(), 8000)
    return () => window.clearInterval(timer)
  }, [])





  const [sideDownloading, setSideDownloading] = useState('')
  const [sidePreviewing, setSidePreviewing] = useState('')
  const [sidePreview, setSidePreview] = useState<{ taskId: string; url: string } | null>(null)

  useEffect(() => {
    return () => {
      if (sidePreview) URL.revokeObjectURL(sidePreview.url)
    }
  }, [sidePreview])

  async function previewSideTask(taskId: string) {
    setSidePreviewing(taskId)
    setMessage('')
    try {
      const bytes = await window.video2.api.previewTask(taskId)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
      setSidePreview({ taskId, url })
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setSidePreviewing('')
    }
  }

  async function downloadSideTask(taskId: string) {
    setSideDownloading(taskId)
    setMessage(isMobileClient() ? '正在准备视频，请稍候…' : '正在下载视频…')
    try {
      const path = await window.video2.api.downloadTask(taskId)
      onDownloaded(taskId, path)
      setMessage(`已下载：${path}`)
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setSideDownloading('')
    }
  }

  async function switchProvider(providerId: string) {
    if (!providerId || providerId === activeProviderId) return
    setBusy(true)
    setMessage('')
    try {
      const result = await window.video2.api.activateProvider(providerId)
      setProviders(result.providers)
      setActiveProviderId(providerId)
      await loadGenerators()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function selectReferences() {
    setBusy(true)
    setMessage('')
    try {
      const paths = await window.video2.api.selectReferences()
      const uploaded: ReferenceImage[] = []
      let compressed = false
      for (const path of paths) {
        const item = await window.video2.api.uploadReference(path)
        if (item.compressed) compressed = true
        uploaded.push(item)
      }
      setReferences((current) => [...current, ...uploaded])
      if (compressed) setMessage('部分参考图超过 10MB，已自动压缩后上传')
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

  async function uploadDroppedFiles(paths: string[]) {
    const imageCap = modelInfo?.ref_image_cap || generator?.ref_image_cap || 9
    const plan = planMaterialDrop(paths, {
      image: { existing: references.length, cap: imageCap },
      video: { existing: videos.length, cap: videoCap },
      audio: { existing: audios.length, cap: audioCap },
    })
    const failures = [...plan.rejected]
    const total = Object.values(plan.accepted).reduce((sum, items) => sum + items.length, 0)
    if (total === 0) {
      setMessage(failures.join('；') || '没有识别到可上传的素材')
      return
    }

    setBusy(true)
    setDropUploading(total)
    setMessage('')
    let uploadedCount = 0
    let compressed = false
    const uploaders: Record<MaterialKind, (path: string) => Promise<ReferenceImage>> = {
      image: window.video2.api.uploadReference,
      video: window.video2.api.uploadReferenceVideo,
      audio: window.video2.api.uploadReferenceAudio,
    }
    const setters: Record<MaterialKind, (items: ReferenceImage[]) => void> = {
      image: (items) => setReferences((current) => [...current, ...items]),
      video: (items) => setVideos((current) => [...current, ...items]),
      audio: (items) => setAudios((current) => [...current, ...items]),
    }

    for (const kind of ['image', 'video', 'audio'] as const) {
      const uploaded: ReferenceImage[] = []
      for (const path of plan.accepted[kind]) {
        try {
          const item = await uploaders[kind](path)
          if (item.compressed) compressed = true
          uploaded.push(item)
          uploadedCount += 1
        } catch (error) {
          const name = path.split(/[\\/]/).pop() || path
          failures.push(`${name}：${errorText(error)}`)
        }
      }
      if (uploaded.length) setters[kind](uploaded)
    }

    setBusy(false)
    setDropUploading(0)
    const success = `已上传 ${uploadedCount} 个素材${compressed ? '，部分图片已自动压缩' : ''}`
    setMessage([success, ...failures].join('；'))
  }

  function hasDraggedFiles(event: DragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes('Files')
  }

  function onDragEnter(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragActive(true)
  }

  function onDragOver(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
  }

  function onDragLeave(event: DragEvent<HTMLElement>) {
    if (!dragActive) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
  }

  async function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    event.stopPropagation()
    dragDepth.current = 0
    setDragActive(false)
    await handleDroppedFiles(Array.from(event.dataTransfer.files))
  }

  // 拖入文件的统一入口：创作页内、侧边栏、页面空白处都走这里。
  async function handleDroppedFiles(files: File[]) {
    if (busy || dropUploading) {
      setMessage('正在处理上一个操作，请稍后再拖入')
      return
    }
    const paths = files
      .map((file) => window.video2.app.pathForFile(file))
      .filter(Boolean)
    if (!paths.length) {
      setMessage('没有读取到拖入文件的路径，请使用上传按钮选择素材')
      return
    }
    await uploadDroppedFiles(paths)
  }

  // 拖到创作页之外的空白处时，浏览器默认会尝试直接打开文件；
  // 这里统一兜底：只要创作页可见，窗口任何位置的拖放都按素材上传处理。
  const dropFilesRef = useRef<(files: File[]) => Promise<void>>(async () => {})
  useEffect(() => {
    dropFilesRef.current = handleDroppedFiles
  })
  useEffect(() => {
    function createVisible() {
      const zone = document.querySelector('.create-drop-zone')
      return zone !== null && zone.closest('[hidden]') === null
    }
    function onWindowDragOver(event: globalThis.DragEvent) {
      if (!createVisible() || !event.dataTransfer) return
      if (!Array.from(event.dataTransfer.types).includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
    function onWindowDrop(event: globalThis.DragEvent) {
      if (!createVisible()) return
      event.preventDefault()
      const files = Array.from(event.dataTransfer?.files || [])
      dragDepth.current = 0
      setDragActive(false)
      if (files.length) void dropFilesRef.current(files)
    }
    window.addEventListener('dragover', onWindowDragOver)
    window.addEventListener('drop', onWindowDrop)
    return () => {
      window.removeEventListener('dragover', onWindowDragOver)
      window.removeEventListener('drop', onWindowDrop)
    }
  }, [])

  // 点「移除」先弹确认；仍在提示词里被引用的素材直接锁定，不允许删除。
  function askRemove(kind: '图片' | '视频' | '音频', index: number) {
    const list = kind === '图片' ? references : kind === '视频' ? videos : audios
    const item = list[index]
    if (!item) return
    if (mentionsMaterial(prompt, kind, index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPendingRemove({ kind, index, name: item.filename })
  }

  function confirmRemove() {
    if (!pendingRemove) return
    const { kind, index } = pendingRemove
    setPendingRemove(null)
    if (kind === '图片') removeReference(index)
    else if (kind === '视频') removeVideo(index)
    else removeAudio(index)
  }

  function removeReference(index: number) {
    const item = references[index]
    if (!item) return
    if (mentionsMaterial(prompt, '图片', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '图片', index))
    setReferences((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  function removeVideo(index: number) {
    const item = videos[index]
    if (!item) return
    if (mentionsMaterial(prompt, '视频', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '视频', index))
    setVideos((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  function removeAudio(index: number) {
    const item = audios[index]
    if (!item) return
    if (mentionsMaterial(prompt, '音频', index)) {
      setRemoveHint({ id: item.reference_id, text: '提示词仍在引用该素材，请先删除对应引用后再移除' })
      return
    }
    setRemoveHint(null)
    setPrompt((current) => renumberMentions(current, '音频', index))
    setAudios((current) => current.filter((ref) => ref.reference_id !== item.reference_id))
  }

  async function submit() {
    if (submitLockRef.current || submitCooldown > 0) return
    if (!prompt.trim()) {
      setMessage('请先填写画面描述')
      return
    }
    if (prompt.length > promptLimit) {
      setMessage(`提示词最多 ${promptLimit} 字符，当前 ${prompt.length} 字符，请精简后再提交`)
      return
    }
    const submitDuration = durationOptions.includes(duration)
      ? duration
      : nearestDuration(durationOptions, duration)
    if (submitDuration !== duration) setDuration(submitDuration)
    submitLockRef.current = true
    setBusy(true)
    setMessage('')
    try {
      const payload = {
        prompt,
        model,
        duration: submitDuration,
        aspect_ratio: aspectRatio,
        resolution,
        reference_ids: references.map((item) => item.reference_id),
        reference_video_ids: videoCap ? videos.slice(0, videoCap).map((item) => item.reference_id) : [],
        reference_audio_ids: audioCap ? audios.slice(0, audioCap).map((item) => item.reference_id) : [],
      }
      // 复用模式：覆盖原任务后重新排队，任务编号（创建时间）不变。
      const created = reuseId
        ? await window.video2.api.reuseTask(reuseId, payload)
        : await window.video2.api.createTask(payload)
      // 提交后保留提示词和参考素材，方便连续微调、批量出片。
      setMessage(reuseId
        ? `已覆盖任务 #${reuseNo} 并重新排队，编号不变。5 秒后可再次提交。`
        : `任务已提交：${created.task_id}。5 秒后可再次提交下一条。`)
      setReuseId('')
      setSubmitCooldown(5)
      void loadSideTasks()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
      submitLockRef.current = false
    }
  }

  // 还没登录（当前启用的供应商没保存 API Key）时，在页头下方提示去登录，避免进来只见空模型列表。
  const showLoginBanner = providersLoaded && accountStateOf(activeProvider) === 'unlogged'

  return (
    <section
      className={`page create-drop-zone${dragActive ? ' drag-active' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(event) => void onDrop(event)}
    >
      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <strong>松开即可上传素材</strong>
          <span>图片、视频、音频会自动分类；不支持或超出数量的文件会单独提示</span>
        </div>
      )}
      {isMobileClient() && onBack && (
        <button type="button" className="m-create-back" onClick={onBack}>
          <span aria-hidden="true">‹</span>
          返回首页
        </button>
      )}
      <div className="page-head">
        <div>
          <h1>视频创作</h1>
          <p>上传参考图，描述画面，选择模型后提交生成；也可以直接把素材拖进本页。</p>
        </div>
        <span className="pill">Lite</span>
      </div>

      {showLoginBanner && (
        <div className="login-banner" role="alert">
          <div className="login-banner-text">
            <strong>还没有登录</strong>
            <span>填写 API Key 保存并登录后，才能看到可用模型并生成视频。</span>
          </div>
          {onOpenSettings && (
            <button type="button" className="primary" onClick={onOpenSettings}>去登录</button>
          )}
        </div>
      )}

      {dropUploading > 0 && (
        <div className="drop-upload-status" role="status">
          正在上传 {dropUploading} 个拖入素材，请稍候…
        </div>
      )}

      <div className="create-layout">
        <div className="card form-card">
          <div className="field">
            <span>供应商</span>
            {isMobileClient() ? (
              <MobileOptionPicker
                title="选择供应商"
                value={activeProviderId}
                options={
                  providers.length
                    ? providers.map((provider) => ({
                        value: provider.id,
                        label: `${provider.provider_name}${provider.active ? '（当前）' : ''}`,
                      }))
                    : [{ value: '', label: '未配置供应商' }]
                }
                onChange={(value) => void switchProvider(value)}
                disabled={busy || providers.length === 0}
              />
            ) : (
              <select
                value={activeProviderId}
                onChange={(event) => void switchProvider(event.target.value)}
                disabled={busy || providers.length === 0}
              >
                {providers.length === 0 && <option value="">未配置供应商</option>}
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.provider_name}{provider.active ? '（当前）' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="path-hint">
            {providers.length > 1
              ? '切换供应商会同时切换供应商地址、Key 和模型列表。'
              : '供应商和 Key 在「设置 → 账号与 API Key」里管理。'}
          </div>
          {activeProvider?.default_relay && (
            <div className={`balance-line${relayBalance?.ok ? '' : ' balance-line-muted'}`}>
              <span>余额</span>
              <strong>{balanceText(relayBalance, balanceLoading)}</strong>
              <span className="balance-actions">
                <button className="link-button" onClick={() => setRechargeOpen(true)}>充值</button>
                <button className="link-button" onClick={refreshBalance} disabled={balanceLoading}>
                  {balanceLoading ? '刷新中…' : '刷新'}
                </button>
              </span>
            </div>
          )}

          <div className="field">
            {isMobileClient() ? (
              <>
                <div className="field-head"><span>模型</span></div>
                <MobileModelPicker
                  models={generator?.models || []}
                  value={model}
                  resolution={resolution}
                  billingFilter={billingFilter}
                  refVideoOnly={refVideoOnly}
                  query={modelQuery}
                  refreshing={modelRefreshing}
                  onBillingFilter={applyBillingFilter}
                  onRefVideoOnly={applyRefVideoOnly}
                  onQuery={applyModelQuery}
                  onSelect={selectModel}
                  onRefresh={() => void refreshModelInfo()}
                />
                {billingModels.length === 0 ? (
                  <span className="field-hint">
                    没有匹配的模型，换个关键词或切回「全部」。
                  </span>
                ) : (
                  <span className="field-hint">共 {billingModels.length} 个模型</span>
                )}
              </>
            ) : (
              <>
                <div className="field-head">
                  <span>模型</span>
                  <div className="billing-filter">
                    <button
                      type="button"
                      className="model-refresh"
                      onClick={() => void refreshModelInfo()}
                      disabled={modelRefreshing}
                      title="从上游重新获取模型价格、能力、清晰度与时长"
                    >
                      {modelRefreshing ? '更新中…' : '更新模型信息'}
                    </button>
                    {([
                      ['all', '全部'],
                      ['per_request', '按次'],
                      ['per_second', '按秒'],
                      ['token', '按Token'],
                    ] as const).map(([value, text]) => (
                      <button
                        key={value}
                        type="button"
                        className={billingFilter === value ? 'active' : ''}
                        onClick={() => applyBillingFilter(value)}
                      >
                        {text}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={refVideoOnly ? 'active' : ''}
                      onClick={() => applyRefVideoOnly(!refVideoOnly)}
                      title="只显示支持参考视频的模型"
                    >
                      支持参考视频
                    </button>
                  </div>
                </div>
                <input
                  className="model-search"
                  value={modelQuery}
                  placeholder="搜索模型：SD2.5 / 可灵 / 万相 / H3"
                  onChange={(event) => applyModelQuery(event.target.value)}
                />
                <div className="model-presets">
                  {MODEL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className={
                        normalizeModelText(modelQuery) === normalizeModelText(preset.query) ? 'active' : ''
                      }
                      onClick={() => applyModelQuery(
                        normalizeModelText(modelQuery) === normalizeModelText(preset.query)
                          ? ''
                          : preset.query,
                      )}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <select value={model} onChange={(event) => selectModel(event.target.value)}>
                  {billingModels.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                      {item.pricing ? ` · ${modelPriceLabel(item.pricing, resolution)}` : ' · 价格未收录'}
                      {modelStatsShort(item.stats)}
                      {modelLatencyShort(item.stats)}
                      {modelTagsText(item)}
                    </option>
                  ))}
                </select>
                {billingModels.length === 0 ? (
                  <span className="field-hint">
                    没有匹配的模型，换个关键词或切回「全部」。
                  </span>
                ) : (
                  <span className="field-hint">共 {billingModels.length} 个模型</span>
                )}
              </>
            )}
          </div>
          {generator && generator.models.length === 0 && (
            <div className="notice">
              尚未同步模型。请先到「设置 → 账号与 API Key」填写 Key 保存并登录，会自动拉取并启用模型。
            </div>
          )}
          {modelInfo?.pricing && (
            <div className="price-hint">{priceDetail(modelInfo.pricing, duration, resolution)}</div>
          )}
          {modelInfo?.pricing && resolutionPricesText(modelInfo.pricing, resolution) && (
            <div className="path-hint">{resolutionPricesText(modelInfo.pricing, resolution)}</div>
          )}
          {modelInfo?.stats?.success_rate != null && (
            <div className="path-hint">{modelStatsText(modelInfo.stats)}</div>
          )}
          {modelInfo && (
            <div className="cap-hint">{modelCapabilitiesText(modelInfo)}</div>
          )}

          <div className="field-row">
            <label className="field">
              <span>时长</span>
              <div className="duration-slider">
                <div className="duration-value">
                  <strong>{duration}</strong><span>秒</span>
                  {isMobileClient() && (
                    <em className="duration-words">建议口播约 {suggestedNarrationWords(duration)} 字</em>
                  )}
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, durationOptions.length - 1)}
                  step={1}
                  value={durationIndex}
                  onChange={(event) => setDuration(durationOptions[Number(event.target.value)] || duration)}
                  disabled={busy || durationOptions.length <= 1}
                />
                <div className="duration-range-labels">
                  <span>
                    {durationOptions[0]}–{durationOptions[durationOptions.length - 1]} 秒
                    {durationScoped ? `（${resolution} 专属范围）` : ''}
                  </span>
                  {durationScoped && <span>该清晰度上限 {durationOptions[durationOptions.length - 1]} 秒</span>}
                </div>
              </div>
            </label>
            <div className="field">
              <span>画面比例</span>
              {isMobileClient() ? (
                <MobileOptionPicker
                  title="选择画面比例"
                  value={aspectRatio}
                  options={(generator?.aspect_ratios || ['9:16', '16:9', '1:1']).map((value) => ({
                    value,
                    label: value,
                  }))}
                  onChange={setAspectRatio}
                />
              ) : (
                <select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value)}>
                  {(generator?.aspect_ratios || ['9:16', '16:9', '1:1']).map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              )}
            </div>
            <div className="field">
              <span>清晰度</span>
              {isMobileClient() ? (
                <MobileOptionPicker
                  title="选择清晰度"
                  value={resolution}
                  options={resolutionOptions.map((value) => {
                    const price = resolutionUnitPrice(modelInfo?.pricing, value)
                    return { value, label: `${value}${price ? `（${price}）` : ''}` }
                  })}
                  onChange={setResolution}
                />
              ) : (
                <select value={resolution} onChange={(event) => setResolution(event.target.value)}>
                  {resolutionOptions.map((value) => (
                    <option key={value} value={value}>
                      {value}{resolutionUnitPrice(modelInfo?.pricing, value) ? `（${resolutionUnitPrice(modelInfo?.pricing, value)}）` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="reference-head">
            <div>
              <strong>参考图</strong>
              <span>
                最多 {modelInfo?.ref_image_cap || generator?.ref_image_cap || 9} 张；单张超过 10MB
                自动压缩，原图最大 100MB
                {references.length > 0
                  ? `；已选 ${references.length} 张，共 ${(
                      references.reduce((sum, item) => sum + (item.size || 0), 0) /
                      1024 /
                      1024
                    ).toFixed(1)}MB`
                  : ''}
              </span>
            </div>
            <button className="secondary" onClick={selectReferences} disabled={busy}>上传图片</button>
          </div>
          <div className="reference-grid">
            {references.map((item, index) => (
              <div
                className="reference-item"
                key={item.reference_id}
                title={
                  item.compressed && item.original_size
                    ? `${item.filename} · 已压缩 ${(item.original_size / 1024 / 1024).toFixed(1)}→${(item.size / 1024 / 1024).toFixed(1)}MB`
                    : item.filename
                }
              >
                {item.preview && <img src={item.preview} alt={`图片${index + 1}`} />}
                <span>图片{index + 1}</span>
                <small className="reference-name">{item.filename}</small>
                <button onClick={() => askRemove('图片', index)}>移除</button>
                {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
              </div>
            ))}
            {references.length === 0 && <div className="empty-reference">尚未上传参考图</div>}
          </div>

          <div className="media-row">
            <div className="media-col media-col-audio">
              <div className="reference-head">
                <div>
                  <strong>参考音频</strong>
                  <span>
                    {audioCap
                      ? isSeedance25
                        ? `最多 ${audioCap} 段，WAV/MP3，每段 2–30 秒、合计 ≤30 秒；2.5 可只传音频，无需搭配图片/视频`
                        : `最多 ${audioCap} 段，WAV/MP3，每段 2–15 秒、合计 ≤15 秒；2.0 必须搭配参考图或参考视频`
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
                  <div className="reference-item" key={item.reference_id} title={item.filename}>
                    <span>音频{index + 1}</span>
                    <small className="reference-name">{item.filename}</small>
                    <button onClick={() => askRemove('音频', index)}>移除</button>
                    {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
                  </div>
                ))}
                {audios.length === 0 && <div className="empty-reference">{audioCap ? '尚未上传参考音频' : '不可用'}</div>}
              </div>
            </div>

            <div className="media-col media-col-video">
              <div className="reference-head">
                <div>
                  <strong>参考视频</strong>
                  <span>
                    {videoCap
                      ? `最多 ${videoCap} 个，单条 ≤${isSeedance25 ? 30 : 15} 秒、总时长 ≤${isSeedance25 ? 30 : 15} 秒，像素不低于 480P`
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
                  <div className="reference-item" key={item.reference_id} title={item.filename}>
                    <span>视频{index + 1}</span>
                    <small className="reference-name">{item.filename}</small>
                    <button onClick={() => askRemove('视频', index)}>移除</button>
                    {removeHint?.id === item.reference_id && <em className="item-error">{removeHint.text}</em>}
                  </div>
                ))}
                {videos.length === 0 && <div className="empty-reference">{videoCap ? '尚未上传参考视频' : '不可用'}</div>}
              </div>
            </div>
          </div>
          {videos.length > 0 && !videoCap && (
            <div className="notice">
              当前模型不支持参考视频，已选的 {videos.length} 个视频提交时不会带上。
              <button type="button" className="link-button" onClick={() => applyRefVideoOnly(true)}>
                换用支持参考视频的模型
              </button>
            </div>
          )}

          <div className="field">
            <div className="field-head">
              <span>画面描述</span>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setPromptDraft(prompt)
                  setExpandedPrompt(true)
                }}
              >
                放大编辑
              </button>
            </div>
            <PromptEditor
              value={prompt}
              onChange={setPrompt}
              references={references}
              videos={videos}
              audios={audios}
            />
            <div className="prompt-foot">
              <span className="field-hint">
                参考素材按上传顺序编号：输入 @ 直接选择，或写「图片1 / 视频1 / 音频1」。图片会显示缩略图，提交时自动转成 @图片1。
              </span>
              <span className={`prompt-count${prompt.length > promptLimit ? ' over' : ''}`}>
                {prompt.length}/{promptLimit}
              </span>
            </div>
          </div>

          {reuseId && (
            <div className="notice">
              正在复用任务 #{reuseNo}：可直接改提示词和素材，点「生成」会覆盖这条任务（编号不变）
              <strong className="message-warn">{DOWNLOAD_HINT}</strong>
              <button className="link-button" onClick={() => setReuseId('')}>取消复用</button>
            </div>
          )}
          {message && <div className="message"><MessageText text={message} /></div>}
          <button
            className={`primary submit${busy ? ' is-busy' : ''}${submitCooldown > 0 ? ' is-cooldown' : ''}`}
            onClick={submit}
            disabled={busy || !model || submitCooldown > 0 || pendingVideoUploading}
          >
            {busy
              ? '正在提交，请稍候…'
              : submitCooldown > 0
                ? `已提交 ✓ ${submitCooldown} 秒后可再次提交`
                : reuseId ? `生成（覆盖任务 #${reuseNo}）` : '提交生成'}
          </button>
        </div>

        <aside className="card side-tasks">
          <div className="side-tasks-head">
            <div>
              <strong>任务记录</strong>
              <span>提交后可在这里直接看进度</span>
            </div>
            <button className="link-button" onClick={onOpenTasks}>查看全部</button>
          </div>
          <div className="side-task-list">
            {sideTasks.length === 0 && <div className="side-task-empty">还没有任务，先提交一条试试</div>}
            {sideTasks.map((task) => (
              <article
                className="side-task"
                key={task.id}
                onClick={() => setSideDetail(task)}
                title="点击查看任务详情"
              >
                <div className="side-task-top">
                  <span className="task-no">#{taskNumbers[task.id]}</span>
                  <span className={`status status-${task.status}`}>{STATUS_TEXT[task.status]}</span>
                </div>
                <div className="side-task-model">{task.model}</div>
                <p className="side-task-prompt">{task.prompt}</p>
                <div className="side-task-meta">
                  {task.duration}s · {task.aspect_ratio} · {shortTime(task.created_at)}
                </div>
                <div className="side-task-actions" onClick={(event) => event.stopPropagation()}>
                  {task.status === 'succeeded' && (
                    <>
                      <button
                        className="secondary side-task-btn"
                        onClick={() => previewSideTask(task.id)}
                        disabled={sidePreviewing === task.id}
                      >
                        {sidePreviewing === task.id ? '加载中…' : '预览'}
                      </button>
                      {downloaded[task.id] ? (
                        <button
                          className="secondary side-task-btn"
                          onClick={() => window.video2.app.showInFolder(downloaded[task.id])}
                        >
                          {isMobileClient() ? '打开视频' : '打开文件夹'}
                        </button>
                      ) : (
                        <button
                          className="secondary side-task-btn"
                          onClick={() => downloadSideTask(task.id)}
                          disabled={sideDownloading === task.id}
                        >
                          {sideDownloading === task.id ? '下载中…' : '下载'}
                        </button>
                      )}
                    </>
                  )}
                  {task.status === 'failed' && task.provider_task_id && (
                    <button className="secondary side-task-btn" onClick={onOpenTasks}>去手动捞回</button>
                  )}
                  <button className="secondary side-task-btn" onClick={() => setSideDetail(task)}>
                    详情
                  </button>
                  <button
                    className="secondary side-task-btn"
                    onClick={() => onReuse(task, taskNumbers[task.id])}
                    title="把提示词和素材填回创作页，提交会覆盖这条任务并重新排队，编号不变"
                  >
                    复用
                  </button>
                </div>
              </article>
            ))}
          </div>
        </aside>
      </div>

      {sideDetail && (
        <div
          className="preview-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSideDetail(null)
          }}
        >
          <div className="preview-dialog detail-dialog">
            <div className="preview-head">
              <strong>任务 #{taskNumbers[sideDetail.id]} 详情</strong>
              <button className="secondary" onClick={() => setSideDetail(null)}>关闭</button>
            </div>
            {sideDetail.error && <TaskErrorBlock message={sideDetail.error} />}
            <div className="detail-grid">
              <span>状态</span><strong>{STATUS_TEXT[sideDetail.status]}</strong>
              <span>模型</span><strong>{sideDetail.model}</strong>
              <span>时长/比例</span>
              <strong>{sideDetail.duration}s · {sideDetail.aspect_ratio} · {sideDetail.resolution}</strong>
              <span>供应商</span><strong>{sideDetail.provider_name || '—'}</strong>
              <span>创建时间</span><strong>{sideDetail.created_at}</strong>
              <span>上游任务</span><div><code>{sideDetail.provider_task_id || '—'}</code></div>
            </div>
            <label className="field">
              <span>提示词</span>
              <textarea className="detail-prompt" value={sideDetail.prompt} readOnly rows={12} />
            </label>
          </div>
        </div>
      )}

      {expandedPrompt && (
        <div
          className="preview-overlay prompt-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setExpandedPrompt(false)
          }}
        >
          <div className="preview-dialog prompt-dialog">
            <div className="preview-head">
              <strong>画面描述</strong>
              <div className="prompt-dialog-actions">
                <button className="secondary" onClick={() => setExpandedPrompt(false)}>取消</button>
                <button
                  className="primary"
                  onClick={() => {
                    setPrompt(promptDraft)
                    setExpandedPrompt(false)
                  }}
                >
                  完成
                </button>
              </div>
            </div>
            <PromptEditor
              value={promptDraft}
              onChange={setPromptDraft}
              references={references}
              videos={videos}
              audios={audios}
              mentionBelow
            />
            <div className="prompt-foot">
              <span className="field-hint">
                输入 @ 可插入参考素材；点「完成」写回创作页，点「取消」保留原来的提示词。
              </span>
              <span className={`prompt-count${promptDraft.length > promptLimit ? ' over' : ''}`}>
                {promptDraft.length}/{promptLimit}
              </span>
            </div>
          </div>
        </div>
      )}

      {pendingRemove && (
        <div
          className="preview-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingRemove(null)
          }}
        >
          <div className="preview-dialog remove-dialog">
            <div className="preview-head">
              <strong>移除{pendingRemove.kind}</strong>
            </div>
            <p className="remove-text">
              确定移除「{pendingRemove.name}」吗？删除后{pendingRemove.kind}编号会往前挪，提示词里已经引用的位置会自动改号。
            </p>
            <div className="remove-actions">
              <button className="secondary" onClick={() => setPendingRemove(null)}>取消</button>
              <button className="primary" onClick={confirmRemove}>确认移除</button>
            </div>
          </div>
        </div>
      )}

      {sidePreview && (
        <div className="preview-overlay" onClick={() => setSidePreview(null)}>
          <div className="preview-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="preview-head">
              <strong>视频预览</strong>
              <button className="secondary" onClick={() => setSidePreview(null)}>关闭</button>
            </div>
            <video src={sidePreview.url} controls autoPlay playsInline />
            <small>{sidePreview.taskId}</small>
          </div>
        </div>
      )}

      {rechargeOpen && (
        <RelayRechargeDialog
          balanceLabel={balanceLoading ? '刷新中…' : balanceText(relayBalance, balanceLoading)}
          onClose={() => setRechargeOpen(false)}
          onRefresh={refreshBalance}
        />
      )}
    </section>
  )
}
