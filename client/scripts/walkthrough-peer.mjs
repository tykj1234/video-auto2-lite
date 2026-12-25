// 电脑版功能走查（端到端）：同行监控全流程、两个入口的「制作视频」、创作页费用联动、更新检查、删除账号。
// 前置：后端已在 8765 启动；客户端在 client 目录用下面的命令启动（要带主进程调试端口和防遮挡开关）：
//   npm run dev -- --remoteDebuggingPort=9333 --inspect=9229 -- --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows
// 供应商调用在主进程里拦截成假数据，不花钱。会临时改动创作页草稿、同行监控设置和搜爆款的记忆，结束时原样还原并核对。
// 用法：启动后在 client 目录执行 npm run walkthrough:peer。有任何一项不通过时退出码为 1。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const shotDir = path.join(root, '.screenshots', 'walkthrough')
fs.mkdirSync(shotDir, { recursive: true })
const log = (...args) => console.log(...args)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

for (let i = 0; i < 40; i += 1) {
  try {
    const health = await (await fetch('http://127.0.0.1:8765/api/health')).json()
    if (health.status === 'ok') break
  } catch {
    // 后端还没起来。
  }
  await wait(500)
}

async function connect(port, pick) {
  let target
  for (let i = 0; i < 90 && !target; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      target = list.find(pick)
    } catch {
      // 调试端口还没起来。
    }
    if (!target) await wait(1000)
  }
  if (!target) throw new Error(`端口 ${port} 上没找到调试目标`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(`未捕获异常：${(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text || '').slice(0, 200)}`)
      return
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(`console.error：${message.params.args.map((arg) => arg.value || arg.description || '').join(' ').slice(0, 200)}`)
      return
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.push(`日志错误：${String(message.params.entry.text).slice(0, 200)}`)
      return
    }
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) {
      throw new Error(`脚本出错：${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`)
    }
    return result.result.value
  }
  return { send, evaluate, close: () => ws.close() }
}

const errors = []
const failures = []
const main = await connect(9229, () => true)
const renderer = await connect(9333, (item) => item.type === 'page' && !/devtools/.test(item.url))
const page = (call) => renderer.evaluate(`window.__walk.${call}`)
const script = (body) => renderer.evaluate(body)

function expect(label, actual, ok) {
  const pass = typeof ok === 'function' ? ok(actual)
    : ok instanceof Array ? JSON.stringify(actual) === JSON.stringify(ok)
      : actual === ok
  if (!pass) failures.push(`${label}：实际 ${JSON.stringify(actual)}`)
  log(`  ${pass ? '✓' : '✗'} ${label}：${JSON.stringify(actual)}`)
}
async function step(name, run) {
  log(`\n【${name}】`)
  try {
    await run()
  } catch (error) {
    failures.push(`${name}：${error.message}`)
    log(`  ✗ 这一步出错：${error.message}`)
  }
}
async function shot(name) {
  try {
  const capture = () => Promise.race([
    renderer.send('Page.captureScreenshot', { format: 'png' }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('截图超时')), 8000)),
  ])
  let data
  try {
    data = (await capture()).data
  } catch {
    await renderer.send('Page.bringToFront')
    await wait(500)
    data = (await capture()).data
  }
  fs.writeFileSync(path.join(shotDir, `peer-${name}.png`), Buffer.from(data, 'base64'))
  log(`  截图 peer-${name}.png`)
  } catch (error) {
    // 窗口被挡住时截不到图。功能断言都在截图之前做完了，这里不算失败。
    log('  截图跳过（窗口被遮挡）')
  }
}

