export interface DurationModel {
  durations?: number[]
  duration_by_resolution?: Record<string, number[]>
}

/** 当前清晰度允许的时长；该档没有独立规则时沿用模型总表。 */
export function durationOptionsFor(
  model: DurationModel | null | undefined,
  fallback: number[],
  resolution: string,
): number[] {
  const key = String(resolution || '').trim().toLowerCase()
  const byResolution = model?.duration_by_resolution
  if (key && byResolution && typeof byResolution === 'object') {
    const matchedKey = Object.keys(byResolution).find(
      (item) => item.trim().toLowerCase() === key,
    )
    const scoped = matchedKey ? byResolution[matchedKey] : null
    if (Array.isArray(scoped) && scoped.length > 0) {
      return scoped
    }
  }
  return fallback
}

/** 旧任务或切换清晰度后，把不合法的秒数吸附到最近的可选值。 */
export function nearestDuration(options: number[], current: number): number {
  if (!options.length) return current
  return options.reduce((best, value) => (
    Math.abs(value - current) < Math.abs(best - current) ? value : best
  ), options[0])
}
