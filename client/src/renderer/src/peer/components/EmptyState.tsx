// 空状态占位：图标、说明和可选的操作按钮。
import { Icon } from '../icons'

export function EmptyState({
  icon,
  title,
  desc,
  actionLabel,
  onAction,
}: {
  icon: string
  title: string
  desc: string
  actionLabel?: string
  onAction?: () => void
}) {
  return (
    <div className="p-empty">
      <span className="p-empty-icon"><Icon name={icon} size={28} /></span>
      <strong>{title}</strong>
      <p>{desc}</p>
      {actionLabel && onAction && (
        <button className="primary p-empty-btn" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  )
}
