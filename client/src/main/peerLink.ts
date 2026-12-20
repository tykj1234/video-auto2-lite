import { net } from 'electron'
import { isAllowedDouyinUrl } from '../shared/peerLink'

const FOLLOW_TIMEOUT_MS = 12000
const MAX_HOPS = 8
// 抖音对非浏览器 UA 可能不给跳转，按普通浏览器请求。
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
// 不带 persist: 前缀的分区只在内存里：解析短链不带应用其它请求的 Cookie，也不留缓存。
const PARTITION = 'peer-link'

/**
 * 跟随抖音分享短链的跳转，返回最终落地地址；跳到白名单以外的域名时停在最后一跳。
 * 逐跳发起新请求而不用自动跟随：这样才能对每一跳做域名白名单。
 */
export function followDouyinLink(url: string): Promise<string> {
  if (!isAllowedDouyinUrl(url)) return Promise.reject(new Error('只允许解析抖音分享链接'))
  return new Promise((resolve, reject) => {
    let current = url
    let hops = 0
    let settled = false
    let active: Electron.ClientRequest | null = null
    // 只需要状态和跳转地址，响应体一律不读。
    const drop = (request: Electron.ClientRequest) => {
      // 先摘掉全部监听，再留一个空的错误监听：主动中止不算请求失败，
      // 也不会因为没人监听 error 而变成主进程的未捕获异常。
      request.removeAllListeners()
      request.on('error', () => {})
      try {
        request.abort()
      } catch {
        // 请求已经结束时中止会报错，不影响已经拿到的结果。
      }
    }
    // 结果只定一次；定下来以后把还在途的请求收掉，不留挂起的连接。
    const finish = (run: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      run()
      if (active) drop(active)
      active = null
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error('解析短链超时，请稍后重试'))),
      FOLLOW_TIMEOUT_MS,
    )
    const step = () => {
      if (settled) return
      const request = net.request({
        method: 'GET',
        url: current,
        redirect: 'manual',
        partition: PARTITION,
      })
      active = request
      request.setHeader('User-Agent', USER_AGENT)
      // 手动模式下收到跳转后请求会挂起，必须同步处理，否则被取消。
      request.on('redirect', (_statusCode, _method, redirectUrl) => {
        hops += 1
        if (hops > MAX_HOPS) return finish(() => reject(new Error('短链跳转次数过多')))
        let next = ''
        try {
          next = new URL(redirectUrl, current).toString()
        } catch {
          next = ''
        }
        if (!next) return finish(() => reject(new Error('短链跳转地址无效')))
        if (!isAllowedDouyinUrl(next)) return finish(() => resolve(current))
        current = next
        drop(request)
        active = null
        step()
      })
      request.on('response', () => finish(() => resolve(current)))
      request.on('error', (error) =>
        finish(() => reject(new Error(error.message || '解析短链失败'))),
      )
      request.end()
    }
    step()
  })
}
