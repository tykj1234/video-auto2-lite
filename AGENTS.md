# 给 AI 助手的项目约定

卧龙AI / VideoAuto2 Lite。每次会话先读这份文件。发版步骤、安卓打包、更新源配置的细节在 `docs/` 下对应文档里，这里只放每次都要知道的规则和命令。

## 三个部分

- `client/`：电脑版，Electron + React + TypeScript。
- `mobile/`：安卓版，Capacitor，业务逻辑用 TypeScript 重写。
- `server/`：Python FastAPI 后端，打包版由 PyInstaller 生成 `VideoAuto2Server.exe`。

## 两端的边界

- 电脑版不引用 `mobile/`。未经用户明确要求，不改 `mobile/` 下的文件。
- 安卓版打包时直接取用 `client/` 里的共用文件：`renderer/src/pages/` 整个目录（创作、任务记录、设置、作品权属、关于与更新 5 个页面及其辅助模块，含账号卡片 `AccountCard`、模型选择弹层 `ModelPicker` 和余额状态 `relayBalance`）、`renderer/src/styles.css`、`src/shared/` 的基础模块（`types`、`draft`、`modelResolution`、`modelSearch`、`modelDuration`、`materialDrop`、`account`、`redeem`）、`src/preload/index.ts` 里的 `Video2Api` 类型、`dragon-icon.png`、下载二维码图片 `qr-desktop.webp` 和 `qr-android.webp`。清单和规则见 README「两端共用的代码」。
- `renderer/src/App.tsx` 只剩转出，为的是让安卓版 `mobile/src/MobileShell.tsx` 的引用路径不用改。新页面直接放 `pages/`，不要往 `App.tsx` 里加代码。
- 影响是单向的：改共用文件会带到安卓版；改 `mobile/` 或电脑版专有文件，另一端不受影响。
- `Video2Api` 不能新增必填成员、不能改签名，安卓版按它做类型检查。电脑版的新通道走独立全局，现有 `window.video2Peer`，在 `preload/index.ts` 和 `env.d.ts` 里声明。
- 两端版本号共用一条递增号段：0.1.71–0.1.90 是安卓版，电脑版从 0.1.91 接着排。改版本号要同步 `client/package.json`、`client/package-lock.json`（两处）、`CHANGELOG.md`，`README.md` 里的安装包说明也要核对。

## 代码组织

- 不搞大文件：一个组件、一个职责一个文件，单个文件通常控制在几百行以内。
- 同行监控界面在 `client/src/renderer/src/peer/`：`views/` 是页面，`components/` 是公用组件（`TranscriptWorkbench` 被作品详情和爆款改写共用），`core/` 是业务逻辑，`peerApi.ts` 汇总成界面调用的接口。电脑版和手机版的同行监控是两份独立代码，有意不共用。
- 纯函数放 `client/src/shared/`，配 `*.test.mjs`。测试用 Node 自带的 runner（`node --test`，Node 22 直接 import `.ts`），所以这些模块只能用可擦除的 TypeScript 语法，值导入要带扩展名。
- 两端共用的页面在 `client/src/renderer/src/pages/`：5 个 `XxxPage.tsx` 各一个文件；页面之间的共用部分按主题分文件，`common.ts` 是平台判断与通用小工具，`taskUi.tsx` 是任务相关界面小件，`modelLabels.ts` 是模型价格与能力文案，`relayBalance.ts` 是余额，`promptHtml.ts` 和 `PromptEditor.tsx` 是提示词编辑器，`rightsSections.ts` 是权属协议正文。只属于一个页面的辅助函数写在那个页面文件里。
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

另外可以用 `npx tsc --noEmit --noUnusedLocals --noUnusedParameters` 查没用到的导入；`pages/CreatePage.tsx` 里那条 `event` 未使用是原有代码，不用管。

新增纯函数要带单测。后端新接口在 `server/tests/` 里用 `httpx.MockTransport` 测，模块引用写 `from api import xxx`，打补丁时传模块对象而不是字符串。后端测试统一由 `server/tests/conftest.py` 拦住真实网络：没装模拟的 httpx 请求会在本地直接报连接错误，不会发出去。

自动检查挡不住外观问题。改了两端共用页面的布局，另一端也要打开看一眼。

## 本地运行与走查

- 后端：`cd server/app && ../.venv/Scripts/python.exe -m uvicorn main:app --host 127.0.0.1 --port 8765`，读 `server/.env`。
- 电脑版：`cd client && npm run dev -- --remoteDebuggingPort=9333 --inspect=9229 -- --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`。给 Electron 的开关必须放在第二个 `--` 之后，否则 electron-vite 当成未知选项报错。
- electron-vite dev 不会重启主进程。改了 `src/main/` 要完全退出再启动；会残留 `electron.exe`、`electron-vite`、`esbuild.exe` 进程，要一并结束。只按命令名筛进程会误伤别的软件，要带上仓库路径 `video2\client`。
- 开发版客户端的设置在 `%APPDATA%\video-auto2-lite\video2-settings.json`，服务地址和访问令牌已经配好。同行数据在渲染层 IndexedDB，库名 `video2-desktop`，四张表：`peer_accounts`、`peer_works`、`peer_transcripts`、`peer_rewrites`。
- 走查用 CDP 驱动，调试地址 `http://127.0.0.1:9333/json`。窗口被遮挡时截图会挂起，上面两个开关解决；仍然超时就先发 `Page.bringToFront`。
- 走查不要产生真实调用，办法见「红线」里的拦截方式。走查数据用完要删干净，并核对四张表的条数和走查前一致。
- 完整功能走查有现成脚本：后端和客户端启动后，在 `client` 下执行 `npm run walkthrough:peer`。它自己拦截供应商调用，依次跑添加对标、标记已读、搜爆款两个档位、单个和全部同步、每日自动同步、两个入口的「制作视频」、创作页费用联动、更新检查、删除账号，结束时还原创作页草稿、同行监控设置和搜索记忆。改了 `pages/`、`peer/`、`DesktopShell.tsx` 之后跑一遍。更新检查在开发模式下不工作，只能用打包安装版验证。

