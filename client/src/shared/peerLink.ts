// 抖音分享短链的域名白名单。渲染层不能直接请求第三方域名（会被跨域拦截），
// 短链跳转由主进程代为跟随，这里决定哪些地址允许解析。
const DOUYIN_HOSTS = ['douyin.com', 'iesdouyin.com']

export function isAllowedDouyinUrl(url: unknown): boolean {
  let parsed: URL
  try {
    parsed = new URL(String(url || '').trim())
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  const host = parsed.hostname.toLowerCase()
  return DOUYIN_HOSTS.some((root) => host === root || host.endsWith(`.${root}`))
}
