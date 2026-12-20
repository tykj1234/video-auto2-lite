# 安卓手机版方案与 TODO

> 目标：把电脑版（Electron 客户端 + 本地 Python 服务端）做成**独立安卓 APK**。
> 手机端自带全部业务逻辑，只有调用上游中转 API 时才联网，不依赖电脑或在线服务器。
> 维护约定：每完成一项就把 `[ ]` 改成 `[x]`，并在「进度记录」补一行日期与结果。

## 1. 总体架构

```text
┌────────────────────────────────────────────────────┐
│ 复用 client/src/renderer（React App.tsx，界面一套代码） │
│      ↓ 调用 window.video2.*（与桌面 preload 同契约）    │
│ mobile/src/bridge（安卓端桥接层，实现 Video2Api）        │
│      ↓                                              │
│ mobile/src/core（TS 核心，从 server/app 逐步迁移）      │
│      ↓ CapacitorHttp（原生网络栈，绕过 WebView CORS）    │
│ 上游中转 API（/v1/models、upload-url、video/generations）│
└────────────────────────────────────────────────────┘
```

- 界面：直接复用 `client/src/renderer/src/App.tsx`，移动端只做布局适配，不重写业务。
- 逻辑：`server/app`（Python，约 7400 行）逐模块迁移为 `mobile/src/core` 下的 TypeScript。
- 存储：设置/供应商/模型缓存先用 localStorage；任务、素材、草稿迁到 SQLite（`@capacitor-community/sqlite`）或文件系统。
- 网络：原生环境用 `CapacitorHttp`（不走 WebView CORS）；浏览器调试回退 `fetch`。

## 2. 关键技术点

| 问题 | 方案 |
|---|---|
| 上游 API 跨域 | `CapacitorHttp` 原生请求（`core/http.ts` 封装） |
| 选择参考图/视频/音频 | `@capacitor/camera` + 文件选择器；上传改用 `File/Blob`，不再依赖本地路径 |
| 下载视频 | `CapacitorHttp` 下载 bytes → 写入相册/应用目录（替代「打开文件夹」） |
| 长任务（5–20 分钟） | 任务状态持久化 + 回前台恢复轮询；可选前台服务常驻通知 |
| 本地存储 | 设置/供应商/模型缓存 localStorage；任务/素材 SQLite 或 IndexedDB |
| 应用更新 | 应用内检查新版本 → 下载 APK → 调系统安装（后续阶段） |
| 桌面端不受影响 | `mobile/` 独立工程，不改 `client/` 现有行为（除非必要且回归通过） |

## 3. 文件映射（server/app → mobile/src/core）

| 后端 Python | 移动端 TS | 说明 |
|---|---|---|
| `generators/newapi_models.py` | `core/models.ts` | 模型表、`spec_for`、`ui_models`、模型家族识别 |
| `relay_client.py` | `core/relayClient.ts` | `/v1/models` 拉取、错误文案、模型解析 |
| `relay_config.py` | `core/providers.ts` | 多供应商 CRUD、激活、脱敏、默认中转判断 |
| `model_catalog.py` | `core/catalog.ts` | 动态价格/能力缓存（30 分钟 TTL） |
| `relay_balance.py` | `core/balance.ts` | 余额查询（仅默认中转） |
| `api/uploads.py`、`relay_upload.py`、`image_compress.py` | `core/uploads.ts` | 素材上传、图片压缩、upload-url |
| `generators/seedance_prompt.py`、`ref_inject` | `core/prompt.ts` | 分镜提示词、参考图编号注入 |
| `generators/newapi_generator.py` | `core/generator.ts` | 三种协议适配（`ark_content` / `newapi_flat` / `yuxi_flat`）与轮询 |
| `generators/ref_video.py`、`ref_audio.py` | `core/refMedia.ts` | 参考视频/音频能力策略、时长校验 |
| `services/`、`storage/database.py` | `core/tasks.ts`、`core/storage.ts` | 任务队列、并发、恢复/重试/复用、本地存储 |
| `model_pricing.py` | `core/pricing.ts` | 计费估算与展示 |

## 4. 分阶段 TODO

### 阶段 0：工程骨架（已完成 ✅）

- [x] 0.1 建 `mobile/` 工程：Capacitor 7 + Vite 5 + React 18，复用 `client` 渲染层
- [x] 0.2 `window.video2` 桥接层契约（类型复用 `client/src/preload` 的 `Video2Api`）
- [x] 0.3 本地设置存储、版本/日志等基础能力
- [x] 0.4 验证：`npm install`、`tsc --noEmit` 0 错误、`vite build` 成功、Edge 手机视口实测渲染无 JS 报错

### 阶段 1：核心逻辑迁移（server/app → mobile/src/core）

- [x] 1.1 模型表与能力解析（`core/models.ts`：`MODEL_SPECS`、`spec_for`、`ui_models`、`is_video_model`、`model_family`、`is_gateway_video_model`）
- [x] 1.2 上游客户端（`core/relayClient.ts`：`/v1/models`、错误文案、模型解析；`core/http.ts` 封装 CapacitorHttp/fetch）
- [x] 1.3 供应商管理（`core/providers.ts`：多供应商 CRUD、激活、脱敏、默认中转、能力表）
- [x] 1.4 模型目录缓存（`core/catalog.ts`：动态价格/能力缓存，30 分钟 TTL）
- [x] 1.5 桥接层接入模型/供应商（替换占位实现，浏览器实测 CRUD 与模型下拉正常）
- [x] 1.6 余额查询（`core/balance.ts`：仅默认中转 `https://122.51.215.66`，5 分钟缓存、429 旧缓存兜底、错误文案映射）
- [x] 1.7 素材选择/校验/压缩与本地暂存（`core/uploads.ts` + `bridge/picker.ts`：系统文件选择、虚拟路径、格式/大小校验、10MB 自动压缩、缩略图、参考音频纯解析时长；upload-url 直传随 1.9 协议适配接入）
- [x] 1.8 提示词构造（`core/prompt.ts`：Seedance 分镜整理、参考图主体绑定、参考视频引用注入、字幕防护）
- [x] 1.9 协议适配与提交（`core/generator.ts` + `core/relayUpload.ts` + `core/refMedia.ts`：`ark_content` / `newapi_flat` / `yuxi_flat` / `-jy` 剪映渠道、upload-url 预签名直传、参考视频/音频校验与载荷、错误文案映射）
- [x] 1.10 任务队列、并发、轮询、恢复/重试/复用（`core/tasks.ts`：并发调度、23 分钟轮询、上游失败捞回、失败重试、同 id 复用、中断任务标记）
- [x] 1.11 任务与素材本地存储（`core/db.ts`：IndexedDB 存任务/参考素材/成片视频，刷新后恢复）
- [x] 1.12 计费估算（`core/pricing.ts`：本地价格表 + 上游动态价，按秒/按次/按 Token 估算）

