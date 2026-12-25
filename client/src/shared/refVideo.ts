// 参考视频复用：校验从对标/爆款作品下载的原视频，并挑一个支持参考视频的模型。
import type { ModelInfo } from './types'

export interface PendingReferenceVideo {
  /** 桌面版本地文件路径；手机版是原生缓存里的文件名，由桥接层转成可上传路径。 */
  path: string
  filename: string
  durationSec?: number
  size?: number
  width?: number
  height?: number
}

export const REF_VIDEO_MAX_BYTES = 50 * 1024 * 1024
export const REF_VIDEO_MIN_PIXELS = 407696
export const REF_VIDEO_DEFAULT_MAX_SEC = 15
export const REF_VIDEO_MAX_SEC = 30

/** 与后端 ref_video.py 同口径：Seedance 2.5 允许 30 秒，其余参考视频模型 15 秒。 */
export function refVideoLimitForModel(modelId: string): number {
  const low = String(modelId || '').trim().toLowerCase()
  return low.includes('seedance-2-5') || low.includes('seedance-2.5') || low.includes('seedance-2_5')
    ? REF_VIDEO_MAX_SEC
    : REF_VIDEO_DEFAULT_MAX_SEC
}

/** 带入前的基础校验；返回空串表示通过。 */
export function refVideoIssue(video: Pick<PendingReferenceVideo, 'durationSec' | 'size' | 'width' | 'height'> | null | undefined): string {
  if (!video) return ''
  const size = Number(video.size || 0)
  if (size > REF_VIDEO_MAX_BYTES) {
    return `原视频 ${(size / 1024 / 1024).toFixed(1)}MB，超过参考视频 50MB 上限，暂不能带入`
  }
  const width = Number(video.width || 0)
  const height = Number(video.height || 0)
  if (width > 0 && height > 0 && width * height < REF_VIDEO_MIN_PIXELS) {
    return `原视频分辨率 ${width}×${height} 低于 480P，不能作为参考视频`
  }
  const duration = Number(video.durationSec || 0)
  if (duration > REF_VIDEO_MAX_SEC + 0.05) {
    return `原视频约 ${Math.round(duration)} 秒，超过参考视频最长 ${REF_VIDEO_MAX_SEC} 秒上限；请先裁剪到 ${REF_VIDEO_MAX_SEC} 秒内再手动上传`
  }
  return ''
}

/**
 * 挑一个能放下这条参考视频的模型：优先保留当前模型；
 * 超过 15 秒的视频只能选 Seedance 2.5（30 秒上限），没有合适模型返回 null。
 */
export function pickRefVideoModel(
  models: ModelInfo[] | null | undefined,
  currentModel: string,
  durationSec = 0,
): ModelInfo | null {
  const capable = (Array.isArray(models) ? models : []).filter((item) => Number(item.ref_video_cap || 0) > 0)
  const duration = Number(durationSec || 0)
  const eligible = duration > REF_VIDEO_DEFAULT_MAX_SEC + 0.05
    ? capable.filter((item) => refVideoLimitForModel(item.value) >= REF_VIDEO_MAX_SEC)
    : capable
  if (eligible.length === 0) return null
  return eligible.find((item) => item.value === currentModel) || eligible[0]
}
