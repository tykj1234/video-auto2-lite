// 从 server/app/api/uploads.py、image_compress.py、generators/ref_audio.py 迁移：
// 参考素材的格式校验、图片 10MB 自动压缩、缩略图预览、音频时长纯解析与本地暂存。
// 移动端没有本地服务端，素材保存在内存中，上传返回虚拟素材 id（ref_/refv_/refa_）。
import type { ReferenceImage } from '../../../client/src/shared/types'
import { dbGet, dbPut } from './db'

export type MediaKind = 'image' | 'video' | 'audio'

// 与 Blob/File 互转的字节统一用独立 ArrayBuffer，避免 SharedArrayBuffer 类型分支。
type Bytes = Uint8Array<ArrayBuffer>

export interface StoredMedia {
  referenceId: string
  kind: MediaKind
  filename: string
  suffix: string
  size: number
  contentType: string
  data: Bytes
  preview: string
  compressed: boolean
  originalSize: number
  durationSec: number
}

const IMAGE_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
}
const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
}
const AUDIO_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

const IMAGE_MAX = 10 * 1024 * 1024
const IMAGE_HARD_MAX = 100 * 1024 * 1024
const VIDEO_MAX = 50 * 1024 * 1024
const AUDIO_MAX = 15 * 1024 * 1024
const PREVIEW_MAX_SIDE = 400

const pendingFiles = new Map<string, File>()
const storedMedia = new Map<string, StoredMedia>()

interface StoredMediaRecord extends Omit<StoredMedia, 'data'> {
  data: ArrayBuffer
}

function persistMedia(record: StoredMedia): void {
  const copy = record.data.buffer.slice(record.data.byteOffset, record.data.byteOffset + record.data.byteLength)
  void dbPut('media', { ...record, data: copy } as StoredMediaRecord)
}

export async function loadStoredMedia(referenceId: string): Promise<StoredMedia | null> {
  const cached = storedMedia.get(referenceId)
  if (cached) return cached
  const record = await dbGet<StoredMediaRecord>('media', referenceId)
  if (!record || !record.data) return null
  const media: StoredMedia = { ...record, data: new Uint8Array(record.data) }
  storedMedia.set(referenceId, media)
  return media
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function extensionOf(filename: string): string {
  const name = String(filename || '')
  const dot = name.lastIndexOf('.')
  if (dot < 0) return ''
  return name.slice(dot).toLowerCase()
}

// 选择器 / 拖拽拿到的 File 先登记成虚拟路径，界面仍按「路径数组 → 逐个上传」的桌面契约调用。
export function registerPickedFile(file: File): string {
  const name = file.name || '未命名文件'
  const path = `mem://${randomHex(6)}/${name}`
  pendingFiles.set(path, file)
  return path
}

function takePendingFile(path: string): File {
  const file = pendingFiles.get(path)
  pendingFiles.delete(path)
  if (!file) throw new Error('参考素材不存在，请重新选择')
  return file
}

function hasAlphaHint(bytes: Bytes, contentType: string): boolean {
  if (contentType === 'image/png' && bytes.length > 25) {
    const colorType = bytes[25]
    return colorType === 3 || colorType === 4 || colorType === 6
  }
  return contentType === 'image/webp' || contentType === 'image/gif'
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

interface CompressedImage {
  data: Bytes
  suffix: string
  contentType: string
}

// 对应 image_compress.compress_image_bytes：逐步降边长/质量，保证结果 ≤10MB。
async function compressImage(bytes: Bytes, contentType: string): Promise<CompressedImage> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: contentType }), {
      imageOrientation: 'from-image',
    })
  } catch {
    throw new Error('图片无法解析，不能自动压缩')
  }
  try {
    const alpha = hasAlphaHint(bytes, contentType)
    const mime = alpha ? 'image/webp' : 'image/jpeg'
    const suffix = alpha ? '.webp' : '.jpg'
    const longest = Math.max(bitmap.width, bitmap.height)
    for (const maxSide of [4096, 3072, 2048, 1536, 1024]) {
      const scale = longest > maxSide ? maxSide / longest : 1
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.drawImage(bitmap, 0, 0, width, height)
      for (const quality of [90, 85, 80, 75, 70, 60]) {
        const blob = await canvasToBlob(canvas, mime, quality / 100)
        if (blob && blob.size <= IMAGE_MAX) {
          return {
            data: new Uint8Array(await blob.arrayBuffer()),
            suffix,
            contentType: mime,
          }
        }
      }
    }
  } finally {
    bitmap.close()
  }
  throw new Error('图片超过 10MB，自动压缩后仍超限，请手动缩小尺寸后重试')
}