### 阶段 2：移动端 UI 适配

- [x] 2.1 响应式布局：导航改底部 Tab，创作页单列流式（`mobile/src/styles-mobile.css`）
- [x] 2.2 相册/相机选图、文件选择（隐藏 file input 调起系统选择器，相册/文件/相机入口由系统提供；本地保存用 `@capacitor/filesystem`）
- [x] 2.3 视频保存到相册（原生端写入缓存后调 `@capacitor/share` 系统分享面板保存到相册/发送，浏览器端仍走下载）
- [x] 2.4 触控交互（点击选择替代拖拽，触屏禁用悬浮放大，按钮/删除点击区域加大）
- [x] 2.5 设置页移动端适配（Android UA 隐藏本地后端卡片，保留供应商/并发/缓存/余额；关于页改为安卓版说明 + 发布页下载）
- [x] 2.6 任务页移动端适配（任务卡片单列、预览/下载/复用/重试/详情，真机截图验证）
- [x] 2.7 安卓版改版（`mobile/src/MobileShell.tsx`、`homeSections.ts`、`icons.tsx`、`styles-mobile.css`）：底部精简为 4 个 Tab（首页/创作/作品/我的）；首页数据驱动版块化布局（创作工坊/同行监控/我的服务，入口卡带 NEW/HOT 徽标，后续加功能只改 `homeSections.ts`）；设置/关于/权属/供应商收进「我的」；二级页左上返回并隐藏底栏；卧龙蓝青主题（深海军蓝渐变底 + 青蓝点缀 + 磨砂圆角卡片 + 细线图标）；桌面端渲染零改动（仅导出页面组件与移动端打标）
- [x] 2.8 同行监控移动端（`mobile/src/core/peer.ts` + `mobile/src/PeerMonitor.tsx` + 桥接 `window.video2.peer`）：已改走**中转发数据接口** `/v1/data/douyin/*`（`Authorization: Bearer <中转 Key>`，与 AI 改写共用当前启用的中转供应商，不再单独配置红狐 Key）：
  - 添加对标：粘贴抖音视频分享链接/口令或短链 → `POST /v1/data/douyin/work/detail`（`work_id`/`work_url`）反查作者并展示来源作品（未收录 404 不扣费，提示改用抖音号）；也可输入抖音号（`unique_id`）或平台数字用户ID（`platform_uid`）→ `POST /v1/data/douyin/account/works`（`max:1`）解析账号 → 添加并同步最近 50 条作品（`max:50`）
  - 账号管理/作品列表：同步单个/全部、二次确认删除、赞/评/藏/转排序、近 7/30 天筛选、文案搜索、本地分页加载
  - 批量同步（v1.3 `POST /v1/data/douyin/accounts/works`）：全部同步每批最多 20 个账号、超时 150s，按成功账号数计费；界面进度条按 `ok_count` / `failed_count` 实时展示；失败账号保留在 `results` 里标为失败并显示原因，之后单独点「同步」只重试该账号，不重复扣已成功的账号；旧版中转无批量接口时自动回退逐个同步
  - 作品翻页（v1.2 `page` + `total` + `author.aweme_count`）：单账号每次 50 条，作品页显示「本地 / 共 N 条」，拉完本地后出现「加载更多作品（第 N 页 · ¥0.10/次）」逐页拉取；账号卡片与作品页显示总作品数
  - 实扣展示：响应 `charged_cents` 转为「扣费 ¥0.10」显示在同步/批量/搜索/翻页提示中；价格文案统一为 ¥0.10/次；搜爆款 `is_image` 落库
  - 作品详情：标题文案、文案提取与校对（本机离线转写 + 带入作品描述 + 粘贴/校对口播文案）、AI 改写（当前中转对话模型）、复制链接、看原视频、制作视频带入创作页
  - 搜爆款：缓存档 `POST /v1/data/douyin/search`（`{keyword}`）；实时档 `POST /v1/data/douyin/search/realtime`（`{keyword, sort: like|general, days: 0|7|30|90}`）→ 热门作品列表（作者/粉丝/播放/赞评藏转）→ 进详情改写/制作视频；实时档结果带 `has_more` 提示（翻页未开放）；结果与筛选条件按会话保留，返回不丢
  - 监控设置：每日 08:00 自动同步小开关（默认关闭，开启提示少量费用；8 点后当天首次打开/回前台补跑一次，当天只跑一次，开启当日 8 点后不立刻扣费）+ 中转就绪状态 + 计费说明
  - 错误码按文档 `code` 映射中文提示（`data_not_found` / `insufficient_quota` / `invalid_api_key` / `rate_limit_exceeded` / `upstream_unavailable` 等，失败不扣费）；IndexedDB 新增 `peer_accounts/peer_works/peer_transcripts/peer_rewrites` 4 个 store
  - 说明：作品数据与中转 Key 仅保存在本机
