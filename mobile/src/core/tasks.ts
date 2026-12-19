// 从 server/app/storage/database.py、services/task_worker.py、task_recovery.py、
// api/videos.py 迁移：任务队列、并发、恢复、重试、复用、成片读取与下载。
import { Capacitor } from '@capacitor/core'
import type { VideoTask } from '../../../client/src/shared/types'
import { dbGet, dbGetAll, dbPut } from './db'
import { capabilitiesForType, getActiveProvider } from './providers'
import { specFor } from './models'
import {
  promptMaxCharsForModel,
  refImageCapForModel,
  resolutionDurationOptions,
} from './catalog'
import { normalizeBaseUrl } from './relayClient'
import { loadStoredMedia } from './uploads'
import { costFromUsage } from './pricing'
import { MobileVideoGenerator } from './generator'
import {
  audioCanStandalone,
  relayRefAudioCap,
  relayRefVideoCap,
  relaySupportsRefVideo,
} from './refMedia'

const MAX_WORKERS = 10
const DEFAULT_WORKERS = 1

const tasks = new Map<string, VideoTask>()
let hydrated = false
let concurrency = DEFAULT_WORKERS
let schedulerStarted = false
const activeRuns = new Map<string, Promise<void>>()

interface TaskInput {
  prompt: string
  model: string
  duration: number
  aspect_ratio?: string
  resolution?: string
  reference_ids?: string[]
  reference_video_ids?: string[]
  reference_audio_ids?: string[]
}

interface VideoRecord {
  taskId: string
  data: ArrayBuffer
  contentType: string
  savedAt: number
}

