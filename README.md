# VideoAuto2 Lite

独立于旧 `video` 工作台的轻量视频产品。项目使用 MIT 许可证。

## 产品形态

- **客户端**：Electron + React，负责参考素材上传、视频生成、任务记录、同行监控（对标账号作品同步、搜爆款、AI 校对/改写）、设置、关于与更新。
- **服务端**：Python + FastAPI，提供私有 Lite API；打包版由 PyInstaller 生成 `VideoAuto2Server.exe` 并随安装包分发。
- **打包版运行方式**：客户端启动时自动拉起内置后端，用户不需要安装 Python，只需在设置中配置自己的中转地址和 API Key。
- **源码运行方式**：开发时仍需单独启动 Python 服务端，便于修改和调试。
- **生成通道**：服务端通过用户配置的中转地址调用视频 API，中转 Key 只保存在服务端用户数据目录。
- **数据目录**：安装版使用 `%APPDATA%\video-auto2-lite\server-data`，升级不会覆盖任务和配置。
- **更新**：使用 `electron-updater + GitHub Releases + latest.yml + NSIS 安装器`。

## 目录

```text
video2/
├─ client/                 # Electron 薄客户端
│  ├─ src/main/            # 设置、API、更新、窗口
│  ├─ src/preload/         # IPC 桥
│  ├─ src/shared/          # 类型和纯逻辑；基础模块两端共用，peer 开头的只属于电脑版
│  ├─ src/renderer/        # React 界面
│  │  ├─ pages/            # 两端共用的 5 个页面及其辅助模块
│  │  ├─ peer/             # 同行监控，只属于电脑版
│  │  └─ App.tsx           # 只做转出，安卓版按原路径引用 pages/ 里的页面
│  └─ package.json         # electron-builder / 发布配置
├─ mobile/                 # 安卓客户端（Capacitor），只属于手机版
├─ server/
│  ├─ app/
│  │  ├─ api/              # models / uploads / video-tasks
│  │  ├─ services/         # 单 Worker 任务执行
│  │  ├─ storage/          # SQLite 任务与参考图元数据
│  │  ├─ generators/       # 从旧项目迁移的中转生成内核
│  │  ├─ interfaces/       # VideoOutput
│  │  ├─ config.py
│  │  ├─ paths.py
│  │  └─ main.py
│  └─ requirements.txt
└─ .github/workflows/      # Windows Release 自动构建
```

## 两端共用的代码

电脑版（`client/`）和安卓版（`mobile/`）是两个独立的 App，各自打包，装到用户设备上以后互不影响。但下面这几份文件安卓版没有自己的一份，是打包时直接从 `client/` 里拿的：

| 文件 | 内容 |
|---|---|
| `client/src/renderer/src/pages/` | 创作、任务记录、设置、作品权属、关于与更新 5 个页面，以及它们的辅助模块 |
| `client/src/renderer/src/App.tsx` | 只做转出：安卓版按原路径从这里引用上面 5 个页面 |
| `client/src/renderer/src/styles.css` | 基础样式 |
| `client/src/shared/` 的基础模块 | 类型（`types`）、草稿（`draft`）、分辨率（`modelResolution`、`modelSearch`、`modelDuration`）、素材拖放（`materialDrop`）、账号状态（`account`）、兑换码（`redeem`）；`peer` 开头的只属于电脑版 |
| `client/src/preload/index.ts` | `Video2Api` 接口定义，安卓版按它做类型检查 |
| `client/src/renderer/src/assets/dragon-icon.png` | 图标 |
| `client/src/renderer/src/assets/qr-desktop.webp`、`qr-android.webp` | 关于与更新页的两张下载二维码 |

影响是单向的：

- 改上面这些共用文件，安卓版下次打包时会跟着变。
- 改 `mobile/` 里的任何文件，电脑版不受影响。
- 改 `client/` 里其它文件（`DesktopShell.tsx`、`UpdateDialog.tsx`、`renderer/src/peer/`、`styles-peer.css`、`styles-desktop.css` 等），安卓版不受影响。

改共用文件时遵守三条：

1. 只有一端才有的功能不要写进共用文件；页面里需要区分平台时，沿用文件里现有的平台判断分支。
2. 共用页面新增的样式写进共用的 `styles.css`；只针对手机版的调整写在 `mobile/src/styles-mobile.css`。
3. 改完在 `client/` 下执行 `npm run check:mobile`，安卓版的类型检查、单测、构建都通过才算完成。

