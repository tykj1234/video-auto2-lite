// 手机端模型选择底部弹层：替代系统原生下拉，带搜索、计费筛选、快捷标签和完整的模型信息。
import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ModelInfo } from '../../../shared/types'
import { matchModelQuery, normalizeModelText } from '../../../shared/modelSearch'
import { modelLatencyShort, modelPriceLabel, modelStatsShort, modelTagsText } from './modelLabels'

export type BillingFilter = 'all' | 'per_request' | 'per_second' | 'token'

export const BILLING_FILTERS: Array<[BillingFilter, string]> = [
  ['all', '全部'],
  ['per_request', '按次'],
  ['per_second', '按秒'],
  ['token', '按Token'],
]

/** 常用模型快捷胶囊：点一下等于往搜索框里填对应关键词。 */
export const MODEL_PRESETS: Array<{ label: string; query: string }> = [
  { label: '全部', query: '' },
  { label: 'SD 2.5', query: 'sd2.5' },
  { label: 'SD 2.0', query: 'sd2.0' },
  { label: '可灵', query: '可灵' },
  { label: '万相', query: '万相' },
  { label: 'H3', query: 'h3' },
]

interface MobileModelPickerProps {
  /** 当前供应商启用的全部视频模型（未筛选）。 */
  models: ModelInfo[]
  value: string
  resolution: string
  billingFilter: BillingFilter
  refVideoOnly: boolean
  query: string
  refreshing: boolean
  onBillingFilter: (value: BillingFilter) => void
  onRefVideoOnly: (value: boolean) => void
  onQuery: (value: string) => void
  onSelect: (modelId: string) => void
  onRefresh: () => void
}

function modelSummary(item: ModelInfo, resolution: string): string {
  return [
    item.pricing ? modelPriceLabel(item.pricing, resolution) : '价格未收录',
    modelStatsShort(item.stats),
    modelLatencyShort(item.stats),
    modelTagsText(item),
  ].join('')
}

export function MobileModelPicker({
  models,
  value,
  resolution,
  billingFilter,
  refVideoOnly,
  query,
  refreshing,
  onBillingFilter,
  onRefVideoOnly,
  onQuery,
  onSelect,
  onRefresh,
}: MobileModelPickerProps) {
  const [open, setOpen] = useState(false)
  const current = models.find((item) => item.value === value) || null
  const visible = models.filter(
    (item) => (billingFilter === 'all' || item.pricing?.mode === billingFilter)
      && (!refVideoOnly || Number(item.ref_video_cap || 0) > 0)
      && matchModelQuery(item, query),
  )

  function close() {
    setOpen(false)
  }

  return (
    <>
      <button type="button" className="model-picker-trigger" onClick={() => setOpen(true)} disabled={!models.length}>
        <span className="model-picker-current">
          <strong>{current?.label || value || (models.length ? '请选择模型' : '暂无可用模型')}</strong>
          <small>{current ? modelSummary(current, resolution) : '点这里选择模型'}</small>
        </span>
        <span className="model-picker-arrow" aria-hidden="true">▾</span>
      </button>

      {open && createPortal(
        <div className="model-sheet-mask" onClick={close}>
          <div
            className="model-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="选择模型"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="model-sheet-head">
              <strong>选择模型</strong>
              <span>共 {visible.length} 个</span>
              <button type="button" className="secondary" onClick={close}>关闭</button>
            </div>
            <input
              className="model-search"
              value={query}
              placeholder="搜索模型：SD2.5 / 可灵 / 万相 / H3"
              onChange={(event) => onQuery(event.target.value)}
            />
            <div className="billing-filter model-sheet-filters">
              <button
                type="button"
                className="model-refresh"
                onClick={onRefresh}
                disabled={refreshing}
              >
                {refreshing ? '更新中…' : '更新模型信息'}
              </button>
              {BILLING_FILTERS.map(([option, text]) => (
                <button
                  key={option}
                  type="button"
                  className={billingFilter === option ? 'active' : ''}
                  onClick={() => onBillingFilter(option)}
                >
                  {text}
                </button>
              ))}
              <button
                type="button"
                className={refVideoOnly ? 'active' : ''}
                onClick={() => onRefVideoOnly(!refVideoOnly)}
              >
                支持参考视频
              </button>
            </div>
            <div className="model-presets model-sheet-presets">
              {MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={normalizeModelText(query) === normalizeModelText(preset.query) ? 'active' : ''}
                  onClick={() => onQuery(
                    normalizeModelText(query) === normalizeModelText(preset.query) ? '' : preset.query,
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="model-sheet-list">
              {visible.length === 0 && (
                <div className="model-sheet-empty">没有匹配的模型，换个关键词或切回「全部」。</div>
              )}
              {visible.map((item) => {
                const selected = item.value === value
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`model-sheet-item${selected ? ' active' : ''}`}
                    onClick={() => {
                      onSelect(item.value)
                      close()
                    }}
                  >
                    <span className="model-sheet-radio" aria-hidden="true" />
                    <span className="model-sheet-text">
                      <strong>{item.label}</strong>
                      <small>{modelSummary(item, resolution)}</small>
                    </span>
                    {selected && <span className="model-sheet-check">当前</span>}
                  </button>
                )
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