function nowText(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function hydrate(): Promise<void> {
  if (hydrated) return
  hydrated = true
  const rows = await dbGetAll<VideoTask>('tasks')
  for (const row of rows) {
    if (row && row.id && !tasks.has(row.id)) {
      tasks.set(row.id, {
        ...row,
        reference_ids: Array.isArray(row.reference_ids) ? row.reference_ids : [],
        reference_video_ids: Array.isArray(row.reference_video_ids) ? row.reference_video_ids : [],
        reference_audio_ids: Array.isArray(row.reference_audio_ids) ? row.reference_audio_ids : [],
      })
    }
  }
}

async function persistTask(task: VideoTask): Promise<void> {
  tasks.set(task.id, task)
  await dbPut('tasks', task)
}

function parseInput(input: unknown): TaskInput {
  const record = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
  const list = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter(Boolean) : []
  return {
    prompt: String(record.prompt ?? ''),
    model: String(record.model ?? '').trim(),
    duration: Math.trunc(Number(record.duration ?? 0)),
    aspect_ratio: String(record.aspect_ratio ?? '9:16') || '9:16',
    resolution: String(record.resolution ?? '720p') || '720p',
    reference_ids: list(record.reference_ids),
    reference_video_ids: list(record.reference_video_ids),
    reference_audio_ids: list(record.reference_audio_ids),
  }
}

async function validateSubmitInput(body: TaskInput): Promise<void> {
  if (!body.prompt || !body.prompt.trim()) throw new Error('提示词不能为空')
  if (!body.model) throw new Error('请选择模型')
  const provider = getActiveProvider()
  const base = String(provider?.base_url || '')
  const spec = specFor(body.model)
  const promptCap = promptMaxCharsForModel(body.model, base)
  if (body.prompt.length > promptCap) {
    throw new Error(`模型 ${body.model} 提示词最多 ${promptCap} 字符，当前 ${body.prompt.length} 字符`)
  }
  const allowedDurations = resolutionDurationOptions(
    body.model,
    body.resolution || '',
    base,
    (spec.durations || []).map((value) => Math.trunc(value)),
  )
  if (allowedDurations.length && !allowedDurations.includes(body.duration)) {
    const resolutionHint = body.resolution ? `在 ${body.resolution} 下` : ''
    throw new Error(
      `模型 ${body.model} ${resolutionHint}不支持 ${body.duration} 秒；当前清晰度可选时长：${allowedDurations.join('、')} 秒`,
    )
  }
  const imageIds = body.reference_ids || []
  const imageCap = refImageCapForModel(body.model, base, Number(spec.ref_image_cap || 1))
  if (imageIds.length > imageCap) throw new Error(`当前模型最多支持 ${imageCap} 张参考图`)
  for (const id of imageIds) {
    const media = await loadStoredMedia(id)
    if (!media || media.kind !== 'image') throw new Error(`参考图不存在：${id}`)
  }
  const capabilities = capabilitiesForType(provider?.provider_type || 'newapi')
  const videoIds = body.reference_video_ids || []
  if (videoIds.length) {
    if (!capabilities.ref_video) throw new Error('当前供应商能力未启用参考视频')
    if (!relaySupportsRefVideo(body.model)) throw new Error(`模型 ${body.model} 暂不支持参考视频`)
    const cap = relayRefVideoCap(body.model) || 5
    if (videoIds.length > cap) throw new Error(`当前模型最多支持 ${cap} 个参考视频`)
    for (const id of videoIds) {
      const media = await loadStoredMedia(id)
      if (!media || media.kind !== 'video') throw new Error(`参考视频不存在：${id}`)
    }
  }
  const audioIds = body.reference_audio_ids || []
  if (audioIds.length) {
    if (!capabilities.ref_audio) throw new Error('当前供应商能力未启用参考音频')
    const audioCap = relayRefAudioCap(body.model)
    if (audioCap <= 0) throw new Error(`模型 ${body.model} 未声明参考音频能力（capabilities.ref_audio_cap）`)
    if (!imageIds.length && !videoIds.length && !audioCanStandalone(body.model)) {
      throw new Error('Seedance 2.0 的参考音频必须搭配至少一张参考图或参考视频；2.5 可单独使用音频')
    }
    if (audioIds.length > audioCap) throw new Error(`当前模型最多支持 ${audioCap} 段参考音频`)
    for (const id of audioIds) {
      const media = await loadStoredMedia(id)
      if (!media || media.kind !== 'audio') throw new Error(`参考音频不存在：${id}`)
    }
  }
}

function schedule(): void {
  void tick()
}

async function tick(): Promise<void> {
  await hydrate()
  while (activeRuns.size < concurrency) {
    const next = [...tasks.values()]
      .filter((task) => task.status === 'queued')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
    if (!next) break
    const now = nowText()
    next.status = 'running'
    next.started_at = now
    next.attempts = Number(next.attempts || 0) + 1
    next.updated_at = now
    await persistTask(next)
    const run = runTask(next).finally(() => {
      activeRuns.delete(next.id)
      schedule()
    })
    activeRuns.set(next.id, run)
  }
}

function providerMismatch(task: VideoTask): string {
  const snapshot = String(task.provider_base_url || '').replace(/\/+$/, '')
  const current = normalizeBaseUrl(String(getActiveProvider()?.base_url || ''))
  if (snapshot && current && snapshot !== current) {
    return `任务创建时的供应商是 ${snapshot}，当前已切换到 ${current}；为避免串单，请切回原供应商后再执行`
  }
  return ''
}

async function runTask(task: VideoTask): Promise<void> {
  const taskId = task.id
  try {
    const mismatch = providerMismatch(task)
    if (mismatch) throw new Error(mismatch)
    const generator = new MobileVideoGenerator()
    const output = await generator.generateSingleVideo({
      prompt: task.prompt,
      referenceImageIds: task.reference_ids,
      referenceVideoIds: task.reference_video_ids,
      referenceAudioIds: task.reference_audio_ids,
      durationSec: task.duration,
      aspectRatio: task.aspect_ratio,
      resolution: task.resolution,
      model: task.model,
      onTaskId: (providerTaskId) => {
        task.provider_task_id = providerTaskId
        task.updated_at = nowText()
        void persistTask(task)
      },
    })
    await dbPut('videos', {
      taskId,
      data: output.bytes,
      contentType: 'video/mp4',
      savedAt: Date.now(),
    } as VideoRecord)
    const usage = output.usage || {}
    const totalTokens = Number(usage.total_tokens || 0)
    const totalSeconds = Number(usage.total_seconds || usage.duration || 0)
    const cost = costFromUsage(
      task.model,
      task.resolution,
      task.duration,
      totalTokens,
      totalSeconds,
      task.provider_base_url || '',
    )
    task.status = 'succeeded'
    task.provider_task_id = generator.lastTaskId || task.provider_task_id || null
    task.output_path = `idb://videos/${taskId}.mp4`
    task.video_url = generator.lastVideoUrl || null
    task.error = null
    task.usage = usage
    task.total_tokens = totalTokens
    task.total_seconds = totalSeconds
    task.cost_estimate = cost
    task.finished_at = nowText()
    task.updated_at = nowText()
    await persistTask(task)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    task.status = 'failed'
    task.error = message.slice(0, 2000)
    task.finished_at = nowText()
    task.updated_at = nowText()
    await persistTask(task)
  }
}

export function clampWorkers(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_WORKERS
  return Math.max(1, Math.min(MAX_WORKERS, Math.trunc(value)))
}

export function setTaskConcurrency(value: number): number {
  concurrency = clampWorkers(value)
  if (schedulerStarted) schedule()
  return concurrency
}

export async function startTaskScheduler(): Promise<void> {
  await hydrate()
  if (schedulerStarted) return
  schedulerStarted = true
  const message = '服务重启导致任务中断；如上游已提交，请先核对上游状态再决定是否重试'
  for (const task of tasks.values()) {
    if (task.status !== 'running') continue
    task.status = 'failed'
    task.error = message
    task.finished_at = nowText()
    task.updated_at = nowText()
    await persistTask(task)
  }
  schedule()
}

// 应用回到前台时调用：WebView 定时器可能被系统挂起，唤醒后立刻检查队列。
export function resumeTasks(): void {
  if (schedulerStarted) schedule()
}

export async function createTask(input: unknown): Promise<{ task_id: string; status: string }> {
  await hydrate()
  const body = parseInput(input)
  await validateSubmitInput(body)
  const provider = getActiveProvider()
  const now = nowText()
  const task: VideoTask = {
    id: `vt_${randomHex(16)}`,
    status: 'queued',
    model: body.model,
    prompt: body.prompt,
    duration: body.duration,
    aspect_ratio: body.aspect_ratio || '9:16',
    resolution: body.resolution || '720p',
    reference_ids: body.reference_ids || [],
    reference_video_ids: body.reference_video_ids || [],
    reference_audio_ids: body.reference_audio_ids || [],
    provider_task_id: null,
    provider_name: provider?.provider_name || null,
    provider_base_url: provider?.base_url || null,
    output_path: null,
    video_url: null,
    error: null,
    usage: {},
    total_tokens: 0,
    total_seconds: 0,
    cost_estimate: null,
    attempts: 0,
    started_at: null,
    finished_at: null,
    created_at: now,
    updated_at: now,
  }
  await persistTask(task)
  schedule()
  return { task_id: task.id, status: 'queued' }
}

async function requireTask(taskId: string): Promise<VideoTask> {
  await hydrate()
  const task = tasks.get(taskId)
  if (!task) throw new Error('任务不存在')
  return task
}

export async function listTasks(limit = 100): Promise<{ tasks: VideoTask[] }> {
  await hydrate()
  const rows = [...tasks.values()]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, Math.max(1, Math.min(Math.trunc(limit) || 100, 200)))
  return { tasks: rows }
}

