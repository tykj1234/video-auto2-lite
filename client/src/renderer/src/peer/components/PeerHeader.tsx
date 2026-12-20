// 同行监控二级页标题栏：标题、副标题、可选返回键和右侧操作区。
import type { ReactNode } from 'react'
import { Icon } from '../icons'

export function PeerHeader({
  title,
  subtitle,
  onBack,
  right,
}: {
  title: string
  subtitle?: string
  onBack?: () => void
  right?: ReactNode
}) {
  return (
    <header className="m-subhead">
      {onBack && (
        <button className="m-back" onClick={onBack} aria-label="返回">
          <Icon name="back" size={22} />
        </button>
      )}
      <div className="m-subhead-text">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {right ? <div className="m-subhead-right">{right}</div> : null}
    </header>
  )
}