## 已迁移资产

- `generators/newapi_models.py`
- `generators/newapi_generator.py`
- `generators/profiles/{base,registry,seedance2_profile,newapi_profile}.py`
- `generators/{seedance_prompt,ref_video,image_orientation}.py`
- `ref_meta.py`

迁移时已去掉 `seedance_prompt.py` 对旧 `wb_paths` 的注入，`image_orientation.py` 改为读取 video2 数据目录。

## 首版 API

- `GET /api/health`
- `GET /api/v1/models`
- `GET /api/v1/settings/relay`
- `PUT /api/v1/settings/relay`
- `POST /api/v1/settings/relay/test`
- `POST /api/v1/settings/relay/models`
- `POST /api/v1/reference-images`
- `POST /api/v1/reference-videos`
- `POST /api/v1/reference-audios`
- `POST /api/v1/video-tasks`
- `GET /api/v1/video-tasks`
- `GET /api/v1/video-tasks/{id}`
- `POST /api/v1/video-tasks/{id}/retry`
- `GET /api/v1/video-tasks/{id}/download`
- `POST /api/v1/relay/data`（同行监控：只放行抖音数据接口白名单，供应商 Key 不出后端）
- `POST /api/v1/relay/chat`（AI 校对/改写：转发到对话接口，不支持流式）
- `GET /api/v1/relay/catalog`（当前供应商的模型目录缓存，含对话模型价格）

所有业务接口使用 `Authorization: Bearer <VIDEO2_ACCESS_TOKEN>`。

## 本地启动服务端

日常使用直接双击仓库根目录的 `一键启动.bat`：它会先启动服务端，等待健康检查通过后再启动客户端。

需要单独排查时，再分别使用 `启动服务端.bat` 和 `启动客户端.bat`。服务端首次运行会自动创建 `.venv`、安装依赖，并在缺少 `.env` 时生成随机访问令牌。

等价命令：

```powershell
cd D:\自动化任务\video2\server
Copy-Item .env.example .env
# 编辑 .env，填写 VIDEO2_ACCESS_TOKEN
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
cd app
uvicorn main:app --host 127.0.0.1 --port 8765
```

## 本地启动客户端

推荐直接双击仓库根目录的 `启动客户端.bat`。脚本会从 `server/.env` 读取访问令牌并注入客户端，使用方不需要手填。等价命令：

```powershell
cd D:\自动化任务\video2\client
npm install
npm run dev
```

客户端设置中填写：

- 服务地址：`http://127.0.0.1:8765`
- 访问令牌：服务端 `.env` 中的 `VIDEO2_ACCESS_TOKEN`
- 中转地址、中转 Key：在“设置 → 供应商”中配置，保存到服务端，不回传明文
- 输出目录：开发运行默认是 `video2\output`；安装版默认是 `<安装目录>\output`。实际视频保存到 `<输出目录>\日期\任务ID\任务ID.mp4`，用户可在设置中修改

中转 Key 配置后先点“测试中转”，再点“拉取模型列表”。拉取结果会在配置页中显示为可勾选列表，只保存勾选的模型；生成页下拉随后只显示这些模型。Key 为空时保留已保存的 Key。

> 当前中转的 API Key 只能验证 Key、读取模型、提交/查询任务。余额、价格、用量账单只在租户门户的 Cookie 会话中展示，不能通过 API Key 读取。

## 打包 Windows 客户端

先构建内置后端，再构建客户端安装包：

```powershell
cd D:\自动化任务\video2\server
.\.venv-build\Scripts\python.exe -m PyInstaller `
  --noconfirm --clean --onedir --name VideoAuto2Server `
  --distpath dist --workpath build/pyinstaller --specpath build `
  --paths app --collect-submodules uvicorn `
  --hidden-import uvicorn.logging --hidden-import uvicorn.loops.auto `
  --hidden-import uvicorn.protocols.http.auto --hidden-import uvicorn.lifespan.on `
  app/desktop_entry.py

cd D:\自动化任务\video2\client
npm install
npm run build:win
```

`electron-builder` 会把 `server/dist/VideoAuto2Server` 放进安装包的 `resources/server`，客户端启动时自动拉起。