export async function getTask(taskId: string): Promise<VideoTask> {
  return requireTask(taskId)
}

export async function retryTask(taskId: string): Promise<{ task_id: string; status: string }> {
  const task = await requireTask(taskId)
  if (task.status !== 'failed') throw new Error('只有失败任务可以重试')
  if (task.provider_task_id) {
    throw new Error('该任务已提交到上游，为避免重复扣费，请先核对上游任务状态')
  }
  const now = nowText()
  task.status = 'queued'
  task.error = null
  task.output_path = null
  task.video_url = null
  task.usage = {}
  task.total_tokens = 0
  task.total_seconds = 0
  task.cost_estimate = null
  task.started_at = null
  task.finished_at = null
  task.updated_at = now
  await persistTask(task)
  schedule()
  return { task_id: taskId, status: 'queued' }
}

export async function reuseTask(taskId: string, input: unknown): Promise<{ task_id: string; status: string }> {
  const task = await requireTask(taskId)
  if (task.status === 'running' || (task.status === 'queued' && task.provider_task_id)) {
    throw new Error('任务正在生成中，请等待结束后再复用')
  }
  const body = parseInput(input)
  await validateSubmitInput(body)
  task.model = body.model
  task.prompt = body.prompt
  task.duration = body.duration
  task.aspect_ratio = body.aspect_ratio || '9:16'
  task.resolution = body.resolution || '720p'
  task.reference_ids = body.reference_ids || []
  task.reference_video_ids = body.reference_video_ids || []
  task.reference_audio_ids = body.reference_audio_ids || []
  task.status = 'queued'
  task.error = null
  task.output_path = null
  task.video_url = null
  task.usage = {}
  task.total_tokens = 0
  task.total_seconds = 0
  task.cost_estimate = null
  task.attempts = 0
  task.provider_task_id = null
  task.started_at = null
  task.finished_at = null
  task.updated_at = nowText()
  await persistTask(task)
  schedule()
  return { task_id: taskId, status: 'queued' }
}

