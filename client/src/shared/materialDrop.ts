export type MaterialKind = 'image' | 'video' | 'audio'

const EXTENSIONS: Record<MaterialKind, ReadonlySet<string>> = {
  image: new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff']),
  video: new Set(['.mp4', '.mov']),
  audio: new Set(['.mp3', '.wav']),
}

const LABELS = {
  image: '参考图',
  video: '参考视频',
  audio: '参考音频',
} as const

const UNITS = {
  image: '张',
  video: '个',
  audio: '段',
} as const

export function classifyMaterialPath(filePath: string): MaterialKind | null {
  const name = filePath.split(/[\\/]/).pop() || filePath
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  const extension = name.slice(dot).toLowerCase()
  return (Object.keys(EXTENSIONS) as MaterialKind[])
    .find((kind) => EXTENSIONS[kind].has(extension)) || null
}

export function planMaterialDrop(
  paths: string[],
  limits: Record<MaterialKind, { existing: number; cap: number }>,
) {
  const accepted: Record<MaterialKind, string[]> = { image: [], video: [], audio: [] }
  const rejected: string[] = []
  const used = {
    image: limits.image.existing,
    video: limits.video.existing,
    audio: limits.audio.existing,
  }

  for (const path of paths) {
    const name = path.split(/[\\/]/).pop() || path
    const kind = classifyMaterialPath(path)
    if (!kind) {
      rejected.push(`${name}：不支持的素材格式`)
      continue
    }
    const { cap } = limits[kind]
    if (!cap) {
      rejected.push(`${name}：当前模型不支持${LABELS[kind]}`)
      continue
    }
    if (used[kind] >= cap) {
      const remaining = Math.max(0, cap - used[kind])
      const detail = remaining > 0 ? `还能添加 ${remaining} ${UNITS[kind]}` : '已达上限'
      rejected.push(`${name}：${LABELS[kind]}最多 ${cap} ${UNITS[kind]}，${detail}`)
      continue
    }
    accepted[kind].push(path)
    used[kind] += 1
  }

  return { accepted, rejected }
}