- [x] 2.9 同行监控待中转补充的接口/能力（当前缺口，详见下方「同行监控接口缺口」）
- [x] 2.10 本机离线语音转写（0.1.75，`LocalTranscribePlugin.kt` + `core/localTranscribe.ts` + 详情页/设置页 UI）：全本机链路，不上传视频/音频到中转
  - 链路：手机请求抖音分享页（手机 UA + Referer）→ 解析 `_ROUTER_DATA` 取 `play_addr` 与作者信息 → OkHttp/HttpURLConnection 本机下载 mp4 到 App 缓存 → Android `MediaExtractor + MediaCodec` 抽音频并重采样 16k 单声道 → `sherpa-onnx 2.0.4` + SenseVoice-Small int8 本机识别（超 25s 自动按静音点切段）→ 文案填入详情页并自动保存；视频抽完音频立刻删除
  - 模型：SenseVoice int8 约 240MB（`model.int8.onnx` 239,233,841 字节 + `tokens.txt` 315,894 字节），默认从 hf-mirror 单文件直链按需下载（支持断点续传/校验/删除重下，可在设置页管理，不塞进 APK）；AAR 放 `mobile/android/app/libs/sherpa-onnx-2.0.4.aar`，`ndk.abiFilters` 只保留 `arm64-v8a`，APK 约 42MB；`android:largeHeap="true"`
  - 失败引导：作品已删除/仅自己可见 → 「该作品无法访问：抱歉，作品不见了…」；图文/无音轨 → 提示用作品描述；解析/下载失败 → 引导手动粘贴文案；已取消 → 提示已取消
  - 真机实测（华为 ANA-AN00，Android 12，8G 内存）：11.7s 抖音视频总耗时 5.5s（下载 2.9s、抽音频 1.4s、ASR 0.5s、模型加载 1.6s）；149s 长视频总耗时 21.5s（抽音频 13.0s、ASR 8.3s，6 段），文案基本准确；模型 239MB 下载+校验通过（本机 adb reverse 服务）；已删除作品错误提示正确
  - 说明：模型默认下载源为 hf-mirror（公网单连接约 170KB/s，首次下载可能较久；后续可放自有静态服务器并通过 `baseUrl` 覆盖）；网页版后续可复用同一 UI 抽象走服务端转写
- [x] 2.11 0.1.76 体验修复（6 项反馈）
  - 带入作品描述改为追加：`appendWorkDesc` 空文案填入、已有文案追加到末尾不覆盖、已包含则跳过，按钮文案随状态切换「带入/追加作品描述」（单测 4 项）
  - 创作页时长旁新增建议口播字数（仅安卓显示）：按 15 秒约 110 字等比换算（5 秒 37 字、15 秒 110 字、30 秒 220 字）
  - 手机端「插入引用」浮层改紧凑：`max-height 200px` 可滚动、条目 44px、缩略图 36px、文件名 10.5px
  - 后台保活（见 3.4）：本机转写/模型下载、同行同步/批量同步/翻页、AI 改写、视频生成任务进行中自动开启前台服务
  - 说明：本机转写抽完音频立刻删除视频文件（finally 兜底 + 每次转写开始清理缓存中的 `peer_video_*`），仅保留离线语音包；转写文案目前由用户人工校对（SenseVoice 可能有同音字），后续可加「AI 校对」走中转对话模型

### 同行监控接口缺口（截至 2026-12-20 中转文档 v1.3：批量同步/翻页/实扣/作品总数均已补齐）

| 缺口 | 现状 | 对客户端的影响 |
|---|---|---|
| 主页链接（`sec_uid`）添加账号 | 未开放；`work/detail` 只收作品ID/作品链接，`account/works` 只收 `unique_id/platform_uid/short_id` | 抖音主页分享链接给的是 `sec_uid`，不能直接解析，需用户贴视频链接或手输抖音号 |
| 作品详情覆盖有限 | 上游优质库未收录返回 `404 data_not_found`（不扣费） | 部分视频链接解析会提示「该作品暂未收录」，需改用抖音号添加 |
| 实时搜索覆盖与翻页 | 覆盖不稳定；`has_more/cursor` 仅参考，翻页未开放（一次约 10 条） | 实时搜爆款可能返回空或条数偏少，已提示可切回缓存档 |
| 搜爆款缓存档分页 | 一次通常 ≤50 条，无 `page` | 缓存档结果拿不到更多，需换关键词或改用实时档 |

> 文案提取/语音转写已改由本机离线方案解决（见 2.10），不再依赖上游接口。

### 阶段 3：Android 原生与打包

- [x] 3.1 安装 Android SDK 命令行工具（已装 platforms;android-35、build-tools;35.0.0、platform-tools，路径 `E:\AIDev\android-sdk`）
- [x] 3.2 `cap add android` 生成原生工程（`mobile/android/`，含 filesystem/share 插件）
- [x] 3.3 应用图标、启动图、权限（用龙图标重生成各密度图标/启动图；开启 `usesCleartextTraffic` 支持 http 自定义中转）
- [x] 3.4 后台任务保活（0.1.76 新增原生前台服务 `KeepAliveService` + `KeepAlivePlugin`（`foregroundServiceType="dataSync"`，常驻通知 ID 9527，按 key 管理多个保活原因，全部结束自动停服务）；`LocalTranscribePlugin.runExclusive` 在模型下载/本机转写期间自动保活；`MobileShell` 轮询任务有 queued/running 时保活「视频生成」；同行同步/批量同步/翻页/AI 改写经 `withKeepAlive` 保活；另有 `visibilitychange` 回前台恢复轮询 + 冷启动把中断的 running 任务标记失败）
- [x] 3.5 签名配置与 release APK 构建（本地 debug/release keystore，当前最新产物 `mobile/release/卧龙AI-安卓版-0.1.92.apk`；正式分发前建议更换 release 密钥）
- [x] 3.6 应用内更新（`core/updater.ts` + 原生 `ApkInstallerPlugin`：启动自动探测 `latest-android.yml` → 原生流式下载 APK（0.1.77 起：实时进度回调/下载速度/断点续传/手动跟随重定向，下载期间前台保活）→ 大小与 SHA-512 校验 → 调起系统安装器覆盖安装；未授权时引导开启“安装未知应用”，失败可回退发布页手动下载）
- [x] 3.7 真机全链路验证（华为 ANA-AN00 真机 + adb reverse 本地模拟中转 + WebView CDP：配置供应商 → 拉模型 → 上传 → 提交 → 轮询 → 下载 → 预览 → 任务页 → 分享保存，13 项全过；真实上游生成需填入自己的 API Key 再验证）

### 阶段 4：测试与发布

- [x] 4.1 core 迁移逻辑单测（`mobile/tests/core.test.ts`，`npm run test:core`，77 项全过，含同行监控输入解析/排序筛选/改写解析/对话模型选择/错误码映射/实扣格式化/搜爆款请求组装/每日自动同步判断 37 项、本机离线转写进度/提示/错误文案 12 项、带入作品描述追加/跳过 4 项）
- [x] 4.2 真机回归与问题修复（浏览器 Mock 34 项 + 真机 13 项；修复安卓 arraybuffer base64 解码、分享取消误报、设置页令牌占位、计费浮点误差）
- [ ] 4.3 确定 APK 分发方式并发布（APK 已就绪，分发渠道待定）