产物在 `client/dist/`。正式发布前需要：

1. 配置代码签名证书。
2. 在 Defender、360、火绒、腾讯管家实测。
3. 确认安装包内 `resources/server/VideoAuto2Server.exe` 存在。

供应商协议差异和新增供应商的修改入口见：

[供应商适配说明](docs/供应商适配说明.md)

## Code signing / 代码签名

Windows code signing is being applied for through the **SignPath Foundation** open-source program. Until approval, releases are unsigned and include `SHA256SUMS.txt`.

Windows 安装包的代码签名正在申请 **SignPath Foundation** 开源免费签名；审核通过前，Release 为未签名版本，并提供 `SHA256SUMS.txt` 校验文件。

SmartScreen 处理方式、SHA-256 校验和用户配置步骤见：

[未签名安装说明](docs/未签名安装说明.md)

Privacy policy / 隐私说明：

[PRIVACY.md](PRIVACY.md)

## 多更新源

更新检查会并行探测多个静态源，先比较各源 `latest.yml` 的版本，选取版本最高的源；同一版本内再选延迟最低的。默认源为 GitHub 静态 `latest/download`，并已内置 Gitee 国内免费镜像。

普通用户无需配置，也不能在界面里填写更新地址。镜像和网盘地址由发布者维护在代码中，用户只看到源名称、版本状态和下载按钮；只有网盘地址会完整显示，用于手动下载。

“关于与更新”页会把每个源单独列出来，某个源打不开或太慢时直接点下一个。GitHub 连接失败时按钮会变成“打开”，进入 Releases 页面。

配置说明：[更新源配置](docs/更新源配置.md)

免费镜像方案：[免费更新镜像方案](docs/免费更新镜像方案.md)

Gitee 国内免费方案：[Gitee 更新源方案](docs/Gitee更新源方案.md)

## 更新机制

当前使用 GitHub Releases + Gitee 国内镜像：

```text
GitHub：https://github.com/tykj1234/video-auto2-lite
Gitee：https://gitee.com/xuanju-residence/video2
Release 资源：latest.yml + VideoAuto2-x.y.z-x64-setup.exe
```

客户端策略：

- 启动 6 秒后自动检查，之后每 6 小时检查；
- 手动检查仍然保留；
- 发现更新后自动后台下载；
- Gitee 镜像优先，GitHub 作为备用；主源下载失败会自动切换下一个同版本源；
- 下载完成后由用户点击“安装并重启”；
- 不自动在退出时安装，避免用户无感知中断；
- 测试环境可用 `VIDEO2_UPDATE_AUTO_INSTALL=1` 自动触发安装；
- 强制全量下载，避免首次更新没有旧安装包缓存导致差分失败；
- `electron-updater` 负责 SHA-512 校验和 NSIS 替换；
- 不允许降级；
- 已在 0.1.0 → 0.1.1 本地更新源实测成功；GitHub 源已完成 0.1.6 → 0.1.7 的检查、全量下载和安装器触发验证。
- 0.1.8 起安装包内置 `VideoAuto2Server.exe`，已在 `win-unpacked` 环境验证客户端自动拉起后端。
- 0.1.20 → 0.1.21 本机多源实测：客户端探测到 2 个可用源，选中 `127.0.0.1` 镜像（25ms），识别 0.1.21，104.7MB 安装包约 0.3 秒下载完并通过 SHA-512 校验；0.1.21 静默安装到临时目录后，内置后端健康检查通过。
- GitHub 主站同网络实测：`latest.yml` 约 6.6 秒；安装包约 0.42MB/s，且曾出现 `ERR_HTTP2_PROTOCOL_ERROR` 中断。GitHub 可作兜底，但国内正式分发应配置镜像。
- Gitee 免费镜像实测：0.1.20 → 0.1.21 自动选中 Gitee（699ms），98MB 安装包约 47 秒下载完成并通过 SHA-512 校验。
- 主源失败切换实测：模拟主源安装包 404 后，客户端自动切换备用源并下载成功。

正式发布流程：

1. 修改版本号：`npm version x.y.z --no-git-tag-version`
2. 提交并推送：`git push origin main`
3. 打标签并推送：`git tag vx.y.z && git push origin vx.y.z`
4. GitHub Actions 自动构建，并直接发布正式 Release（不是 Draft）。
5. 用上一个版本实测一次检查、下载、安装重启。