// 对应桌面 nativeImage：最长边缩到 400 的 dataURL；透明图保留 PNG。
async function makePreview(bytes: Bytes, contentType: string): Promise<string> {
  const blob = new Blob([bytes], { type: contentType })
  let source: CanvasImageSource | null = null
  let width = 0
  let height = 0
  let cleanup: () => void = () => undefined
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    source = bitmap
    width = bitmap.width
    height = bitmap.height
    cleanup = () => bitmap.close()
  } catch {
    // 部分格式/旧 WebView 不支持 createImageBitmap，退回 <img> 解码。
    const url = URL.createObjectURL(blob)
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image()
        element.onload = () => resolve(element)
        element.onerror = () => reject(new Error('decode failed'))
        element.src = url
      })
      source = image
      width = image.naturalWidth || image.width
      height = image.naturalHeight || image.height
      cleanup = () => URL.revokeObjectURL(url)
    } catch {
      URL.revokeObjectURL(url)
      return ''
    }
  }
  try {
    if (!source || !width || !height) return ''
    const longest = Math.max(width, height)
    const ratio = longest > PREVIEW_MAX_SIDE ? PREVIEW_MAX_SIDE / longest : 1
    const targetWidth = Math.max(1, Math.round(width * ratio))
    const targetHeight = Math.max(1, Math.round(height * ratio))
    const canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight)
    if (hasAlphaHint(bytes, contentType)) return canvas.toDataURL('image/png')
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return ''
  } finally {
    cleanup()
  }
}

export async function uploadReferenceImage(path: string): Promise<ReferenceImage> {
  const file = takePendingFile(path)
  const filename = file.name || 'image'
  const suffix = extensionOf(filename)
  const contentType = IMAGE_TYPES[suffix]
  if (!contentType) throw new Error('仅支持 jpg/jpeg/png/webp/bmp/gif/tif/tiff')
  if (file.size > IMAGE_HARD_MAX) throw new Error('图片超过 100MB，请先缩小尺寸后再上传')
  if (file.size <= 0) throw new Error('上传文件为空')

  const original = new Uint8Array(await file.arrayBuffer())
  const originalSize = original.length
  let data = original
  let finalSuffix = suffix
  let finalType = contentType
  let compressed = false
  if (originalSize > IMAGE_MAX) {
    const result = await compressImage(original, contentType)
    data = result.data
    finalSuffix = result.suffix
    finalType = result.contentType
    compressed = true
  }

  const referenceId = `ref_${randomHex(16)}`
  const preview = await makePreview(data, finalType)
  const record: StoredMedia = {
    referenceId,
    kind: 'image',
    filename,
    suffix: finalSuffix,
    size: data.length,
    contentType: finalType,
    data,
    preview,
    compressed,
    originalSize,
    durationSec: 0,
  }
  storedMedia.set(referenceId, record)
  persistMedia(record)
  const uploaded: ReferenceImage = {
    reference_id: referenceId,
    filename,
    size: data.length,
    preview,
  }
  if (compressed) {
    uploaded.compressed = true
    uploaded.original_size = originalSize
  }
  return uploaded
}