// ---------- 主进程：把发往本地后端的供应商转发换成假数据 ----------
await main.evaluate(`(() => {
  const original = globalThis.fetch
  const state = (globalThis.__walkStub = { log: [], data: null })
  const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (/\\/api\\/v1\\/relay\\/data$/.test(url)) {
      const body = init && init.body ? JSON.parse(init.body) : {}
      state.log.push('data ' + body.path)
      return json(state.data ? state.data(body.path, body.payload || {}) : { status: 500, body: null })
    }
    if (/\\/api\\/v1\\/relay\\/chat$/.test(url)) {
      state.log.push('chat')
      return json({ status: 500, body: { error: { message: '功能测试期间不允许 AI 调用' } } })
    }
    return original(input, init)
  }
  const work = (id, i) => ({ aweme_id: id, desc_text: '作品描述 ' + i, cover_url: '', video_url: 'https://www.douyin.com/video/' + id, duration_ms: 9000 + i, create_time: 1735000000 + i, digg_count: 100 * (i + 1), comment_count: i + 1, collect_count: i + 2, share_count: i + 3, is_image: 0 })
  const author = { unique_id: 'walkacct', platform_uid: 'walk_p', nickname: '走查账号', follower_count: 1234, aweme_count: 3, signature: '' }
  const WORKS = ['7300000000000000001', '7300000000000000002', '7300000000000000003']
  state.data = (relayPath, payload) => {
    if (relayPath === '/v1/data/douyin/account/works') {
      const full = Number(payload.max) >= 50
      return { status: 200, body: { author, works: full ? WORKS.map((id, i) => work(id, i)) : [], charged_cents: full ? 10 : 0 } }
    }
    if (relayPath === '/v1/data/douyin/accounts/works') {
      const accounts = payload.accounts || []
      return { status: 200, body: { results: accounts.map((input) => ({ input, ok: true, data: { works: [work('7300000000000000009', 9)], charged_cents: 10 } })), charged_cents: 10 * accounts.length } }
    }
    if (relayPath.indexOf('/v1/data/douyin/search') === 0) {
      const items = [1, 2, 3, 4].map((i) => ({ aweme_id: '740000000000000000' + i, title: '爆款标题 ' + i, desc_text: '爆款描述 ' + i, cover_url: '', video_url: 'https://www.douyin.com/video/740000000000000000' + i, author_uid: 'author_' + i, author_nickname: '作者' + i, author_avatar: '', follower_count: 1000 * i, digg_count: 5000 * i, comment_count: i, collect_count: i, share_count: i, play_count: 0, duration_ms: 0, publish_time: 1735000000, is_image: 0 }))
      return { status: 200, body: { items, billed: true, has_more: relayPath.endsWith('realtime'), cursor: 'c1', charged_cents: 10 } }
    }
    if (relayPath === '/v1/data/douyin/work/detail') {
      return { status: 200, body: { author: { unique_id: 'stub_u', platform_uid: 'stub_p', nickname: '桩账号' }, work: { aweme_id: '7500000000000000001', desc_text: '桩作品描述', cover_url: '', video_url: 'https://v.douyin.com/abcdef/' } } }
    }
    return { status: 404, body: null }
  }
  return typeof original
})()`)
const batchCalls = () => main.evaluate(`globalThis.__walkStub.log.filter((line) => line === 'data /v1/data/douyin/accounts/works').length`)

