// 窗口只允许停留在应用自己的页面里。判断目标地址是不是自己的页面：
// 打包版只认安装目录里打包进来的那套页面文件，开发版只认开发服务器的地址和端口。
export function isOwnPageUrl(target: unknown, homeUrl: string): boolean {
  let page: URL
  let home: URL
  try {
    page = new URL(String(target || '').trim())
    home = new URL(homeUrl)
  } catch {
    return false
  }
  if (home.protocol === 'file:') {
    // 同一个目录下的文件才算，避免 renderer-evil 这类前缀相同、目录不同的地址混进来。
    const homeDir = home.href.slice(0, home.href.lastIndexOf('/') + 1)
    return page.href.startsWith(homeDir)
  }
  return page.origin === home.origin
}