## 红线

- 未经用户明确要求，不 commit、不 push、不打 tag、不发版。
- 不打印、不外传 `server/.env` 里的令牌和 Key。需要读它时只看键名。
- 供应商的数据接口、搜索、AI 调用都按次计费。自动化测试一律用模拟；真实调用每种最多 1 次验证链路，并且动手前先告诉用户。
- 拦截供应商调用：启动时加 `--inspect=9229`，在主进程里替换全局 `fetch`，把 `/api/v1/relay/data` 和 `/api/v1/relay/chat` 换成假响应。页面里的 `window.video2Peer` 改不动，主进程里也没有 `require` 和 `process.mainModule`。装好先做一次探测确认生效，再点任何按钮；走查完用后端日志核对没有请求到达。
- 不要随手点「制作视频」走查。它会覆盖用户创作页的草稿，即 localStorage 的 `video2:create-draft:v1`。必须走这一步时先备份，事后原样还原。
- 电脑版发版会成为仓库的"最新发行版"，必须同时带上当前的 `latest-android.yml`，否则安卓版的更新检查失效。发布工作流只匹配桌面版标签 `v*.*.*`，并跳过 `-android` 标签，安卓发行版不会触发 Windows 构建，也不会覆盖桌面发行版附件；安卓标签仍用 API 创建，不要本地 `git push`。发版步骤见 `docs/构建与发布方法.md`，安卓打包见 `docs/安卓版本机构建APK.md`。

## 和用户沟通

- 用户不写代码，负责提需求和验收。汇报先说结论，用大白话，少用术语，必须用时顺带解释一句。
- 技术方案由助手拿主意并说明理由，不要把一堆选项丢给用户。需要用户决定的只有：是否提交或发版、要不要产生真实费用、产品功能的取舍。
- 承诺了"不花钱""不改某个文件"就要做到。没做到要第一时间如实说明，不要等用户发现。

## 已定下但还没做

- 拆分创作页组件内部。`pages/CreatePage.tsx` 约 1280 行，是 `client/src` 里唯一超千行的文件：约 40 个状态和处理函数交织，界面部分 560 行没有分区标记。要拆得重新组织状态，不是搬移，等 0.1.91 发版后单独做，做完要在电脑版实际走查。`pages/SettingsPage.tsx` 约 590 行、`pages/TasksPage.tsx` 约 440 行，暂不拆。
- 电脑版本机离线转写已实现并随 0.1.95 发布：首次使用下载运行库（Gitee 预发行 `asr-runtime-2.0.5` 附件约 79MB，内含独立 ffmpeg）和 SenseVoice 语音包（约 239MB）到 `local-asr/`，安装包不增大；文档见 `docs/电脑版本机离线转写.md`。
- 爆款改写的本机解析真实抖音链接已实测（0.1.100 用分享口令走本机解析成功；0.1.101 手机真机实测解析后自动本机提取口播文案成功，含 `www.douyin.com/video/<id>` 自动改用 iesdouyin 分享页）；走查仍用假数据，供应商作品详情接口用真实链接解析未实测，留待用户验收。
- 0.1.101 已发布（2026-12-27，GitHub + Gitee 双源；Gitee 桌面版保留 0.1.100 与 0.1.101，安卓版保留 0.1.100-android 与 0.1.101-android，另有 `asr-runtime-2.0.5` 运行库预发行）。安装包 98,774,322 字节（SHA-512 `oOCqHCy1iDcN++yof6exGultxo2VGYz9/0EacPR0GBVksoDwDsLfsKgA1a5a/eNRsGEEOjwItxjgZREAqISoMQ==`），APK 43,507,769 字节、versionCode 32；本机 `D:\软件\VideoAuto2` 已装 0.1.101，真机已装安卓版 0.1.101 并实测「解析文案」直接出本机口播文案。真实供应商联调留待用户验收。
- 审计后暂不改的小项，要动时先确认产品取舍：本地库没建索引（账号、作品上千条前不影响）；搜爆款和爆款改写落库的作品（`account_id` 以 `hot_`、`link_` 开头）没有清理入口；AI 费用预估按目录单一 token 单价算，输出是否更贵取决于供应商；同步连续失败 3 次一律标「已暂停」；失败时也会更新「上次同步」时间（实际是上次尝试）；两个弹窗没有焦点管理。
- Electron 33 已过官方安全支持期，升级到受支持版本要单独验证更新、内置后端拉起和打包，暂缓。
- 注册入口已做并随 0.1.95 发布：设置页“还没有账号？”外链打开中转注册页 `https://122.51.215.66/portal/register`，同时显示和复制注册网址；注册登录后到「API Keys」复制 Key 回软件。后续如做弹出注册页或注册后自动带 Key，需要中转提供对应 API。
- 对标/爆款视频复用参考视频已在 0.1.99 实现（保留原视频、校验 ≤50MB/≥480P/≤15–30 秒、自动选支持参考视频的模型并带入创作页）；超长自动裁剪放二期。调研与实施记录见 `docs/待实施-注册入口与对标视频复用调研.md`。