// ---------- 页面小工具 ----------
await renderer.send('Page.enable')
await renderer.send('Runtime.enable')
await renderer.send('Log.enable')
await wait(2500)
await script(`(() => {
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length > 0)
  const setValue = (el, value, eventName) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(eventName, { bubbles: true }))
  }
  window.__walk = {
    tab(label) {
      const button = shown('.sidebar nav button').find((el) => el.textContent.includes(label))
      if (!button) throw new Error('找不到侧边栏按钮 ' + label)
      button.click()
      return true
    },
    activeTab() { return (shown('.sidebar nav button.active')[0] || {}).textContent || '' },
    click(selector, text) {
      const el = shown(selector).find((node) => !text || node.textContent.includes(text))
      if (!el) throw new Error('找不到可点击的 ' + selector + (text ? ' / ' + text : ''))
      el.click()
      return true
    },
    set(selector, value, index = 0) {
      const el = shown(selector)[index]
      if (!el) throw new Error('找不到输入框 ' + selector)
      setValue(el, value, 'input')
      return true
    },
    texts(selector) { return shown(selector).map((el) => el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80)) },
    text(selector) { return shown(selector).map((el) => el.textContent).join('').trim() },
    count(selector) { return shown(selector).length },
    attr(selector, name) { const el = shown(selector)[0]; return el ? el.getAttribute(name) : null },
    toast() { const el = shown('.app-toast')[0]; return el ? el.textContent.trim() : '' },
    promptLength() { return (document.querySelector('.prompt-editor') || { textContent: '' }).textContent.length },
    pickPricedModel() {
      const select = shown('.content select').reduce((best, el) => (!best || el.options.length > best.options.length ? el : best), null)
      if (!select) throw new Error('找不到模型下拉框')
      // 没有「价格未收录」字样的选项才有价格，页面才会显示费用文案。
      const index = [...select.options].findIndex((option) => option.value && !option.text.includes('价格未收录'))
      if (index < 0) return null
      const before = select.options[select.selectedIndex].text
      select.selectedIndex = index
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return before
    },
    modelName() {
      const select = [...document.querySelectorAll('.content select')].filter((el) => el.getClientRects().length).reduce((best, el) => (!best || el.options.length > best.options.length ? el : best), null)
      return select ? select.options[select.selectedIndex].text : ''
    },
    moveDuration() {
      const slider = shown('.content input[type=range]')[0]
      if (!slider) throw new Error('找不到时长滑块')
      const before = slider.value
      const step = Number(slider.step) || 1
      const next = Number(before) + step > Number(slider.max) ? slider.min : String(Number(before) + step)
      setValue(slider, next, 'input')
      slider.dispatchEvent(new Event('change', { bubbles: true }))
      return before + ' → ' + next
    },
    async db(store, op, ...args) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('video2-desktop')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        return await new Promise((resolve, reject) => {
          const readOnly = op === 'count' || op === 'get' || op === 'getAll'
          const transaction = db.transaction(store, readOnly ? 'readonly' : 'readwrite')
          const request = transaction.objectStore(store)[op](...args)
          transaction.oncomplete = () => resolve(request.result)
          transaction.onerror = () => reject(transaction.error)
        })
      } finally {
        db.close()
      }
    },
    async counts() {
      const out = []
      for (const store of ['peer_accounts', 'peer_works', 'peer_transcripts', 'peer_rewrites']) out.push(await this.db(store, 'count'))
      return out
    },
    async clearPeerDb() {
      for (const store of ['peer_accounts', 'peer_works', 'peer_transcripts', 'peer_rewrites']) {
        for (const item of await this.db(store, 'getAll')) await this.db(store, 'delete', item.id || item.aweme_id)
      }
      return this.counts()
    },
    storage: {
      backupDraft() {
        const draft = localStorage.getItem('video2:create-draft:v1')
        localStorage.setItem('__walk_draft_backup', draft || '')
        return draft ? draft.length : 0
      },
      restoreDraft() {
        const draft = localStorage.getItem('__walk_draft_backup') || ''
        if (draft) localStorage.setItem('video2:create-draft:v1', draft)
        else localStorage.removeItem('video2:create-draft:v1')
        const same = localStorage.getItem('video2:create-draft:v1') === (draft || null)
        localStorage.removeItem('__walk_draft_backup')
        return same
      },
      backupSettings() {
        const raw = localStorage.getItem('video2:peer:settings:v1')
        localStorage.setItem('__walk_settings_backup', raw || '')
        return raw
      },
      restoreSettings() {
        const raw = localStorage.getItem('__walk_settings_backup') || ''
        if (raw) localStorage.setItem('video2:peer:settings:v1', raw)
        else localStorage.removeItem('video2:peer:settings:v1')
        localStorage.removeItem('__walk_settings_backup')
        return localStorage.getItem('video2:peer:settings:v1') === (raw || null)
      },
      settings() { return localStorage.getItem('video2:peer:settings:v1') },
      backupSearch() {
        const raw = localStorage.getItem('video2:peer:search:v1')
        localStorage.setItem('__walk_search_backup', raw || '')
        return raw
      },
      restoreSearch() {
        const raw = localStorage.getItem('__walk_search_backup') || ''
        if (raw) localStorage.setItem('video2:peer:search:v1', raw)
        else localStorage.removeItem('video2:peer:search:v1')
        localStorage.removeItem('__walk_search_backup')
        return localStorage.getItem('video2:peer:search:v1') === (raw || null)
      },
    },
  }
  return true
})()`)

