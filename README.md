# VideoAuto2 Lite

独立于旧 `video` 工作台的轻量视频产品。项目使用 MIT 许可证。

## 产品形态

- **客户端**：Electron + React，负责参考素材上传、视频生成、任务记录、设置、关于与更新。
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
│  ├─ src/renderer/        # React 界面
│  └─ package.json         # electron-builder / 发布配置
├─ server/
│  ├─ app/
│  │  ├─ api/              # models / uploads / video-tasks
│  │  ├─ services/         # 单 Worker 任务执行
│  │  ├─ storage/          # SQLite 任务与参考图元数据
│  │  ├─ generators/       # 从旧项目迁移的官转生成内核
│  │  ├─ interfaces/       # VideoOutput
│  │  ├─ config.py
│  │  ├─ paths.py
│  │  └─ main.py
│  └─ requirements.txt
└─ .github/workflows/      # Windows Release 自动构建
```

## 已迁移资产

- `generators/fengping_models.py`
- `generators/fengping_generator.py`
- `generators/profiles/{base,registry,seedance2_profile,fengping_profile}.py`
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
- 中转地址、中转 Key：在“设置 → 中转 API”中配置，保存到服务端，不回传明文
- 输出根目录：默认是 `video2` 项目根目录，实际视频保存到 `video2\output\日期\任务ID\任务ID.mp4`，用户可在设置中修改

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

更新检查会并行探测多个静态源，选择可访问且延迟最低的一个。默认源为 GitHub 静态 `latest/download`，可额外配置 R2、自有服务器或镜像。

配置说明：[更新源配置](docs/更新源配置.md)

免费镜像方案：[免费更新镜像方案](docs/免费更新镜像方案.md)

客户端可在“关于与更新 → 更新镜像源”直接填写，无需改代码。

## 更新机制

当前使用 GitHub Releases：

```text
仓库：https://github.com/tykj1234/video-auto2-lite
Release 资源：latest.yml + VideoAuto2-x.y.z-x64-setup.exe
```

客户端策略：

- 启动 6 秒后自动检查，之后每 6 小时检查；
- 手动检查仍然保留；
- 发现更新后自动后台下载；
- 下载完成后由用户点击“安装并重启”；
- 不自动在退出时安装，避免用户无感知中断；
- 测试环境可用 `VIDEO2_UPDATE_AUTO_INSTALL=1` 自动触发安装；
- 强制全量下载，避免首次更新没有旧安装包缓存导致差分失败；
- `electron-updater` 负责 SHA-512 校验和 NSIS 替换；
- 不允许降级；
- 已在 0.1.0 → 0.1.1 本地更新源实测成功；GitHub 源已完成 0.1.6 → 0.1.7 的检查、全量下载和安装器触发验证。
- 0.1.8 起安装包内置 `VideoAuto2Server.exe`，已在 `win-unpacked` 环境验证客户端自动拉起后端。

正式发布流程：

1. 修改版本号：`npm version x.y.z --no-git-tag-version`
2. 提交并推送：`git push origin main`
3. 打标签并推送：`git tag vx.y.z && git push origin vx.y.z`
4. GitHub Actions 自动构建，并直接发布正式 Release（不是 Draft）。
5. 用上一个版本实测一次检查、下载、安装重启。

更新包约 83MB，GitHub Releases 对公开仓库免费；国内下载可能受网络影响。后续可在不改客户端逻辑的情况下切换为自有 HTTPS 更新源或对象存储。

## 代码签名

公开分发前建议补 Windows 代码签名。可选方案：

- OV/EV 代码签名证书：需要企业/个人实名验证，私钥通常在硬件令牌或 HSM 中，约每年数百元。
- Azure Trusted Signing 等云签名服务：按微软要求完成身份验证，适合 CI 自动签名。

自签名证书只能用于内部受控环境，不能消除公网用户的 SmartScreen 警告。

`electron-builder` 支持通过 `CSC_LINK` + `CSC_KEY_PASSWORD` 或自定义签名钩子接入证书。没有证书前不伪造签名。

尚未实现更新后健康检查和自动回滚，正式大范围分发前需要补。

## 明确不做

- 用户注册与登录；
- 开放 API 平台；
- 在线支付；
- 文案生成、账号大脑、商户卡；
- 图片/声音/无限画布；
- 本机素材库、素材池、活体授权；
- 旧 Gradio 工作台；
- 旧授权服务器和机器码体系。

## 日志

- 服务端：`server/data/logs/server.log`，单文件 10MB，保留 5 个历史文件。
- 客户端开发运行：项目根目录 `logs/client.log`，单文件 5MB，保留 1 个历史文件。
- 客户端正式安装版：`%APPDATA%\video-auto2-lite\logs\client.log`（安装目录可能不可写）。
- 客户端“设置 → 运行日志”可以直接打开日志目录。
- 日志包含 API 请求、HTTP 错误、任务 Worker 异常、渲染进程错误和更新器错误；不会记录中转 Key 或访问令牌。

## 测试

后端测试必须从 `server/app` 目录运行，避免 `generators` 等模块导入失败：

```powershell
cd D:\自动化任务\video2\server\app
..\.venv\Scripts\python.exe -m pytest ..\tests -q
```

## 当前验证状态

- 后端 Mock 集成测试：5 项通过，覆盖鉴权、模型、上传、任务、Worker、下载、中转配置脱敏和模型同步。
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
- 中转配置增加供应商名称和供应商类型：风平/NewAPI 全能力或通用兼容基础能力。
- 任务记录供应商名称和 Base URL 快照。
- 关于页提供“历史版本 / 手动回退”入口。
- 更新前会下载当前版本安装包作为回滚备份；新版本启动后若内置后端健康检查失败，会自动静默安装回旧版本。
- 应用自身在窗口创建前崩溃时无法自回滚，仍需手动重装旧版。
- 创作页提交后不再自动跳转任务页，可以直接继续提交下一条任务。
- 参考视频/音频已接入上传、任务和生成请求；音频要求 WAV/MP3、2–15 秒、合计 ≤15 秒且搭配参考图。
- 模型下拉显示 `¥/秒`、`¥/次` 或 Token 估算价格；未知模型不显示价格。
- 真实中转 Key 生成：待完成。
- Windows NSIS 安装包此前构建通过，产物约 83MB，位于 `client/dist/VideoAuto2-0.1.0-x64-setup.exe`。
- 当前本地构建使用 `win.signAndEditExecutable=false`，用于避开无管理员权限环境下的 winCodeSign 符号链接问题；正式发布必须配置代码签名并改回 `true`。

## 下一步

1. 在客户端配置真实中转 Key，完成一次 5 秒真实生成并下载。
2. 根据真实任务日志修复模型/参考图/轮询适配问题。
3. 配置真实 Release 仓库和代码签名。
4. 增加更新失败回滚与客户端版本兼容检查。
5. 余额与价格：API Key 不支持查询，需要确定是引导到租户门户，还是另做门户会话集成。