## 6. 安卓版自动更新发布流程

1. 升级版本号：`mobile/package.json`、`mobile/src/core/version.ts`、`mobile/android/app/build.gradle`（`versionCode` 每次 +1，`versionName` 同版本号）；
2. 构建正式包：`cd mobile && npm run build && npx cap sync android && cd android && gradlew.bat assembleRelease`，产物 `mobile/android/app/build/outputs/apk/release/app-release.apk`；
3. 上传 APK 作为发行版附件：GitHub Release（标签 `v<版本>`）与 Gitee 发行版（建议标签 `v<版本>-android`，附件名如 `VideoAuto2-Android-<版本>.apk`）；
4. 生成清单 `latest-android.yml`（每侧一份，URL 写各自附件地址）：
   `node mobile/scripts/make-update-manifest.mjs <apk> <版本> <APK完整下载地址> "更新说明" <输出文件>`；
5. 发布清单：GitHub 把 `latest-android.yml` 作为 Release 资产上传（保证 `releases/latest/download/latest-android.yml` 可访问）；Gitee 更新 `.tools/gitee-video2/latest-android.yml` 并提交推送 `master`；
6. 客户端启动自动检查并下载，关于页可手动“检查更新 / 下载更新 / 安装更新”；安装器会覆盖安装，供应商 Key、任务与素材保留。

## 5. 进度记录

