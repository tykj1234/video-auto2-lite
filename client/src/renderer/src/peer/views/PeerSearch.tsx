// 搜爆款（右侧内容区）：按关键词搜热门作品，分缓存档和实时档。
import { useRef, useState } from 'react'
import { Icon } from '../icons'
import { peer } from '../peerApi'
import { errorText, type PeerRoute } from '../peerUi'
import { PeerHeader } from '../components/PeerHeader'
import { EmptyState } from '../components/EmptyState'
import type { PeerSearchItem, PeerSearchMode } from '../../../../shared/peerTypes'
import { formatChargedCents, formatCount, formatPublishTime } from '../../../../shared/peerPure'

export const SEARCH_STORE_KEY = 'video2:peer:search:v1'
// 后端对关键词的长度上限。
const MAX_KEYWORD_LENGTH = 100

export interface PeerSearchState {
  keyword: string
  items: PeerSearchItem[]
  at: string
  mode: PeerSearchMode
  sort: 'like' | 'general'
  days: number
  hasMore?: boolean
}

export function loadSearchState(): PeerSearchState | null {
  try {
    const raw = window.sessionStorage.getItem(SEARCH_STORE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PeerSearchState>
    if (!parsed || !Array.isArray(parsed.items)) return null
    const days = [0, 7, 30, 90].includes(Number(parsed.days)) ? Number(parsed.days) : 0
    return {
      keyword: String(parsed.keyword || ''),
      items: parsed.items,
      at: String(parsed.at || ''),
      mode: parsed.mode === 'realtime' ? 'realtime' : 'cache',
      sort: parsed.sort === 'general' ? 'general' : 'like',
      days,
      hasMore: parsed.hasMore === true,
    }
  } catch {
    return null
  }
}

export function saveSearchState(state: PeerSearchState) {
  try {
    window.sessionStorage.setItem(SEARCH_STORE_KEY, JSON.stringify(state))
  } catch {
    // 忽略会话存储失败。
  }
}

export const SEARCH_DAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '不限时间' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
]

