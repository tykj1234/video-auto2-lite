// 两端共用的页面都会用到的小工具：平台判断、错误文案、金额格式、复制到剪贴板。

// 安卓客户端：UA 为 Android，或由移动端入口（mobile/src/main.tsx）显式打标。
export function isMobileClient(): boolean {
  if (/Android/i.test(navigator.userAgent)) return true
  return Boolean((window as unknown as { __wolongMobile?: boolean }).__wolongMobile)
}

export function errorText(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  void window.video2.app.log('error', 'ui', text).catch(() => undefined)
  return text
}


export function cny(value: number) {
  return `¥${value.toFixed(2).replace(/\.?0+$/, '')}`
}


/** 复制纯文本到剪贴板（原生 WebView / 浏览器通用）。 */
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 回退到 execCommand。
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