- 2026-12-20：新增兑换码充值（0.1.92）：设置页余额旁新增「充值」按钮，弹出兑换码窗口（当前余额、输入/粘贴、立即充值、成功后显示到账金额并刷新余额、失败统一提示、底部「去购买」入口），与电脑版共用 `RelayRechargeDialog`；移动端 `core/balance.ts` 新增 `redeemRelayCode` 直连中转 `POST /v1/redeem`，`bridge/index.ts` 挂 `window.video2Peer.relayRedeem`；仅卧龙AI默认供应商显示入口。验证：`type-check` 0 错误、`test:core` 全部通过、`npm run build` + `cap sync` 通过、release 编译通过（versionCode 23 / versionName 0.1.92），真机安装 0.1.92 启动首页显示 v0.1.92。已双源发布 `0.1.92`（Gitee `v0.1.92-android` + 清单推送 master；GitHub `v0.1.92-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.92、APK 200（43,356,779 字节）。
- 2026-12-20：新增「爆款改写」入口（0.1.90）：首页同行监控版块「搜爆款」下方与「我的」菜单同行监控组新增「爆款改写」卡片；新增 `PeerView` 的 `rewrite` 视图与 `PeerRewritePage` 页面：粘贴抖音视频分享链接/口令（支持一键粘贴）→ `peer.resolve` 解析作品（仅接受视频链接/短链，账号或主页链接提示改贴视频链接）→ `peer.importWork`（新增 `importPeerWork`，把解析作品落库并补全已有作品空字段，不改监控作品数据）→ 复用详情页同套调用：本机离线提取文案（含语音包下载/进度/取消、自动保存）、带入/追加作品描述、AI 校对（预估金额 + 实际 tokens/金额）、AI 改写（1~3 条、预估 + 实际消耗）、复制文案/改写稿、制作视频带入创作页。验证：`type-check` 0 错误、`test:core` 全部通过、`npm run build` + `cap sync` 通过、release 编译通过、真机安装 0.1.90 实测首页「爆款改写」卡片位于「搜爆款」下方，进入页面标题/链接输入/一键粘贴/解析按钮/空状态显示正常。已双源发布 `0.1.90`（Gitee `v0.1.90-android` + 清单推送 master；GitHub `v0.1.90-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.90、APK 200（43,354,514 字节）。
- 2026-12-20：按钮下方动态说明展示本次实际消耗（0.1.89）：按钮保留预估金额（如「AI 校对 · 约¥0.0005」），按钮下方 `.p-cost` 动态说明在完成后改为显示上游返回的真实消耗：新增 `formatChatUsageLine`（「本次实际：389 tokens，约 ¥0.0004，deepseek-v4.1-flash，以供应商账单为准」），`.p-cost.actual` 绿色高亮；`PeerDetail` 记录 `proofreadActual`（绑定校对后文案）与 `rewriteActual`（绑定改写时原文），文案被修改后自动回到预估说明，重新校对/改写后更新为新的实际消耗；完成后 toast 仍提示实际用量。验证：`type-check` 0 错误、`test:core` 全部通过（新增动态说明文案测试 1 项）、release 编译通过、真机已装 0.1.89。已双源发布 `0.1.89`（Gitee `v0.1.89-android` + 清单推送 master；GitHub `v0.1.89-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.89、APK 200（43,352,031 字节）。
- 2026-12-20：费用预估往多估 + 上游真实用量提示 + 文案统一「供应商」（0.1.88）：用真实中转 `deepseek-v4.1-flash`（¥0.0009/1K tokens）实测 201 字口播稿：AI 校对预估 498 tokens ≈ ¥0.0004、上游实际 prompt 266 + completion 123 = 389 tokens ≈ ¥0.00035；AI 改写 3 条预估 964 tokens ≈ ¥0.0009、上游实际 prompt 257 + completion 953（含 604 推理 tokens）= 1210 tokens ≈ ¥0.0011。按要求改为往多估：新增 `estimateChatTokens`（系统提示词/包装按 220 tokens，输出按 1.2 倍并至少 60，改写每条 `ceil(max(160, min(800, tokens+80))*1.2)` 再加 600 推理余量），实测校对 553 tokens、改写 1805 tokens，均高于实际。`proofreadPeerText`/`rewritePeerWork` 解析上游 `usage`（含 `completion_tokens_details.reasoning_tokens`）并按目录单价折算 `cost`，完成后 toast 显示「本次 N tokens，约 ¥x，以供应商账单为准」。界面所有「中转」字样统一替换为「供应商」（mobile/src、client renderer/shared/main），供应商名称新增默认与占位改为「卧龙AI」（`cleanProviderName`、`relay_config.py`、设置页）。验证：移动端 `type-check` 0 错误、`test:core` 全部通过（新增往多估 token、usage 解析 3 项）、服务端 pytest 39 项通过、release 编译通过、真机 0.1.88 首页显示「供应商与模型」正常。已双源发布 `0.1.88`（Gitee `v0.1.88-android` + 清单推送 master；GitHub `v0.1.88-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.88、APK 200（43,351,784 字节）。
- 2026-12-20：修复 AI 费用预估不显示金额并强化展示（0.1.87）：0.1.85/0.1.86 的费用预估只在 `provider.model_ids` 里找对话模型，但设置页模型勾选只保存视频模型（`result.video_models`），导致几乎总是取不到对话模型、只显示「未找到可用对话模型」没有金额；实际校对/改写走的是 `/v1/models` 全量模型。修复：新增 `pickEstimateChatModel`，优先从目录缓存 `modelsForBase(base)` 全量模型里用 `pickChatModel` 挑对话模型（`CatalogModelEntry` 增加 `is_video` 并随 `saveCatalogResult` 落缓存），缓存为空才回退已保存模型；单价支持 `price_1k` 与 token 模式的 `amount`；新增 `formatChatCostAmount`。展示强化：按钮直接带预估金额（「AI 校对 · 约¥0.0004」「AI 改写 · 约¥0.0012」），按钮下方用高亮 `.p-cost` 框显示完整预估（模型、tokens、以账单为准），未提取文案时提示「提取或填写文案后显示费用预估」。验证：`type-check` 0 错误、`test:core` 88 项全过（新增目录挑对话模型/回退/金额短格式 3 项）、release 编译通过；真机 0.1.86 启动实测弹出 0.1.87 更新弹窗（进度 94%→下载完成→安装更新触发权限引导→本次忽略关闭并 toast）；0.1.87 安装后首页正常显示 v0.1.87。已双源发布 `0.1.87`（Gitee `v0.1.87-android` + 清单推送 master；GitHub `v0.1.87-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.87、APK 200（43,351,409 字节）。
- 2026-12-20：新增更新弹窗（0.1.86）：安卓端启动后自动检查并下载更新，但此前只在「关于与更新」页可见，用户无感知。`MobileShell.tsx` 订阅 `window.video2.updater.status()/onStatus`，有新版本时弹出全局更新弹窗：显示新版本号、当前版本、更新说明、下载进度（百分比/已下载/速度），下载中主按钮显示「下载中 xx%」，下载完成后变为「安装更新」（调用 `updater.install()`），失败显示错误并可「重试下载」；副按钮「本次忽略」关闭本次弹窗（按版本记忆，仅本次运行有效），后台下载继续，并提示可在「我的 → 关于与更新」里安装；系统返回键优先关闭弹窗。样式新增 `.m-update-mask/.m-update-dialog/.m-update-progress*` 等（`styles-mobile.css`，z-index 140 高于底栏与预览层）。验证：`type-check` 0 错误、`test:core` 85 项全过；浏览器 390×844 Mock 实测弹窗渲染、42% 进度、本次忽略关闭+toast、下载完成显示安装更新、点击变「正在安装…」；真机 0.1.85 启动实测自动检查并下载 0.1.86 成功，升级 0.1.86 后首页正常显示 v0.1.86。已双源发布 `0.1.86`（Gitee `v0.1.86-android` + 清单推送 master；GitHub `v0.1.86-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.86、APK 200（43,351,147 字节）。
- 2026-12-20：AI 校对/改写费用预估 + 按钮精简（0.1.85）：同行监控作品详情中「AI 校对」「AI 改写」下方新增费用预估：`estimateTokensForText`（中文约 0.75 token/字、其他 0.35）+ `estimatePeerChatCost`（取当前启用供应商的对话模型 `pickChatModel`，`pricingForModel` 读本地目录缓存 `price_1k`，输入含系统提示词约 180 tokens，校对输出约同原文长度、改写输出按 120~600 tokens×份数）+ `formatChatCostEstimate`（有价显示「预计约 ¥0.00xx（模型，约 N tokens，实际以中转账单为准）」，无单价显示「费用按 token 计费，实际以中转账单为准」，无模型提示先配置）；「AI 校对」按钮文案精简为「AI 校对」/「AI 校对中…」，去掉括号里的长说明，提示文案同步精简。验证：`type-check` 0 错误、`test:core` 85 项全过（新增 token 估算、费用预估文案、无价格说明 3 项）、release 编译通过、0.1.85 安装真机启动正常。已双源发布 `0.1.85`（Gitee `v0.1.85-android` + 清单推送 master；GitHub `v0.1.85-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.85、APK 200（43,350,065 字节）。
- 2026-12-20：按钮全局点击反馈 + AI 校对（0.1.84）：移动端全局按钮加 `:active` 缩放 0.96 + 提亮 1.18 + 触控高亮（`styles-mobile.css`），解决「点了不知道有没有点到」；同行监控作品详情新增「AI 校对」按钮：`peer.proofread(text)`（`proofreadPeerText` 走当前启用供应商的中转对话模型，提示词限定只修同音字/错别字/漏字/标点、不改风格不扩写，temperature 0.2），`cleanProofreadContent` 清理代码块/前缀/包裹引号；校对完成后回填输入框并自动保存为 transcript，带 `withKeepAlive('peer-proofread')` 保活。验证：`type-check` 0 错误、`test:core` 82 项全过（新增 2 项校对清理断言）、release 编译通过、0.1.84 安装真机启动正常。已双源发布 `0.1.84`（Gitee `v0.1.84-android` + 清单推送 master；GitHub `v0.1.84-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.84、APK 200（43,349,652 字节）。
- 2026-12-20：下载视频按钮反馈（0.1.83）：任务记录页「下载视频」原无 loading 状态，安卓端写缓存/分享面板前看起来像没反应。新增 `downloading` 状态：点击后立即提示「正在准备视频，请稍候…」，按钮变「下载中…」并禁用 + 呼吸高亮（`.primary.is-busy:disabled`），完成后显示已下载并变为「打开视频」；创作页侧栏下载也补充点击即时提示。验证：`type-check` 0 错误、`test:core` 80 项全过、release 编译通过、0.1.83 安装真机启动正常。已双源发布 `0.1.83`（Gitee `v0.1.83-android` + 清单推送 master；GitHub `v0.1.83-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.83、APK 200（43,348,716 字节）。
- 2026-12-20：修复安卓端导出日志（0.1.82）：「打开日志目录」原为 no-op 点击无反应。新增原生 `LogExportPlugin.kt`（`exportLogs`：执行 `logcat -d -v time -t 3000 --pid=<本进程>` 读取本应用日志，写入 `cacheDir/wolong-log-<时间>.txt`，通过 FileProvider + `ACTION_SEND` 调起系统分享面板，可保存/发送给开发者），`MainActivity` 注册，`bridge/index.ts` 的 `openLogs` 在原生平台调用该插件，`logPath` 改为安卓端说明文案；设置页按钮移动端改为「导出/分享日志」，标题与提示文案同步适配。验证：`type-check` 0 错误、`test:core` 80 项全过、release 编译通过、0.1.82 安装真机启动正常。已双源发布 `0.1.82`（Gitee `v0.1.82-android` + 清单推送 master；GitHub `v0.1.82-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.82、APK 200（43,348,678 字节）。
- 2026-12-20：修复打开视频与任务区精简（0.1.81）：安卓端下载成片保存在应用 cacheDir，`showInFolder` 原为 no-op 导致创作页侧栏与任务记录两处「打开文件夹」点击无反应。新增原生 `FileOpenPlugin.kt`（`openDownloaded`：从路径/提示文案提取 `.mp4` 文件名，用 `FileProvider` 生成 content URI，`ACTION_VIEW` + 系统播放器打开；文件不存在/无播放器时 reject 并由 bridge `window.alert` 提示），`MainActivity` 注册，`bridge/index.ts` 的 `showInFolder` 在原生平台调用该插件；两处按钮在移动端文案改为「打开视频」（桌面端仍为「打开文件夹」）。任务记录页「最近成片 / 加载缩略图」整块在移动端隐藏（`!isMobileClient()`），桌面端保留。验证：`type-check` 0 错误、`test:core` 80 项全过、release 编译通过、0.1.81 安装真机启动正常。已双源发布 `0.1.81`（Gitee `v0.1.81-android` + 清单推送 master；GitHub `v0.1.81-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.81、APK 200（43,348,489 字节）。
- 2026-12-20：修复模型分辨率档位重复（0.1.80）：`m-minimax-h3-high` 客户端显示 5 档而中转实际 4 档（480p/768p/1088p/1440p）。原因：中转 `pricing.by_resolution` 为真实 4 档（含 768p），而 `capabilities.resolutions` 把 768p 归一成 720p 展示，客户端把两者取并集得到 5 档（多出 720p 别名）。新增 `client/src/shared/modelResolution.ts`（`mergeResolutions`/`sortResolutions`/`aliasResolution`/`resolutionTwin`）：pricing 优先、同档别名去重（720p↔768p、1080p↔1088p、1440p↔2k、4k↔2160p）、按清晰度升序；移动端 `core/models.ts`、`core/generator.ts` 与服务端 `newapi_models.py`、`newapi_generator.py` 同步应用，旧草稿/旧缓存的 720p 自动映射到 768p 不再掉到 480p。验证：移动端 `type-check` 0 错误、`test:core` 80 项全过（新增 H3 4 档与 720p→768p 断言）；服务端 `test_lite_api.py` + `test_newapi_contract.py` 47 项全过。已双源发布 `0.1.80`（Gitee `v0.1.80-android` + 清单推送 master；GitHub `v0.1.80-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.80、APK 200（43,348,413 字节），正式包已安装真机。
- 2026-12-20：任务详情与提交反馈优化（0.1.79）：新增 `TaskErrorBlock`（失败原因/错误码在任务详情顶部醒目展示、完整换行不截断、一键复制错误、按 `upstream_rejected`/余额/限流/超时给排查提示）；手机端 `.preview-overlay` 层级从 50 提到 120（高于底部导航 70），`.detail-dialog` 可触摸滚动并留安全区底部内边距，解决弹窗被底栏遮挡看不到错误的问题；任务卡片与创作页侧栏任务整卡可点开详情（操作按钮区阻止冒泡）；提交生成按钮加 `submitLockRef` 防连点 + 成功后 5 秒冷却倒计时（按钮变绿色“已提交 ✓ N 秒后可再次提交”，`disabled` 且 `.is-cooldown` 保持醒目，`.is-busy` 呼吸反馈）；竖屏参考图缩略图改为按原图比例自适应（`width/height:auto; max-width:100%; max-height:76px; object-fit:contain`），@ 引用列表缩略图改 `contain` 不裁切。验证：`type-check` 0 错误、`test:core` 77 项全过；浏览器 390×844 实测提交后按钮文字/禁用/冷却倒计时、连点 3 次只创建 1 次任务；失败任务卡片点击打开详情，overlay z-index 120 > nav 70、弹窗可滚动、错误全文与提示/复制按钮正常。已双源发布 `0.1.79`（Gitee `v0.1.79-android` + 清单推送 master；GitHub `v0.1.79-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.79、APK 200（43,348,176 字节），正式包已安装真机。
- 2026-12-20：修复参考图显示与返回导航（0.1.78）：参考图卡片手机端改三列紧凑网格（统一 68px 缩略图高度、`object-fit: contain` 完整显示不裁切、卡片约 101×116、移除按钮改右上角小胶囊、参考图标题区可换行且上传按钮右对齐）；草稿本地存储超限丢失预览时，启动后通过 `api.referenceMedia` 从本机素材库补回预览，`makePreview` 在 `createImageBitmap` 失败时回退 `<img>` 解码；系统返回键/侧滑返回由 `MainActivity` 的 `OnBackPressedDispatcher` 拦截并调用 `window.__wolongHandleBack`：二级页逐级返回、创作/作品/我的 Tab 回首页、首页才交系统最小化；创作页顶部新增「返回首页」按钮（仅安卓）。验证：`type-check` 0 错误、`test:core` 77 项全过；浏览器 390×844 与真机 CDP 均验证参考图三列 94–101×114–116、缩略图 80–87×68 且 complete/natural 正常、返回按钮可见；真机实测：创作页按返回键回首页且 App 不退出、同行监控二级页返回键回首页、首页再按返回键才最小化；`0.1.78` 已双源发布（Gitee `v0.1.78-android` + 清单推送 master；GitHub `v0.1.78-android` + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底），双源清单 0.1.78、APK 200（43,347,174 字节），正式包已安装真机。
- 2026-12-20：修复更新下载进度条不动（0.1.77）：旧实现用 `CapacitorHttp` 一次性缓冲整包 43MB（base64 过桥）后再写文件，进度只在开头 0% 和结束 100% 跳变，看起来像连不上源；改为 `ApkInstallerPlugin.download` 原生 `HttpURLConnection` 流式下载（手动跟随 301/302/307/308 重定向、`Accept-Encoding: identity`、`Range` 断点续传、每 200ms `notifyListeners('progress')` 回报 received/total/percent、下载完成计算 SHA-512 返回），JS `downloadNative` 实时更新进度与速度、校验大小/SHA-512、失败清理缓存文件，下载期间开启前台保活；浏览器路径保留 `downloadWeb`。真机验证（华为 ANA-AN00）：Gitee 源 43,346,527 字节 APK 约 19 秒下完，收到 95 次进度回调，百分比 0→100 平滑、速度约 2.2MB/s，返回 SHA-512 与清单一致。发布：Gitee `v0.1.77-android`（id 1481657）+ 更新仓库清单推送 master；GitHub `v0.1.77-android`（APK + `latest-android.yml` + 桌面端 `latest.yml` 0.1.69 兜底）；双源清单均返回 0.1.77、APK 链接 200；正式包已安装真机。
- 2026-12-20：安卓版 0.1.76 体验修复与后台保活并发布双源：带入作品描述改追加不覆盖（`appendWorkDesc` + 按钮文案切换）、创作页时长旁建议口播字数（5 秒 37 字 / 15 秒 110 字）、手机端「插入引用」浮层紧凑（200px 限高滚动 / 缩略图 36px）、新增原生前台服务 `KeepAliveService` + `KeepAlivePlugin`（本机转写/模型下载、同行同步、AI 改写、视频生成进行中常驻通知，切后台/锁屏继续，结束自动关闭）。验证：`npm run type-check` 0 错误、`npm run test:core` 77 项全过、浏览器实测（390×844）建议字数 5 秒 37 字 / 15 秒 110 字、引用浮层高度 200px/条目 44px/缩略图 36px/文件名 10.5px；真机（华为 ANA-AN00，Android 12）后台保活实测：214s 测试视频启动本机转写后立即按 HOME，`dumpsys activity services` 显示 `KeepAliveService isForeground=true foregroundId=9527`（通知渠道 `wolong_keepalive`），后台转写完成返回 860 字，结束后保活 key 清空、服务自动释放。发布：Gitee 发行版 `v0.1.76-android`（id 1481639，附件 `VideoAuto2-Android-0.1.76.apk`）+ 更新仓库 `latest-android.yml` 已推送 master；GitHub 发行版 `v0.1.76-android` 上传 APK、`latest-android.yml` 与桌面端 `latest.yml` 兜底（0.1.69）；双源清单均返回 0.1.76、APK 链接 200（43,346,173 字节）；APK 已安装真机（模型保留）。
- 2026-12-20：安卓版 0.1.75 正式发布到双源：Gitee 发行版 `v0.1.75-android`（附件 `VideoAuto2-Android-0.1.75.apk`）+ 更新仓库 `latest-android.yml` 已推送 master；GitHub 发行版 `v0.1.75-android` 上传 APK、`latest-android.yml` 及桌面端 `latest.yml` 兜底（版本保持 0.1.69 绝对地址）；双源清单与 APK 下载均已验证 200。
- 2026-12-20：本机离线语音转写（0.1.75）：新增原生插件 `LocalTranscribePlugin.kt`（抖音分享页解析 → 本机下载视频 → MediaExtractor/MediaCodec 抽音频 → sherpa-onnx 2.0.4 + SenseVoice-Small int8 本机识别，视频用完即删）、`core/localTranscribe.ts` 桥接与进度/错误文案、详情页「本机提取文案（离线，不耗流量）」与离线语音包下载/删除管理（设置页）。验证：`npm run type-check` 0 错误、`npm run test:core` 73 项全过、浏览器 Mock 14 项全过（非安卓提示/未安装引导/下载进度/就绪状态/转写进度/文案填入并自动落库/无音轨引导/设置页删除/无 JS 报错）；真机（华为 ANA-AN00）实测 11.7s 抖音视频 5.5s 完成、149s 长视频 21.5s 完成（6 段）、模型 239MB 下载校验通过、已删除作品提示正确；release APK `mobile/release/卧龙AI-安卓版-0.1.75.apk`（约 42MB，仅 arm64-v8a）已构建并安装真机（模型保留在手机本机）。
- 2026-12-20：阶段 0 完成（mobile 工程骨架 + 桥接层 + 构建与浏览器验证通过）。
- 2026-12-20：阶段 1 的 1.1–1.5 完成（模型表/上游客户端/供应商管理/目录缓存/桥接层接入），`tsc` 0 错误、`vite build` 通过，浏览器实测创建供应商、Key 脱敏、模型下拉（含时长/分辨率/参考图上限）均正常。
- 2026-12-20：阶段 1 的 1.6–1.7 完成（余额查询 + 5 分钟缓存/429 旧缓存/错误映射；素材选择器、虚拟路径、格式与大小校验、20MB 大图自动压缩到 ≤10MB、缩略图预览、音频时长纯解析、内存暂存），`tsc` 0 错误、`vite build` 通过；390×844 浏览器实测 34 项全过（余额未授权/缓存/401/429/500/503/断网，图片与透明图上传、大图压缩提示、空文件与格式报错、视频/音频选择器与大小校验、referenceMedia），wav/mp3 时长解析 4 项全过。
- 2026-12-20：阶段 1 的 1.8–1.12 完成（提示词构造、三种协议与 `-jy` 渠道、upload-url 预签名直传、参考视频/音频校验、任务队列/并发/轮询/捞回/重试/复用、IndexedDB 本地存储、计费估算），`tsc` 0 错误、`vite build` 通过；浏览器 Mock 实测 34 项全过（任务提交载荷、upload-url/PUT 大小、成功/失败/重试/捞回/复用、预览/下载、刷新后任务与素材仍在），提示词规则 11 项全过。
- 2026-12-20：阶段 2 的 2.1 完成（`styles-mobile.css`：底部固定 Tab、单列流式、弹窗/任务卡片/设置页适配、触屏禁用悬浮放大），390×844 实测各页无横向溢出、底部导航贴底、图片上传 UI 正常。
- 2026-12-20：阶段 2（2.2–2.6）与阶段 3 完成（系统选择器、Filesystem+Share 保存、设置/关于页安卓精简版、图标启动图、Android SDK/原生工程、debug/release 签名构建），release APK 输出到 `mobile/release/卧龙AI-安卓版-0.1.69.apk`。
- 2026-12-20：真机（华为 ANA-AN00，Android 12）验证通过：安装 release 包正常启动、底部导航/设置/关于/任务页渲染正常；debug 包用 adb reverse + 本地模拟中转 + WebView CDP 跑通全链路 13 项（CapacitorHttp 拉模型、upload-url 直传、ark_content 提交、轮询、成片下载 base64 解码、预览、任务页显示已完成、分享保存）。
- 2026-12-20：`npm run test:core` 24 项全过；桌面端 `client` 构建回归通过（安卓 UA 判断不影响桌面界面）。
- 2026-12-20：安卓自动更新完成（沿用桌面端仓库清单方式：Gitee `raw/master/latest-android.yml` 国内镜像 + GitHub `releases/latest/download/latest-android.yml` 主源，APK 约 5.9MB 远低于 Gitee 100MB 附件限制）。浏览器 Mock 实测 12 项全过（启动自动检查/自动下载、SHA-512 base64 与 hex 校验、校验失败拒绝、同版本不更新、离线静默/手动报错、关于页进度与按钮）；真机实测自动检查 → 下载 7.2MB 测试包 → SHA-512 校验 → 未授权提示 → 授权后调起华为系统安装器（安装器界面显示“卧龙AI”）。注：手机被占用切到后台时系统会拦截弹窗（Android 后台启动限制），用户在前台点“安装更新”正常。
- 2026-12-20：新增更新清单生成脚本 `mobile/scripts/make-update-manifest.mjs`，并生成 `mobile/release/latest-android.example.yml` 作为发布模板。
- 2026-12-20：适配中转文档 v1.3（0.1.74）：批量同步改走 `POST /v1/data/douyin/accounts/works`（每批 20 个、超时 150s、按成功账号数计费、进度条按 `ok_count/failed_count` 展示、失败账号单独重试不重复扣已成功账号、旧中转无批量接口自动回退逐个）；账号作品支持 `page` 翻页（显示本地/共 N 条、逐页加载按钮 ¥0.10/次）；统一 ¥0.10/次并按 `charged_cents` 展示实扣金额；`author.aweme_count` 与搜爆款 `is_image` 接入。验证：type-check 0 错误、单测 61 项全过、浏览器 Mock 18 项全过（进度条/批量按成功数扣费/失败原因/单独重试不重复请求已成功账号/翻页 page=2/总数更新/搜索实扣/is_image/无 JS 报错）；release APK `mobile/release/卧龙AI-安卓版-0.1.74.apk` 已构建并安装真机。
- 2026-12-20：接入作品详情与实时搜索（0.1.73）：文档 v1.4.284 更新后，`resolvePeerLink` 支持粘贴抖音视频链接/短链 → `POST /v1/data/douyin/work/detail`（`work_id`/`work_url`）反查作者并展示来源作品，未收录 404 提示不扣费；搜爆款新增实时档 `POST /v1/data/douyin/search/realtime`（`sort: like|general`、`days: 0|7|30|90`）、播放量与 `has_more` 提示，筛选条件随会话保留；`httpRequest` 补充 `finalUrl` 支持短链跳转。验证：type-check 0 错误、单测 60 项全过、浏览器 Mock 17 项全过（视频链接/短链/未收录/缓存档/实时档参数/播放量/返回保留/首页统计/无 JS 报错）；release APK `mobile/release/卧龙AI-安卓版-0.1.73.apk` 已构建并安装真机。
- 2026-12-20：同行监控改走中转发数据接口（0.1.72）：移除红狐 Key 设置，改用当前启用中转供应商的 Bearer Key 调 `/v1/data/douyin/account/works` 与 `/v1/data/douyin/search`；新增「搜爆款」页；「红狐数据设置」改为「监控设置」（自动同步开关 + 中转就绪状态 + 计费说明）；错误按文档 `code` 映射中文提示；账号字段 `redfox_uid` 改为白标 `platform_uid`。验证：`npm run type-check` 0 错误、`npm run test:core` 56 项全过、浏览器 Mock 25 项全过（未配置提示/去配置跳转/中转就绪/自动同步费用提示/视频链接明确提示/抖音号解析添加同步/排序筛选/详情改写制作视频/搜爆款及返回保留结果/首页统计/无 JS 报错）；release APK `mobile/release/卧龙AI-安卓版-0.1.72.apk` 已构建并安装真机。
- 2026-12-20：新增每日 08:00 自动同步开关（0.1.71）：红狐设置页默认关闭，开启提示少量费用；`shouldRunDailySync` 7 项单测全过，浏览器验证 8 项全过（默认关闭/费用提示/开关持久化/8 点前不触发）；release APK `mobile/release/卧龙AI-安卓版-0.1.71.apk` 已构建并安装真机。
- 2026-12-20：安卓版改版 + 同行监控（0.1.70）完成：底部 4 Tab、数据驱动版块化首页、我的页菜单、二级页返回隐藏底栏、卧龙蓝青主题；同行监控支持 RedFox 解析链接/抖音号、监控账号、同步作品、排序筛选、文案校对、AI 改写、制作视频带入创作页、红狐 Key 设置。验证：`npm run type-check` 0 错误、`npm run test:core` 43 项全过、`npm run build` 通过；Playwright（390×844 安卓 UA + 网络 Mock）32 项全过（首页版块/导航/返回隐藏底栏/设置安卓分支/红狐 Key/解析添加同步/排序筛选/详情改写制作视频/首页统计/账号同步与删除确认/错误提示/无 JS 报错）；桌面端 `client` 构建回归通过；release APK `mobile/release/卧龙AI-安卓版-0.1.70.apk` 已构建并安装到真机（安装时手机正在使用，未自动启动）。
