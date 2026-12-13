/**
 * 模型搜索：支持常见简称/别名，用户搜「SD2.5」「sd 2.5」「即梦 2.5」「可灵」
 * 都能命中真名 doubao-seedance-2-5 / kling-4.0。
 *
 * 规则：
 * 1. 双方都归一化（小写、去掉空格/横线/下划线/点/斜杠/括号，所以 2.5 → 25）；
 * 2. 查询以别名开头时，换成规范家族名再匹配（sd2.5 → seedance25）；
 * 3. 模型侧把命中的家族别名一起塞进可搜文本，搜「可灵」也能命中 kling。
 */

export interface SearchableModel {
  value: string
  label: string
  official_model?: string
  tags?: string[]
}

interface AliasGroup {
  canonical: string
  aliases: string[]
}

const ALIAS_GROUPS: AliasGroup[] = [
  { canonical: 'seedance', aliases: ['seedance', 'sd', '即梦', '豆包', 'dreamina'] },
  { canonical: 'kling', aliases: ['kling', 'kl', '可灵'] },
  { canonical: 'wan', aliases: ['wan', '万相', '通义'] },
  { canonical: 'minimax', aliases: ['minimax', 'mm', 'h3', '海螺'] },
  { canonical: 'yuxi', aliases: ['yuxi', 'yx', 'yuxibox'] },
]

export function normalizeModelText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\-_.·、/\\()（）【】[\]]+/g, '')
}

/** 查询归一化后的所有候选写法（原始 + 别名展开）。 */
export function expandQuery(query: string): string[] {
  const base = normalizeModelText(query)
  if (!base) return []
  const terms = new Set<string>([base])
  for (const group of ALIAS_GROUPS) {
    for (const alias of group.aliases) {
      const token = normalizeModelText(alias)
      if (!token) continue
      if (base === token) {
        terms.add(group.canonical)
      } else if (base.startsWith(token)) {
        terms.add(group.canonical + base.slice(token.length))
      }
    }
  }
  return [...terms]
}

function modelHaystack(model: SearchableModel): string {
  const base = normalizeModelText(
    [model.value, model.label, model.official_model || '', (model.tags || []).join(' ')].join(' '),
  )
  const extras: string[] = []
  for (const group of ALIAS_GROUPS) {
    if (!base.includes(group.canonical)) continue
    extras.push(group.canonical)
    for (const alias of group.aliases) extras.push(normalizeModelText(alias))
  }
  return [base, ...extras].filter(Boolean).join('|')
}

/** 模型是否命中搜索词；空查询视为全部命中。 */
export function matchModelQuery(model: SearchableModel, query: string): boolean {
  const terms = expandQuery(query)
  if (terms.length === 0) return true
  const haystack = modelHaystack(model)
  return terms.some((term) => haystack.includes(term))
}
