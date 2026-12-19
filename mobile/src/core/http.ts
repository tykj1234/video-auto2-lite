// 网络层：原生环境走 CapacitorHttp（不受 WebView CORS 限制），浏览器调试回退 fetch。
import { Capacitor, CapacitorHttp, type HttpOptions } from '@capacitor/core'

export interface HttpRequestOptions {
  url: string
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  headers?: Record<string, string>
  body?: unknown
  /** 二进制请求体（预签名直传 PUT 用）；与 body 二选一。 */
  rawBody?: Uint8Array<ArrayBuffer>
  timeoutMs?: number
  responseKind?: 'text' | 'bytes'
}

export interface HttpResponse {
  status: number
  text: string
  bytes: ArrayBuffer | null
  headers: Record<string, string>
  /** 跟随重定向后的最终地址（短链解析用），拿不到时回退请求地址。 */
  finalUrl: string
}

function normalizeHeaders(input: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input || typeof input !== 'object') return out
  if (typeof Headers !== 'undefined' && input instanceof Headers) {
    input.forEach((value, key) => {
      out[key.toLowerCase()] = value
    })
    return out
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (value === undefined || value === null) continue
    out[key.toLowerCase()] = String(value)
  }
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    let text = ''
    for (let j = 0; j < slice.length; j += 1) text += String.fromCharCode(slice[j])
    parts.push(text)
  }
  return btoa(parts.join(''))
}

function toArrayBuffer(value: unknown): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value
  if (ArrayBuffer.isView(value)) {
    const view = value
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  return new TextEncoder().encode(text).buffer
}

function base64ToArrayBuffer(text: string): ArrayBuffer {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export async function httpRequest(options: HttpRequestOptions): Promise<HttpResponse> {
  const method = options.method || 'GET'
  const timeout = options.timeoutMs ?? 15000
  const wantBytes = options.responseKind === 'bytes'
  if (Capacitor.isNativePlatform()) {
    const request: HttpOptions = {
      url: options.url,
      method,
      headers: options.headers,
      connectTimeout: timeout,
      readTimeout: timeout,
    }
    if (options.rawBody) {
      // Android 原生层不支持直接传二进制：按 CapacitorHttp 约定用 base64 + dataType=file。
      request.data = bytesToBase64(options.rawBody)
      request.dataType = 'file'
    } else if (options.body !== undefined) {
      request.data = options.body
    }
    if (wantBytes) request.responseType = 'arraybuffer'
    const response = await CapacitorHttp.request(request)
    const headers = normalizeHeaders(response.headers)
    const finalUrl = String((response as { url?: string }).url || options.url)
    if (wantBytes) {
      // Android 原生层对 arraybuffer 返回的是 base64 字符串，需要手动解码为二进制。
      const raw = response.data
      let bytes: ArrayBuffer
      if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
        bytes = toArrayBuffer(raw)
      } else if (typeof raw === 'string') {
        const payload = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
        try {
          bytes = base64ToArrayBuffer(payload)
        } catch {
          bytes = new TextEncoder().encode(raw).buffer
        }
      } else {
        bytes = toArrayBuffer(raw)
      }
      return { status: response.status, text: '', bytes, headers, finalUrl }
    }
    const text = typeof response.data === 'string'
      ? response.data
      : JSON.stringify(response.data ?? '')
    return { status: response.status, text, bytes: null, headers, finalUrl }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const init: RequestInit = {
      method,
      headers: options.headers,
      signal: controller.signal,
    }
    if (options.rawBody) init.body = options.rawBody
    else if (options.body !== undefined) init.body = JSON.stringify(options.body)
    const response = await fetch(options.url, init)
    const headers = normalizeHeaders(response.headers)
    const finalUrl = response.url || options.url
    if (wantBytes) {
      return { status: response.status, text: '', bytes: await response.arrayBuffer(), headers, finalUrl }
    }
    return { status: response.status, text: await response.text(), bytes: null, headers, finalUrl }
  } finally {
    clearTimeout(timer)
  }
}