async function uploadPlain(path: string, kind: 'video' | 'audio'): Promise<ReferenceImage> {
  const file = takePendingFile(path)
  const filename = file.name || kind
  const suffix = extensionOf(filename)
  const isVideo = kind === 'video'
  const types = isVideo ? VIDEO_TYPES : AUDIO_TYPES
  const maxBytes = isVideo ? VIDEO_MAX : AUDIO_MAX
  const contentType = types[suffix]
  if (!contentType) {
    throw new Error(isVideo ? '仅支持 mp4/mov 参考视频' : '仅支持 mp3/wav 参考音频')
  }
  if (file.size > maxBytes) {
    throw new Error(`文件不能超过 ${maxBytes / 1024 / 1024}MB`)
  }
  if (file.size <= 0) throw new Error('上传文件为空')

  const data = new Uint8Array(await file.arrayBuffer())
  const referenceId = `${isVideo ? 'refv' : 'refa'}_${randomHex(16)}`
  const record: StoredMedia = {
    referenceId,
    kind,
    filename,
    suffix,
    size: data.length,
    contentType,
    data,
    preview: '',
    compressed: false,
    originalSize: data.length,
    durationSec: isVideo ? probeVideoSeconds(data) : probeAudioSeconds(data),
  }
  storedMedia.set(referenceId, record)
  persistMedia(record)
  return { reference_id: referenceId, filename, size: data.length, preview: '' }
}

export function uploadReferenceVideo(path: string): Promise<ReferenceImage> {
  return uploadPlain(path, 'video')
}

export function uploadReferenceAudio(path: string): Promise<ReferenceImage> {
  return uploadPlain(path, 'audio')
}

export function getStoredMedia(referenceId: string): StoredMedia | null {
  return storedMedia.get(referenceId) || null
}

export async function referenceMediaInfo(mediaId: string): Promise<ReferenceImage> {
  const record = await loadStoredMedia(mediaId)
  if (!record) throw new Error('参考素材不存在')
  return {
    reference_id: record.referenceId,
    filename: record.filename,
    size: record.size,
    preview: record.kind === 'image' ? record.preview : '',
  }
}

// 以下为不依赖 ffmpeg 的音频时长解析（对应 generators/ref_audio.py 的 wav/mp3 部分）。

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[offset + i])
  }
  return out
}

function findAscii(bytes: Uint8Array, needle: string, from = 0): number {
  const first = needle.charCodeAt(0)
  for (let i = from; i + needle.length <= bytes.length; i += 1) {
    if (bytes[i] !== first) continue
    let matched = true
    for (let j = 1; j < needle.length; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        matched = false
        break
      }
    }
    if (matched) return i
  }
  return -1
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0)
    + (bytes[offset + 1] << 16)
    + (bytes[offset + 2] << 8)
    + bytes[offset + 3]
  )
}

function wavSeconds(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let pos = 12
  let byteRate = 0
  while (pos + 8 <= bytes.length) {
    const chunkId = ascii(bytes, pos, 4)
    const chunkSize = view.getUint32(pos + 4, true)
    if (chunkId === 'fmt ') {
      if (chunkSize < 12 || pos + 20 > bytes.length) return 0
      byteRate = view.getUint32(pos + 16, true)
      pos += 8 + chunkSize + (chunkSize & 1)
    } else if (chunkId === 'data') {
      return byteRate > 0 ? chunkSize / byteRate : 0
    } else {
      pos += 8 + chunkSize + (chunkSize & 1)
    }
  }
  return 0
}

