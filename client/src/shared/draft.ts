export type DraftMedia = {
  reference_id: string
  filename: string
  preview?: string
  compressed?: boolean
  original_size?: number
  size?: number
}

export type CreateDraft = {
  model: string
  prompt: string
  duration: number
  aspectRatio: string
  resolution: string
  references: DraftMedia[]
  videos: DraftMedia[]
  audios: DraftMedia[]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function mediaList(value: unknown): DraftMedia[] {
  if (!Array.isArray(value)) return []
  const result: DraftMedia[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const referenceId = text(item.reference_id)
    if (!referenceId) continue
    result.push({
      reference_id: referenceId,
      filename: text(item.filename),
      preview: typeof item.preview === 'string' ? item.preview : undefined,
      compressed: item.compressed === true,
      original_size: typeof item.original_size === 'number' ? item.original_size : undefined,
      size: typeof item.size === 'number' ? item.size : undefined,
    })
  }
  return result
}

export function parseDraft(raw: string | null): CreateDraft | null {
  if (!raw) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const item = data as Record<string, unknown>
  return {
    model: text(item.model),
    prompt: text(item.prompt),
    duration: typeof item.duration === 'number' && item.duration > 0 ? item.duration : 5,
    aspectRatio: text(item.aspectRatio) || '9:16',
    resolution: text(item.resolution) || '720p',
    references: mediaList(item.references),
    videos: mediaList(item.videos),
    audios: mediaList(item.audios),
  }
}

export function isEmptyDraft(draft: CreateDraft): boolean {
  return !draft.prompt.trim()
    && draft.references.length === 0
    && draft.videos.length === 0
    && draft.audios.length === 0
}

export function serializeDraft(draft: CreateDraft): string | null {
  if (isEmptyDraft(draft)) return null
  try {
    return JSON.stringify(draft)
  } catch {
    return null
  }
}