export function PeerSearch({
  onBack,
  onPush,
  onToast,
}: {
  onBack: () => void
  onPush: (route: PeerRoute) => void
  onToast: (message: string) => void
}) {
  // 会话里恢复上次结果只读一次，之后由状态自己维护。
  const [initial] = useState(loadSearchState)
  const [input, setInput] = useState(initial?.keyword || '')
  const [keyword, setKeyword] = useState(initial?.keyword || '')
  const [items, setItems] = useState<PeerSearchItem[]>(initial?.items || [])
  const [searchAt, setSearchAt] = useState(initial?.at || '')
  const [mode, setMode] = useState<PeerSearchMode>(initial?.mode || 'cache')
  const [sort, setSort] = useState<'like' | 'general'>(initial?.sort || 'like')
  const [days, setDays] = useState<number>(initial?.days || 0)
  const [resultMode, setResultMode] = useState<PeerSearchMode>(initial?.mode || 'cache')
  const [hasMore, setHasMore] = useState(Boolean(initial?.hasMore))
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  // 回车可以连按：用 ref 做闸门，请求没回来之前不再发第二次（每次搜索都计费）。
  const searchingRef = useRef(false)

  async function doSearch() {
    if (searchingRef.current) return
    const word = input.trim()
    if (!word) {
      setError('请输入搜索关键词')
      return
    }
    if (word.length > MAX_KEYWORD_LENGTH) {
      setError(`关键词太长，请控制在 ${MAX_KEYWORD_LENGTH} 个字以内`)
      return
    }
    searchingRef.current = true
    setSearching(true)
    setError('')
    try {
      const result = await peer.search(word, { mode, sort, days })
      const at = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      setKeyword(word)
      setItems(result.items)
      setSearchAt(at)
      setResultMode(result.mode)
      setHasMore(result.has_more)
      saveSearchState({ keyword: word, items: result.items, at, mode: result.mode, sort, days, hasMore: result.has_more })
      const charged = formatChargedCents(result.charged_cents)
      onToast(`搜到 ${result.items.length} 条${result.mode === 'realtime' ? '实时' : ''}作品${result.billed ? `（本次已按次计费${charged ? ` ${charged}` : ''}）` : ''}`)
    } catch (err) {
      const message = errorText(err)
      setError(message)
      onToast(message)
    } finally {
      searchingRef.current = false
      setSearching(false)
    }
  }

  return (
    <div className="m-page m-peer">
      <PeerHeader title="搜爆款" subtitle="按关键词搜抖音热门作品，支持实时档排序与时间筛选" onBack={onBack} />

      <div className="p-search">
        <Icon name="search" size={16} />
        <input
          value={input}
          placeholder="输入关键词，例如：爆款文案 / 零食测评"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void doSearch()
            }
          }}
        />
        <button onClick={() => void doSearch()} disabled={searching}>{searching ? '搜索中' : '搜索'}</button>
      </div>
      <div className="p-pills p-search-mode">
        <button className={mode === 'cache' ? 'active' : ''} onClick={() => setMode('cache')}>爆款缓存</button>
        <button className={mode === 'realtime' ? 'active' : ''} onClick={() => setMode('realtime')}>实时搜索</button>
      </div>
      {mode === 'realtime' && (
        <>
          <div className="p-pills">
            <button className={sort === 'like' ? 'active' : ''} onClick={() => setSort('like')}>最多点赞</button>
            <button className={sort === 'general' ? 'active' : ''} onClick={() => setSort('general')}>综合</button>
          </div>
          <div className="p-pills">
            {SEARCH_DAY_OPTIONS.map((option) => (
              <button
                key={option.value}
                className={days === option.value ? 'active' : ''}
                onClick={() => setDays(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="p-tip">
        {mode === 'realtime'
          ? '实时搜索按关键词实时抓取（覆盖不稳定，部分词可能无结果）；每次 ¥0.10/次，失败不扣费。切换排序/时间后点「搜索」生效。'
          : '每次搜索 ¥0.10/次，上游未收录或失败不扣费。'}
      </div>
      {error && <div className="p-error">{error}</div>}
      {searching && <div className="p-loading">正在搜索热门作品…</div>}
      {!searching && keyword && (
        <div className="p-section-head">
          <h2>「{keyword}」结果</h2>
          <span className="p-total">
            {resultMode === 'realtime' ? '实时 · ' : ''}{items.length} 条{searchAt ? ` · ${searchAt}` : ''}
          </span>
        </div>
      )}
      {!searching && keyword && resultMode === 'realtime' && hasMore && (
        <div className="p-tip">还有更多结果（翻页暂未开放），可加关键词缩小范围。</div>
      )}
      {!searching && keyword && items.length === 0 && (
        <EmptyState
          icon="search"
          title="没有搜到作品"
          desc={resultMode === 'realtime'
            ? '实时档覆盖不稳定，换个更宽泛的关键词或切回「爆款缓存」再试试。'
            : '换个更宽泛的关键词再试试，或检查供应商余额是否充足。'}
        />
      )}
      <div className="p-work-list">
        {items.map((item) => (
          <button
            key={item.aweme_id}
            className="p-work"
            onClick={() => onPush({ view: 'detail', awemeId: item.aweme_id })}
          >
            {item.cover_url ? (
              <img className="p-work-cover" loading="lazy" src={item.cover_url} alt="" />
            ) : (
              <span className="p-work-cover p-cover-empty"><Icon name="video" size={22} /></span>
            )}
            <span className="p-work-main">
              <span className="p-work-title">{item.title || item.desc_text || '（无标题）'}</span>
              <span className="p-work-meta">
                <span>{item.author_nickname || '未知作者'}</span>
                {item.follower_count > 0 && <span>粉丝 {formatCount(item.follower_count)}</span>}
                <span>{formatPublishTime(item.create_time)}</span>
              </span>
              <span className="p-work-stats">
                {item.play_count > 0 && <span><em>播</em>{formatCount(item.play_count)}</span>}
                <span><em>赞</em>{formatCount(item.digg_count)}</span>
                <span><em>评</em>{formatCount(item.comment_count)}</span>
                <span><em>藏</em>{formatCount(item.collect_count)}</span>
                <span><em>转</em>{formatCount(item.share_count)}</span>
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