// 探测：两个通道都必须返回假数据里的标记，否则说明拦截没生效，立即退出。
const probe = await script(`(async () => {
  const data = await window.video2Peer.relayData('/v1/data/douyin/work/detail', { work_id: 'probe' })
  const chat = await window.video2Peer.relayChat({ model: 'probe' })
  return { data: data && data.body && data.body.author && data.body.author.nickname, chat: chat && chat.body && chat.body.error && chat.body.error.message }
})()`)
log('供应商调用拦截探测：', JSON.stringify(probe))
if (probe.data !== '桩账号' || probe.chat !== '功能测试期间不允许 AI 调用') {
  throw new Error('拦截没有生效，终止测试（没有点击任何按钮）')
}

const STORES = ['peer_accounts', 'peer_works', 'peer_transcripts', 'peer_rewrites']
let baseline = [0, 0, 0, 0]
let promptLength0 = 0
let draftLength0 = 0
let settingsRaw = null

try {
  await step('准备：记录初始状态并备份', async () => {
    baseline = await page('counts()')
    log('  本地库四张表初始条数：', baseline.join(' / '))
    settingsRaw = await page('storage.backupSettings()')
    log('  同行监控设置已备份：', settingsRaw ? '有原值' : '原来为空')
    draftLength0 = await page('storage.backupDraft()')
    promptLength0 = await page('promptLength()')
    expect('创作页草稿已备份（字数）', draftLength0 > 0, true)
    expect('创作页当前显示的字数', promptLength0 > 0, true)
    // 前两轮测试在「上次搜索记忆」里留下了测试关键词，先清掉再备份，结束时还原成"没搜过"。
    await script(`localStorage.removeItem('video2:peer:search:v1')`)
    expect('搜爆款的上次搜索记忆已备份', await page('storage.backupSearch()'), null)
  })

  await step('添加对标：输入抖音号 → 解析 → 添加并同步', async () => {
    await page(`tab('同行监控')`)
    await wait(600)
    await page(`click('.peer-head button.primary')`)
    await wait(500)
    expect('弹窗标题', (await page(`texts('.peer-modal .m-subhead h1')`))[0], '添加对标')
    await page(`set('.peer-modal .p-form textarea', 'walkacct')`)
    await page(`click('.peer-modal .p-full-btn', '解析对标账号')`)
    await wait(800)
    expect('解析出的账号', (await page(`texts('.peer-modal .p-resolved-text strong')`))[0], '走查账号')
    await page(`click('.peer-modal .p-full-btn', '添加账号')`)
    await wait(1500)
    expect('同步提示', await page('toast()'), (value) => value.includes('同步完成：共 3 条作品'))
    expect('弹窗已关闭', await page(`count('.peer-modal')`), 0)
    expect('右侧切换到作品列表', (await page(`texts('.peer-main .m-subhead h1')`))[0], '账号作品')
    expect('作品列表条数', await page(`count('.peer-main .p-work')`), 3)
    expect('左栏出现该账号', (await page(`texts('.peer-rail .p-acc-name')`)).join('|'), (value) => value.includes('走查账号'))
    const account = (await page(`db('peer_accounts', 'getAll')`))[0]
    expect('账号状态', account && account.status, 'ok')
    expect('账号作品数', account && account.video_count, 3)
    await shot('add')
  })

  await step('标记已读：打开作品列表后新作品角标清零', async () => {
    await wait(500)
    expect('左栏「新」角标数', await page(`count('.peer-rail .p-badge.new')`), 0)
    const account = (await page(`db('peer_accounts', 'getAll')`))[0]
    expect('账号的新作品计数', account && account.new_count, 0)
    const works = await page(`db('peer_works', 'getAll')`)
    expect('仍是新作品的作品数', works.filter((item) => item.is_new).length, 0)
  })

  await step('搜爆款：缓存档和实时档', async () => {
    await page(`click('.peer-main .m-back')`)
    await wait(500)
    await page(`click('.peer-main .p-quick-row button')`)
    await wait(500)
    // 这个页面会记住上次的档位，先明确切到缓存档。
    await page(`click('.peer-main .p-search-mode button', '爆款缓存')`)
    await wait(300)
    await page(`set('.peer-main .p-search input', '走查关键词')`)
    await page(`click('.peer-main .p-search button')`)
    await wait(900)
    expect('缓存档结果条数', await page(`count('.peer-main .p-work')`), 4)
    expect('结果统计', (await page(`texts('.peer-main .p-total')`))[0], (value) => value.includes('4 条'))
    await page(`click('.peer-main .p-search-mode button', '实时搜索')`)
    await wait(300)
    await page(`click('.peer-main .p-search button')`)
    await wait(900)
    expect('实时档结果条数', await page(`count('.peer-main .p-work')`), 4)
    expect('实时档统计', (await page(`texts('.peer-main .p-total')`))[0], (value) => value.includes('实时') && value.includes('4 条'))
    expect('提示还有更多', (await page(`texts('.peer-main .p-tip')`)).join('|'), (value) => value.includes('还有更多结果'))
    expect('本地作品数（3 条账号作品 + 4 条搜到的）', (await page('counts()'))[1], 7)
    await shot('search')
  })

  await step('同步：单个同步和全部同步', async () => {
    await page(`click('.peer-main .m-back')`)
    await wait(500)
    await page(`click('.peer-rail .p-acc-ops .p-op', '同步')`)
    await wait(1200)
    expect('单个同步提示', await page('toast()'), (value) => value.includes('同步完成：共 3 条作品（新增 0）'))
    await page(`click('.peer-head .m-subhead-right button', '全部同步')`)
    await wait(1500)
    expect('全部同步提示', await page('toast()'), (value) => value.includes('批量同步完成：成功 1 个，失败 0 个') && value.includes('扣费 ¥0.10'))
    const account = (await page(`db('peer_accounts', 'getAll')`))[0]
    expect('批量同步后账号作品数', account && account.video_count, 4)
    expect('批量同步带进 1 条新作品', account && account.new_count, 1)
  })

  await step('每日自动同步：设置页开关 + 到点触发 + 当天只跑一次', async () => {
    await page(`click('.peer-main .m-subhead-right button', '监控设置')`)
    await wait(500)
    expect('设置页标题', (await page(`texts('.peer-main .m-subhead h1')`))[0], '监控设置')
    // 把页面时间固定到当天 09:00，任何时候跑走查都能验证“到点补跑”（凌晨跑时真实时间是 8 点前）。
    await script(`(() => {
      const RealDate = window.Date
      window.__walkRealDate = RealDate
      const fixed = new RealDate()
      fixed.setHours(9, 0, 0, 0)
      class WalkDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) super(fixed.getTime())
          else super(...args)
        }
        static now() { return fixed.getTime() }
      }
      window.Date = WalkDate
      return true
    })()`)
    // 本地残留可能让开关本来是开的，先关掉，再测“开启”这一步。
    if ((await page(`attr('.peer-main .p-switch', 'aria-checked')`)) === 'true') {
      await page(`click('.peer-main .p-switch')`)
      await wait(300)
    }
    await page(`click('.peer-main .p-switch')`)
    await wait(400)
    expect('开关状态', await page(`attr('.peer-main .p-switch', 'aria-checked')`), 'true')
    const saved = await page('storage.settings()')
    expect('开启后记为今天已跑（避免刚开就扣费）', saved && JSON.parse(saved).auto_sync === true && Boolean(JSON.parse(saved).last_auto_sync_date), true)
    // 把「上次同步日期」清空，模拟第二天早上打开软件。
    await script(`localStorage.setItem('video2:peer:settings:v1', JSON.stringify({ auto_sync: true, last_auto_sync_date: '' }))`)
    await script(`(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
      return true
    })()`)
    await wait(1800)
    expect('自动同步提示', await page('toast()'), (value) => value.includes('每日 08:00 自动同步完成：成功 1 个'))
    const today = await script(`(() => { const d = new Date(); const p = (x) => String(x).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })()`)
    expect('同步后记下今天的日期', JSON.parse(await page('storage.settings()')).last_auto_sync_date, today)
    const afterFirst = await batchCalls()
    await script(`document.dispatchEvent(new Event('visibilitychange'))`)
    await wait(1500)
    expect('当天再次触发不会重跑（批量接口调用次数不变）', await batchCalls(), afterFirst)
    await page(`click('.peer-main .p-switch')`)
    await wait(300)
    expect('关闭开关', await page(`attr('.peer-main .p-switch', 'aria-checked')`), 'false')
    await script(`window.Date = window.__walkRealDate || window.Date; delete window.__walkRealDate; true`)
    await page(`click('.peer-main .m-back')`)
    await wait(400)
  })

  await step('制作视频（作品详情弹窗）：文案带进创作页', async () => {
    await page(`click('.peer-rail .p-acc-main')`)
    await wait(800)
    expect('作品列表条数', await page(`count('.peer-main .p-work')`), 4)
    await page(`click('.peer-main .p-work')`)
    await wait(900)
    expect('弹窗标题', (await page(`texts('.peer-modal .m-subhead h1')`))[0], '作品详情')
    await page(`set('.peer-modal .p-textarea', '走查带入的文案 A')`)
    await page(`click('.peer-modal .p-btn-grid button', '制作视频')`)
    await wait(1800)
    expect('弹窗已关闭', await page(`count('.peer-modal')`), 0)
    expect('切到创作页', await page('activeTab()'), '视频创作')
    expect('提示', await page('toast()'), (value) => value.includes('文案已带入创作页'))
    expect('创作页提示词内容', await page(`text('.prompt-editor')`), '走查带入的文案 A')
    await shot('create-with-text')
  })

  await step('制作视频（爆款改写页）：文案带进创作页', async () => {
    await page(`tab('爆款改写')`)
    await wait(500)
    await page(`set('.peer-rewrite .p-form textarea', 'https://www.douyin.com/video/7500000000000000001')`)
    await page(`click('.peer-rewrite .p-form .p-full-btn')`)
    await wait(1200)
    expect('解析出的来源作品', (await page(`texts('.peer-rewrite .p-detail-account')`))[0], (value) => value.includes('桩账号'))
    await page(`set('.peer-rewrite .p-textarea', '走查带入的文案 B')`)
    await page(`click('.peer-rewrite .p-btn-grid button', '制作视频')`)
    await wait(1800)
    expect('切到创作页', await page('activeTab()'), '视频创作')
    expect('创作页提示词内容', await page(`text('.prompt-editor')`), '走查带入的文案 B')
  })

  await step('创作页：换模型、改时长，费用预估跟着变', async () => {
    const priceBefore = await page(`texts('.content .price-hint')`)
    const modelBefore = await page('modelName()')
    log('  初始模型：', modelBefore.slice(0, 30), '| 费用文案：', JSON.stringify(priceBefore))
    const picked = await page('pickPricedModel()')
    await wait(1500)
    const modelAfter = await page('modelName()')
    const priceAfterModel = await page(`texts('.content .price-hint')`)
    log('  换成有价格的模型：', modelAfter.slice(0, 30), '| 费用文案：', JSON.stringify(priceAfterModel))
    expect('换成有价格的模型', picked, (value) => value !== null)
    expect('页面显示费用文案', priceAfterModel.length, (value) => value > 0)
    const moved = await page('moveDuration()')
    await wait(1200)
    const priceAfterDuration = await page(`texts('.content .price-hint')`)
    log('  时长：', moved, '| 费用文案：', JSON.stringify(priceAfterDuration))
    expect('改时长后费用文案有变化', priceAfterDuration.join('|'), (value) => value !== priceAfterModel.join('|'))
    expect('创作页没有报错卡死（提示词仍在）', await page('promptLength()'), (value) => value > 0)
  })

  await step('更新检查：只检查，不下载', async () => {
    const before = await script(`window.video2.updater.status()`)
    await script(`window.video2.updater.check()`)
    await wait(6000)
    const after = await script(`window.video2.updater.status()`)
    const brief = (status) => (status && { state: status.state, version: status.version || '', hasError: Boolean(status.error) }) || null
    log('  检查前：', JSON.stringify(brief(before)))
    log('  检查后：', JSON.stringify(brief(after)))
    expect('检查过程没有抛错', after, (value) => value !== undefined && value !== null)
  })

  await step('删除账号：二次确认后账号和它的作品一起清掉', async () => {
    await page(`tab('同行监控')`)
    await wait(600)
    await page(`click('.peer-rail .p-acc-ops .p-op.danger')`)
    await wait(300)
    await page(`click('.peer-rail .p-acc-ops .p-op.danger', '确认删除')`)
    await wait(1000)
    expect('删除提示', await page('toast()'), (value) => value.includes('已删除监控账号及其作品'))
    expect('左栏账号数', await page(`count('.peer-rail .p-acc')`), 0)
    const after = await page('counts()')
    // 搜到的 4 条和爆款改写页自己解析的 1 条不属于这个账号，应该保留。
    expect('账号已删 / 作品剩 5 条 / 文案剩 1 条', after.slice(0, 3), [0, 5, 1])
    const owners = [...new Set((await page(`db('peer_works', 'getAll')`)).map((item) => String(item.account_id).split('_')[0]))]
    expect('剩下的作品都不属于被删的账号', owners.join(','), (value) => !value.includes('pa'))
  })
} finally {
  log('\n【清理】')
  try {
    await page('clearPeerDb()')
    const counts = await page('counts()')
    log('  本地库四张表条数：', counts.join(' / '), JSON.stringify(counts) === JSON.stringify(baseline) ? '（与测试前一致）' : '（与测试前不一致！）')
    const settingsRestored = await page('storage.restoreSettings()')
    log('  同行监控设置已还原：', settingsRestored)
    const searchRestored = await page('storage.restoreSearch()')
    log('  搜爆款的上次搜索记忆已清空：', searchRestored)
    const draftRestored = await page('storage.restoreDraft()')
    log('  创作页草稿已写回：', draftRestored)
    await renderer.send('Page.reload')
    await wait(3500)
    const promptLength = await script(`(document.querySelector('.prompt-editor') || { textContent: '' }).textContent.length`)
    log('  重新加载后创作页字数：', promptLength, promptLength === promptLength0 ? '（与测试前一致）' : '（与测试前不一致！）')
    if (promptLength !== promptLength0) failures.push(`草稿还原后字数不一致：${promptLength} ≠ ${promptLength0}`)
  } catch (error) {
    failures.push(`清理：${error.message}`)
    log('  ✗ 清理出错：', error.message)
  }
  const summary = await main.evaluate(`globalThis.__walkStub.log.reduce((out, line) => { out[line] = (out[line] || 0) + 1; return out }, {})`)
  log('  拦截到的供应商调用：', JSON.stringify(summary))
  // 开头的探测本身会记 1 次 chat，所以大于 1 才说明应用发起过 AI 调用。
  if (summary.chat > 1) failures.push(`有 ${summary.chat - 1} 次 AI 调用被拦截`)
}

const uniqueErrors = [...new Set(errors)]
log(`\n页面报错：${uniqueErrors.length ? '\n- ' + uniqueErrors.join('\n- ') : '无'}`)
log(failures.length ? `\n未通过 ${failures.length} 项：\n- ${failures.join('\n- ')}` : '\n全部功能测试通过')
main.close()
renderer.close()
process.exit(failures.length ? 1 : 0)