function mp3Seconds(bytes: Uint8Array, size: number): number {
  let offset = 0
  if (size >= 10 && ascii(bytes, 0, 3) === 'ID3') {
    const tagSize = ((bytes[6] & 0x7f) << 21)
      | ((bytes[7] & 0x7f) << 14)
      | ((bytes[8] & 0x7f) << 7)
      | (bytes[9] & 0x7f)
    offset = 10 + tagSize
  }
  const scanEnd = Math.min(size, offset + 8192)
  let index = offset
  while (index + 4 <= scanEnd) {
    if (bytes[index] === 0xff && (bytes[index + 1] & 0xe0) === 0xe0) break
    index += 1
  }
  if (index + 4 > scanEnd) return 0

  const version = (bytes[index + 1] >> 3) & 0x03
  const layer = (bytes[index + 1] >> 1) & 0x03
  const bitrateIndex = (bytes[index + 2] >> 4) & 0x0f
  const rateIndex = (bytes[index + 2] >> 2) & 0x03
  const padding = (bytes[index + 2] >> 1) & 0x01
  if (layer !== 1) return 0
  const v1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
  const v2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  const rates: Record<number, number[]> = {
    3: [44100, 48000, 32000],
    2: [22050, 24000, 16000],
    0: [11025, 12000, 8000],
  }
  const bitrate = (version === 3 ? v1 : v2)[bitrateIndex] * 1000
  const sampleRate = (rates[version] || [0, 0, 0])[rateIndex] || 0
  if (!bitrate || !sampleRate) return 0
  const samples = version === 3 ? 1152 : 576
  const frameLen = Math.trunc((samples / 8) * bitrate / sampleRate) + padding

  const body = bytes.subarray(index, Math.min(size, index + Math.max(frameLen, 200)))
  const xingPos = findAscii(body, 'Xing')
  const tagPos = xingPos >= 0 ? xingPos : findAscii(body, 'Info')
  if (tagPos >= 0 && body.length >= tagPos + 12) {
    const flags = readUint32BE(body, tagPos + 4)
    if (flags & 0x0001) {
      const frames = readUint32BE(body, tagPos + 8)
      if (frames) return (frames * samples) / sampleRate
    }
  }
  return size > offset ? ((size - offset) * 8) / bitrate : 0
}

// MP4/MOV 时长解析：沿 box 找到 moov → mvhd，不依赖 ffmpeg。
function mp4Seconds(bytes: Uint8Array<ArrayBufferLike>): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const scan = (start: number, end: number): number => {
    let pos = start
    while (pos + 8 <= end) {
      let boxSize = view.getUint32(pos, false)
      const boxType = ascii(bytes, pos + 4, 4)
      let body = pos + 8
      if (boxSize === 1) {
        if (pos + 16 > end) return 0
        boxSize = view.getUint32(pos + 8, false) * 4294967296 + view.getUint32(pos + 12, false)
        body = pos + 16
      }
      if (boxSize <= 0) return 0
      if (boxType === 'moov') return scan(body, Math.min(pos + boxSize, end))
      if (boxType === 'mvhd') {
        const available = Math.min(32, pos + boxSize - body)
        if (available <= 0 || body + available > bytes.length) return 0
        const version = bytes[body]
        if (version === 1 && available >= 32) {
          const timescale = view.getUint32(body + 20, false)
          const duration = view.getUint32(body + 24, false) * 4294967296 + view.getUint32(body + 28, false)
          return timescale ? duration / timescale : 0
        }
        if (available >= 20) {
          const timescale = view.getUint32(body + 12, false)
          const duration = view.getUint32(body + 16, false)
          return timescale ? duration / timescale : 0
        }
        return 0
      }
      pos += boxSize
    }
    return 0
  }
  return scan(0, bytes.length)
}

export function probeVideoSeconds(bytes: Uint8Array<ArrayBufferLike>): number {
  try {
    if (bytes.length < 16) return 0
    const box = ascii(bytes, 4, 4)
    if (box === 'ftyp' || box === 'moov' || box === 'mdat') return mp4Seconds(bytes)
    return 0
  } catch {
    return 0
  }
}

export function probeAudioSeconds(bytes: Uint8Array<ArrayBufferLike>): number {
  try {
    const size = bytes.length
    if (size < 12) return 0
    const head = ascii(bytes, 0, 4)
    if (head === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return wavSeconds(bytes)
    if (head === 'OggS' || head === 'fLaC') return 0
    return mp3Seconds(bytes, size)
  } catch {
    return 0
  }
}
