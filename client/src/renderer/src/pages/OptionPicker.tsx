// 手机端通用底部弹层选择器：与模型选择同一套弹层样式，替代系统原生下拉。
import { useState } from 'react'
import { createPortal } from 'react-dom'

export interface OptionItem {
  value: string
  label: string
  hint?: string
}

interface MobileOptionPickerProps {
  value: string
  options: OptionItem[]
  onChange: (value: string) => void
  title?: string
  placeholder?: string
  disabled?: boolean
  className?: string
}

export function MobileOptionPicker({
  value,
  options,
  onChange,
  title,
  placeholder,
  disabled,
  className,
}: MobileOptionPickerProps) {
  const [open, setOpen] = useState(false)
  const current = options.find((item) => item.value === value)
  const heading = title || '请选择'

  function close() {
    setOpen(false)
  }

  return (
    <>
      <button
        type="button"
        className={`option-picker-trigger${className ? ` ${className}` : ''}`}
        onClick={() => setOpen(true)}
        disabled={disabled || options.length === 0}
        aria-label={heading}
      >
        <span>{current?.label || placeholder || options[0]?.label || '请选择'}</span>
        <span className="option-picker-arrow" aria-hidden="true">▾</span>
      </button>

      {open && createPortal(
        <div className="model-sheet-mask" onClick={close}>
          <div
            className="model-sheet option-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={heading}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="model-sheet-head">
              <strong>{heading}</strong>
              <span>共 {options.length} 项</span>
              <button type="button" className="secondary" onClick={close}>关闭</button>
            </div>
            <div className="model-sheet-list">
              {options.map((item) => {
                const selected = item.value === value
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`model-sheet-item${selected ? ' active' : ''}`}
                    onClick={() => {
                      onChange(item.value)
                      close()
                    }}
                  >
                    <span className="model-sheet-radio" aria-hidden="true" />
                    <span className="model-sheet-text">
                      <strong>{item.label}</strong>
                      {item.hint && <small>{item.hint}</small>}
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
