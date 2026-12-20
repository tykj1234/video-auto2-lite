// 账号头像：没有地址或加载失败时显示昵称首字。
import { useState } from 'react'

export function Avatar({ url, name, size = 44 }: { url?: string; name?: string; size?: number }) {
  const [broken, setBroken] = useState(false)
  const label = String(name || '抖').trim().slice(0, 1) || '抖'
  if (!url || broken) {
    return (
      <span className="p-avatar p-avatar-fallback" style={{ width: size, height: size, fontSize: size * 0.4 }}>
        {label}
      </span>
    )
  }
  return (
    <img
      className="p-avatar"
      style={{ width: size, height: size }}
      src={url}
      alt=""
      onError={() => setBroken(true)}
    />
  )
}