更新包约 101MB，GitHub Releases 对公开仓库免费；国内下载可能受网络影响。优先配置自有 HTTPS 更新源或镜像，GitHub 作为兜底。

## 代码签名

公开分发前建议补 Windows 代码签名。可选方案：

- OV/EV 代码签名证书：需要企业/个人实名验证，私钥通常在硬件令牌或 HSM 中，约每年数百元。
- Azure Trusted Signing 等云签名服务：按微软要求完成身份验证，适合 CI 自动签名。

自签名证书只能用于内部受控环境，不能消除公网用户的 SmartScreen 警告。

`electron-builder` 支持通过 `CSC_LINK` + `CSC_KEY_PASSWORD` 或自定义签名钩子接入证书。没有证书前不伪造签名。

更新后健康检查与自动回滚已实现：更新前下载当前版本安装包作为备份；新版本启动时若内置后端健康检查失败，会静默回装旧版本。应用在窗口创建前进程崩溃时仍无法自回滚，需要独立 launcher/watchdog。

## 明确不做

- 用户注册与登录；
- 开放 API 平台；
- 在线支付；
- 账号大脑、商户卡（同行监控与文案 AI 校对/改写已在 0.1.91 提供）；
- 图片/声音/无限画布；
- 本机素材库、素材池、活体授权；
- 旧 Gradio 工作台；
- 旧授权服务器和机器码体系。

## 日志

- 开发运行：服务端 `server/data/logs/server.log`，客户端项目根目录 `logs/client.log`。
- 安装版：客户端和服务端日志默认写入 `<安装目录>\logs`（`client.log`、`server.log`）；安装目录不可写时回退到 `%APPDATA%\video-auto2-lite` 下的日志目录。
- 服务端日志单文件 10MB 保留 5 个历史文件；客户端日志单文件 5MB 保留 1 个历史文件。
- 客户端“设置 → 运行日志”可以直接打开日志目录。
- 日志包含 API 请求、HTTP 错误、任务 Worker 异常、渲染进程错误和更新器错误；不会记录中转 Key 或访问令牌。

## 测试

后端测试必须从 `server/app` 目录运行，避免 `generators` 等模块导入失败：

```powershell
cd D:\自动化任务\video2\server\app
..\.venv\Scripts\python.exe -m pytest ..\tests -q
```

后端测试由 `server/tests/conftest.py` 统一拦住真实网络：测试里没装模拟的 httpx 请求会在本地直接报连接错误，不会发到供应商。

一条命令跑完全部自动检查（电脑版类型检查、单测、构建，安卓版回归，后端 pytest），全部用模拟请求，不产生供应商费用：

```powershell
cd D:\自动化任务\video2\client
npm run check:all
```

## 当前验证状态

