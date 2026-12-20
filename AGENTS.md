# 给 AI 助手的项目约定

卧龙AI / VideoAuto2 Lite。每次会话先读这份文件。发版步骤、安卓打包、更新源配置的细节在 `docs/` 下对应文档里，这里只放每次都要知道的规则和命令。

## 三个部分

- `client/`：电脑版，Electron + React + TypeScript。
- `mobile/`：安卓版，Capacitor，业务逻辑用 TypeScript 重写。
- `server/`：Python FastAPI 后端，打包版由 PyInstaller 生成 `VideoAuto2Server.exe`。

## 两端的边界

- 电脑版不引用 `mobile/`。未经用户明确要求，不改 `mobile/` 下的文件。
- 安卓版打包时直接取用 `client/` 里的共用文件：`renderer/src/App.tsx` 的 5 个页面（创作、任务记录、设置、作品权属、关于与更新）、`renderer/src/styles.css`、`src/shared/` 的 `types` / `draft` / `modelResolution`、`src/preload/index.ts` 里的 `Video2Api` 类型、`dragon-icon.png`。清单和规则见 README「两端共用的代码」。
- 影响是单向的：改共用文件会带到安卓版；改 `mobile/` 或电脑版专有文件，另一端不受影响。
- `Video2Api` 不能新增必填成员、不能改签名，安卓版按它做类型检查。电脑版的新通道走独立全局，现有 `window.video2Peer`，在 `preload/index.ts` 和 `env.d.ts` 里声明。
- 两端版本号共用一条递增号段：0.1.71–0.1.90 是安卓版，电脑版从 0.1.91 接着排。改版本号要同步 `client/package.json`、`client/package-lock.json`（两处）、`CHANGELOG.md`，`README.md` 里的安装包说明也要核对。

## 代码组织

- 不搞大文件：一个组件、一个职责一个文件，单个文件通常控制在几百行以内。
- 同行监控界面在 `client/src/renderer/src/peer/`：`views/` 是页面，`components/` 是公用组件（`TranscriptWorkbench` 被作品详情和爆款改写共用），`core/` 是业务逻辑，`peerApi.ts` 汇总成界面调用的接口。电脑版和手机版的同行监控是两份独立代码，有意不共用。
- 纯函数放 `client/src/shared/`，配 `*.test.mjs`。测试用 Node 自带的 runner（`node --test`，Node 22 直接 import `.ts`），所以这些模块只能用可擦除的 TypeScript 语法，值导入要带扩展名。
- `App.tsx` 是 CRLF 和 LF 混用的换行，整段删改时保持原有换行，否则整文件都变成差异。
- 文案和注释用中文，风格跟周围代码保持一致。

## 改完怎么验证

全部用模拟请求，不产生供应商费用：

```powershell
cd D:\自动化任务\video2\client
npm run check:all
```

这条命令依次跑电脑版类型检查、单测、构建，安卓版回归，后端 pytest。单独跑其中一项：

- 电脑版：`cd client && npm run type-check && npm test && npm run build`
- 改了两端共用的文件：`cd client && npm run check:mobile`
- 后端：`cd server/app && ../.venv/Scripts/python.exe -m pytest ../tests -q`，必须从 `server/app` 运行

另外可以用 `npx tsc --noEmit --noUnusedLocals --noUnusedParameters` 查没用到的导入；`App.tsx` 里那条 `event` 未使用是原有代码，不用管。

新增纯函数要带单测。后端新接口在 `server/tests/` 里用 `httpx.MockTransport` 测，模块引用写 `from api import xxx`，打补丁时传模块对象而不是字符串。

自动检查挡不住外观问题。改了两端共用页面的布局，另一端也要打开看一眼。

## 本地运行与走查

- 后端：`cd server/app && ../.venv/Scripts/python.exe -m uvicorn main:app --host 127.0.0.1 --port 8765`，读 `server/.env`。
- 电脑版：`cd client && npm run dev -- --remoteDebuggingPort=9333 -- --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`。给 Electron 的开关必须放在第二个 `--` 之后，否则 electron-vite 当成未知选项报错。
- electron-vite dev 不会重启主进程。改了 `src/main/` 要完全退出再启动；会残留 `electron.exe`、`electron-vite`、`esbuild.exe` 进程，要一并结束。只按命令名筛进程会误伤别的软件，要带上仓库路径 `video2\client`。
- 开发版客户端的设置在 `%APPDATA%\video-auto2-lite\video2-settings.json`，服务地址和访问令牌已经配好。同行数据在渲染层 IndexedDB，库名 `video2-desktop`，四张表：`peer_accounts`、`peer_works`、`peer_transcripts`、`peer_rewrites`。
- 走查用 CDP 驱动，调试地址 `http://127.0.0.1:9333/json`。窗口被遮挡时截图会挂起，上面两个开关解决；仍然超时就先发 `Page.bringToFront`。
- 走查不要产生真实调用，办法见下一节的拦截方式。走查数据用完要删干净，并核对四张表的条数和走查前一致。

## 红线

- 未经用户明确要求，不 commit、不 push、不打 tag、不发版。
- 不打印、不外传 `server/.env` 里的令牌和 Key。需要读它时只看键名。
- 供应商的数据接口、搜索、AI 调用都按次计费。自动化测试一律用模拟；真实调用每种最多 1 次验证链路，并且动手前先告诉用户。
- 拦截供应商调用：启动时加 `--inspect=9229`，在主进程里替换全局 `fetch`，把 `/api/v1/relay/data` 和 `/api/v1/relay/chat` 换成假响应。页面里的 `window.video2Peer` 改不动，主进程里也没有 `require` 和 `process.mainModule`。装好先做一次探测确认生效，再点任何按钮；走查完用后端日志核对没有请求到达。
- 不要随手点「制作视频」走查。它会覆盖用户创作页的草稿，即 localStorage 的 `video2:create-draft:v1`。必须走这一步时先备份，事后原样还原。
- 电脑版发版会成为仓库的"最新发行版"，必须同时带上当前的 `latest-android.yml`，否则安卓版的更新检查失效。安卓发行版的标签只能通过 API 创建，本地 `git push` 一个 `v…-android` 标签会误触发 Windows 构建。发版步骤见 `docs/构建与发布方法.md`，安卓打包见 `docs/安卓版本机构建APK.md`。

## 和用户沟通

- 用户不写代码，负责提需求和验收。汇报先说结论，用大白话，少用术语，必须用时顺带解释一句。
- 技术方案由助手拿主意并说明理由，不要把一堆选项丢给用户。需要用户决定的只有：是否提交或发版、要不要产生真实费用、产品功能的取舍。
- 承诺了"不花钱""不改某个文件"就要做到。没做到要第一时间如实说明，不要等用户发现。

## 已定下但还没做

- 拆分 `client/src/renderer/src/App.tsx`，约 3265 行，5 个两端共用的页面都在里面。计划每个页面一个文件，`App.tsx` 只保留转出，安卓版不用改。等这次移植提交之后单独做一次提交。
- 电脑版本机离线转写。安装包 99.4MB，Gitee 单文件上限 100MB，运行库和 240MB 模型只能首次使用时下载，先做可行性验证。现在按钮位置保留，提示"下一版支持"。
- 爆款改写用真实抖音链接解析的链路还没验证过，走查用的是假数据。
- 0.1.91 的安装包还没构建。
