// 视频模型分辨率档位工具：供应商目录会把 768p 归一到 720p 展示，计费/价目表仍用 768p。
// 客户端合并 pricing.by_resolution 与 capabilities.resolutions 时按同档别名去重，避免出现 5 个档位。

/** 同档别名（互通）：720p↔768p、1080p↔1088p、1440p↔2k、4k↔2160p。 */
const RESOLUTION_TWINS: Record<string, string> = {
  '720p': '768p',
  '768p': '720p',
  '1080p': '1088p',
  '1088p': '1080p',
  '1440p': '2k',
  '2k': '1440p',
  '2160p': '4k',
  '4k': '2160p',
}

const RESOLUTION_RANK: Record<string, number> = {
  '480p': 1,
  '512p': 2,
  '608p': 3,
  '720p': 4,
  '768p': 5,
  '1080p': 6,
  '1088p': 7,
  '1440p': 8,
  '2k': 9,
  '2160p': 10,
  '4k': 11,
}

export function normalizeResolution(value: string): string {
  return String(value || '').trim().toLowerCase()
}

/** 返回同档别名；没有别名时返回空字符串。 */
export function resolutionTwin(value: string): string {
  return RESOLUTION_TWINS[normalizeResolution(value)] || ''
}

/** 按清晰度从低到高排序（未知档位排最后）。 */
export function sortResolutions(values: string[]): string[] {
  return [...values].sort(
    (a, b) => (RESOLUTION_RANK[a] ?? 99) - (RESOLUTION_RANK[b] ?? 99) || a.localeCompare(b),
  )
}

/**
 * 合并 pricing 与 capabilities 的分辨率：
 * - pricing 优先（真实可售档位），caps 只补缺；
 * - 若 caps 给的是同档别名（如 pricing 已有 768p，caps 归一成 720p），跳过不重复展示；
 * - 结果按清晰度升序排列。
 */
export function mergeResolutions(primary: string[], extra: string[]): string[] {
  const out: string[] = []
  const add = (raw: string) => {
    const value = normalizeResolution(raw)
    if (!value || out.includes(value)) return
    const twin = resolutionTwin(value)
    if (twin && out.includes(twin)) return
    out.push(value)
  }
  for (const item of primary) add(item)
  for (const item of extra) add(item)
  return sortResolutions(out)
}

/** 当前档位不在可选列表时，优先映射到同档别名（旧草稿 720p → 768p）。 */
export function aliasResolution(current: string, options: string[]): string {
  const value = normalizeResolution(current)
  if (!value) return ''
  if (options.includes(value)) return value
  const twin = resolutionTwin(value)
  return twin && options.includes(twin) ? twin : ''
}