- 后端 Mock 集成测试：72 项通过，覆盖鉴权、上传、任务、Worker、下载、时长校验、重试/恢复保护、计价、中转配置脱敏与 API Key 校验打码、供应商余额与同行监控代理（白名单、字段与转发上限、状态码透传、错误不外泄 Key）。
- 客户端单测：`cd client && npm test`（共用模块与同行监控纯函数，78 项）；类型检查：`npm run type-check`。
- 客户端 `tsc --noEmit` 通过。
- 客户端 `npm run build` 通过。
- 客户端 Electron 已能启动；`electron-store` 固定为兼容 CommonJS 的 8.2.0。
- 任务页支持 5 秒自动刷新、预览弹窗、下载和下载后打开文件夹。
- 上游 task_id 提交后立即落库；服务重启会把遗留 running 任务标记失败。
- 已提交上游的任务禁止直接重试，避免重复扣费；实际 usage、计费秒数和估算费用会保存并展示。
- 任务创建时保存供应商 Base URL 快照；切换供应商后旧任务不会被发送到新供应商。
- 任务详情弹窗展示时间、上游 ID、服务端路径、usage 和错误，可复制 ID/路径。
- 失败任务可点“核对上游”；上游已完成时会自动下载并恢复成片。
- 客户端与服务端连接时做主次版本兼容检查。
- 任务页支持加载最近 6 条成片的缩略图墙；缩略图在客户端从视频首帧生成。
- 中转配置支持保存多个供应商（名称、类型、地址、Key、模型列表），同一时间启用一个。
- 供应商列表支持添加、编辑、启用、删除，Key 仍只保存在服务端并脱敏显示。
- 任务记录供应商名称和 Base URL 快照。
- 关于页提供“历史版本 / 手动回退”入口。
- 更新前会下载当前版本安装包作为回滚备份；新版本启动后若内置后端健康检查失败，会自动静默安装回旧版本。
- 应用自身在窗口创建前崩溃时无法自回滚，仍需手动重装旧版。
- 创作页提交后不再自动跳转任务页，可以直接继续提交下一条任务。
- 服务端多 worker 并发执行任务（SQLite 原子认领），提交后由空闲并发位立即发送上游，不再串行排队；设置页「并发任务数」可在 1–10 之间调整，立即生效并持久化。
- 参考音频能力按 `audio == true || ref_audio_cap > 0` 判定：上游只给布尔时按 1 段放行，界面显示「支持参考音频（数量未标注）」。
- 参考视频/音频已接入上传、任务和生成请求；Seedance 2.0/2.5 与 MiniMax H3 支持参考音频，音频要求 WAV/MP3、2–15 秒、合计 ≤15 秒且搭配参考图。
- 创作页支持将图片、视频、音频直接拖入页面自动分类上传；混合文件逐个处理，并提示不支持、超数量或上传失败的文件。
- 上传前按中转标准校验：图片原图最大 100MB，超过 10MB 会在本地自动压缩为 JPEG/WebP（压缩后 ≤10MB）；音频 ≤15MB、视频 ≤50MB，超限直接提示；素材统一走 upload-url + file_url，不把大文件 Base64 塞进生成请求。
- 模型下拉显示 `¥/秒`、`¥/次` 或 Token 估算价格；上游 /v1/models 提供动态价格时优先使用，30 分钟缓存，未知模型显示“价格未收录”。
- 真实中转 Key 已用于 5 秒生成：`doubao-seedance-2-0-mini-jy`，任务 `vt_e11d06921ed94faa90525acfebc87e4e`，输出约 4.8MB。
- 多源更新已本机实测：镜像选择、更新发现、全量下载、SHA-512 校验、静默安装、内置后端启动均通过。
- Windows NSIS 安装包构建通过：0.1.70 产物约 99MB，位于 `client/dist/VideoAuto2-0.1.70-x64-setup.exe`；0.1.91–0.1.101 已发布（GitHub/Gitee 双源），产物约 94.2MiB（GitHub 发行版 `VideoAuto2-0.1.101-x64-setup.exe`，98,774,322 字节）。
- 0.1.91 新增同行监控、搜爆款、爆款改写、AI 校对/改写、每日自动同步和启动更新弹窗；0.1.92 新增兑换码充值（创作页/设置页余额旁入口、兑换码弹窗、去购买入口），电脑版与安卓版同步支持；后端测试 77 项、客户端单测 81 项与类型检查已通过，已完成本地安装验证并发布到 GitHub 与 Gitee 双源；真实供应商联调留待验收。
- 0.1.93 设置页新增默认中转网站登录获取 Key 入口，关于与更新页显示并支持复制下载地址；安卓/电脑发行版分别保留各自下载入口，安卓发行版标为预发行以确保电脑版为 latest；安卓 0.1.93 APK 已装真机验证（versionCode 24，43,357,437 字节）。
- 0.1.94 作品详情和爆款改写的「文案提取与校对」去掉重复标题行；电脑版和安卓版已发布，安卓 0.1.94 APK 43,357,361 字节、versionCode 25。
- 0.1.95 电脑版新增本机离线语音转写（`local-asr/` 目录管理、断点续传、缓存自动清理），设置页新增中转注册入口；电脑版安装包 98,612,916 字节，安卓版 APK 43,357,608 字节、versionCode 26，已发布到 GitHub 与 Gitee 双源，已装本机与真机验证。
- 0.1.96 新增账号卡片（安卓首页与「我的」、电脑侧边栏底部：未登录引导登录/注册，登录后显示余额、充值、刷新）；设置页第一块改为账号与 API Key，保存后自动拉取并启用视频模型，其余收进高级设置；余额状态各处共用；电脑版安装包 98,619,836 字节，安卓版 APK 43,360,992 字节、versionCode 27，已发布到 GitHub 与 Gitee 双源并已装本机与真机验证。
- 0.1.97 修复手机版充值弹窗被遮挡（弹窗改为全屏 Portal 覆盖）；设置页已登录保留注册/获取 Key 入口并新增退出登录（清 Key 保留地址和模型）；创作页未登录顶部提示并可去登录；关于与更新页底部新增电脑版、手机版下载二维码（WebP）；电脑版安装包 98,762,088 字节，安卓版 APK 43,501,870 字节、versionCode 28，已发布到 GitHub 与 Gitee 双源并已装本机与真机验证。
- 0.1.98 更新页下载二维码支持点击放大弹窗；安卓弹窗新增「保存图片到相册」（原生 SaveImage 插件写入系统图库 `Pictures/卧龙AI`）；手机版创作页模型选择改为底部弹层（搜索、计费筛选、快捷标签、完整价格与成功率），电脑版保持原下拉；电脑版安装包 98,761,773 字节，安卓版 APK 43,503,909 字节、versionCode 29，已发布到 GitHub 与 Gitee 双源，已装本机与真机并实测保存两张二维码到相册。
- 0.1.99 手机版其余下拉统一为底部弹层；模型选择新增「支持参考视频」筛选，草稿含参考视频时自动切换支持模型；作品详情/爆款改写新增「同时带入原视频作参考视频」，复用本机转写保留的原视频（≤50MB、≥480P、≤15/30 秒，超长裁剪二期），进入创作页自动选支持参考视频的模型并上传；电脑版补充纯 Python MP4 元数据探测；电脑版安装包 98,768,787 字节，安卓版 APK 43,507,189 字节、versionCode 30，已发布到 GitHub 与 Gitee 双源并已装本机与真机。
- 0.1.100 爆款改写和添加对标解析抖音链接时，供应商接口未收录或解析失败会自动改用本机解析分享页（不扣接口费），返回作品、作者、文案、封面和时长；电脑版新增本机解析接口，安卓插件补充链接解析；电脑版安装包 98,773,484 字节，安卓版 APK 43,507,677 字节、versionCode 31，已发布到 GitHub 与 Gitee 双源并已装本机与真机。
- 0.1.101 解析链接改为本机解析优先（失败再用供应商接口兜底）；修复 `www.douyin.com/video/<id>` 无数据导致本机提取失败，自动改用 iesdouyin 分享页；爆款改写点一次「解析文案」自动解析并本机提取口播文案直接填入文案区；优化本机提取文案提示（主按钮常显，自动下载语音包并继续识别）；电脑版安装包 98,774,322 字节，安卓版 APK 43,507,769 字节、versionCode 32，已发布到 GitHub 与 Gitee 双源；真机实测解析后直接出本机口播文案。
- 当前本地构建使用 `win.signAndEditExecutable=false`，用于避开无管理员权限环境下的 winCodeSign 符号链接问题；正式发布必须配置代码签名并改回 `true`。