function requireProviderTaskId(task: VideoTask): string {
  const providerTaskId = String(task.provider_task_id || '').trim()
  if (!providerTaskId) throw new Error('该任务没有上游 task_id，无法核对')
  const snapshot = String(task.provider_base_url || '').replace(/\/+$/, '')
  const current = normalizeBaseUrl(String(getActiveProvider()?.base_url || ''))
  if (snapshot && current && snapshot !== current) {
    throw new Error(`任务创建时的供应商是 ${snapshot}，当前是 ${current}；请切回原供应商再核对`)
  }
  return providerTaskId
}

export async function recoverTask(
  taskId: string,
  refreshUrl = false,
): Promise<{ status: string; recovered: boolean; task: VideoTask }> {
  const task = await requireTask(taskId)
  const generator = new MobileVideoGenerator()

  if (task.status === 'succeeded' && task.output_path) {
    if (task.video_url && !refreshUrl) {
      return { status: 'succeeded', recovered: false, task }
    }
    const providerId = requireProviderTaskId(task)
    const result = await generator.queryExistingTask(providerId, task.model, false)
    if (result.status !== 'succeeded') {
      throw new Error(`上游任务状态为 ${result.status}，暂时无法获取视频地址`)
    }
    const videoUrl = result.video_url || generator.lastVideoUrl
    if (!videoUrl) throw new Error('上游任务已完成，但没有返回视频地址')
    task.video_url = videoUrl
    task.updated_at = nowText()
    await persistTask(task)
    return { status: 'succeeded', recovered: false, task }
  }

  const providerId = requireProviderTaskId(task)
  const result = await generator.queryExistingTask(providerId, task.model, true)
  const status = result.status
  if (status === 'queued' || status === 'running') {
    return { status, recovered: false, task }
  }
  if (status === 'failed') {
    task.status = 'failed'
    task.error = `上游任务失败：${result.error || '未知错误'}`
    task.finished_at = nowText()
    task.updated_at = nowText()
    await persistTask(task)
    return { status: 'failed', recovered: false, task }
  }
  if (status !== 'succeeded') {
    return { status, recovered: false, task }
  }
  const output = result.output
  if (!output) throw new Error('上游任务已完成，但没有返回视频地址')
  await dbPut('videos', {
    taskId,
    data: output.bytes,
    contentType: 'video/mp4',
    savedAt: Date.now(),
  } as VideoRecord)
  const usage = output.usage || {}
  const totalTokens = Number(usage.total_tokens || 0)
  const totalSeconds = Number(usage.total_seconds || usage.duration || 0)
  const cost = costFromUsage(
    task.model,
    task.resolution,
    task.duration,
    totalTokens,
    totalSeconds,
    task.provider_base_url || '',
  )
  task.status = 'succeeded'
  task.output_path = `idb://videos/${taskId}.mp4`
  task.video_url = result.video_url || generator.lastVideoUrl || null
  task.error = null
  task.usage = usage
  task.total_tokens = totalTokens
  task.total_seconds = totalSeconds
  task.cost_estimate = cost
  task.finished_at = nowText()
  task.updated_at = nowText()
  await persistTask(task)
  return { status: 'succeeded', recovered: true, task }
}

async function loadVideoBytes(taskId: string): Promise<ArrayBuffer> {
  const record = await dbGet<VideoRecord>('videos', taskId)
  if (!record || !record.data) throw new Error('视频文件不存在')
  return record.data
}

export async function previewTask(taskId: string): Promise<ArrayBuffer> {
  const task = await requireTask(taskId)
  if (task.status !== 'succeeded' || !task.output_path) throw new Error('视频尚未生成成功')
  return loadVideoBytes(taskId)
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    let text = ''
    for (let j = 0; j < slice.length; j += 1) text += String.fromCharCode(slice[j])
    parts.push(text)
  }
  return btoa(parts.join(''))
}

export async function downloadTask(taskId: string): Promise<string> {
  const task = await requireTask(taskId)
  if (task.status !== 'succeeded' || !task.output_path) throw new Error('视频尚未生成成功')
  const bytes = await loadVideoBytes(taskId)
  const filename = `${taskId}.mp4`
  if (Capacitor.isNativePlatform()) {
    // 安卓端：写入应用缓存目录，再调系统分享面板让用户保存到相册/发送给好友。
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const written = await Filesystem.writeFile({
      path: filename,
      data: bytesToBase64(new Uint8Array(bytes)),
      directory: Directory.Cache,
    })
    // 分享面板弹出即可返回，不等待用户选择；用户取消分享不算失败。
    void Share.share({
      title: '卧龙AI 视频',
      text: filename,
      url: written.uri,
      dialogTitle: '保存或分享视频',
    }).catch(() => undefined)
    return `已生成 ${filename}，可在分享面板保存到相册`
  }
  const blob = new Blob([bytes], { type: 'video/mp4' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  return filename
}