## 客户端下载入口（API 中转门户）

API 中转 v1.4.197 起在用户前端提供卧龙AI客户端下载入口，全部指向 Release/latest 稳定地址，不写死版本号：

- 固定跳转（公开）：`https://122.51.215.66/download/wolong` → 302 到 Gitee releases/latest
- 控制台首页（登录后）：`https://122.51.215.66/portal/`，新增「卧龙AI 客户端」卡片
- 接入文档下载卡（登录后）：`https://122.51.215.66/portal/docs#download`
- Gitee 最新版：`https://gitee.com/xuanju-residence/video2/releases/latest`
- GitHub 最新版（备用）：`https://github.com/tykj1234/video-auto2-lite/releases/latest`

Gitee 只保留最近 2 个版本，用户不要收藏具体版本直链；中转不托管安装包，不承担下载带宽。版本升级时只需发布新 Release，所有入口自动跟随，前端零维护。

## 下一步

1. 在无 Python 的干净 Windows 机器安装当前安装包，验证内置后端和首次配置流程。
2. 跟进 SignPath 审核；通过后配置 CI 自动签名。
3. 实际费用对账：API Key 不支持余额查询，需确定租户门户引导或另行集成。
4. 如需覆盖客户端启动前崩溃，增加独立 launcher/watchdog；当前只覆盖后端启动失败回滚。
