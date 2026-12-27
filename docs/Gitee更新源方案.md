# Gitee 免费更新源方案

结论：Gitee 公开仓库和发行版附件可以免费用于更新分发，但有体积和配额限制。适合作为国内镜像。

## 免费额度

社区版公开仓库：

- 仓库数量：1000 个；
- 单仓库容量：500M；
- 用户总仓库容量：5G；
- 发行版单个附件：不超过 100M（GVP 项目 200M）；
- 单仓库附件总量：1G（推荐项目 5G，GVP 项目 20G）。

安装包 98,774,322 字节（约 94.20MiB），低于 100M 单附件限制。

注意：1G 附件配额按安装包大小大约只能放 10 个版本。当前策略是**只保留最近 2 个桌面版发行版**（当前为 0.1.100、0.1.101；安卓版保留最近 2 个（0.1.100-android、0.1.101-android）），发布新版本后删除更旧的桌面版发行版。

## 当前配置

- 公开仓库：`https://gitee.com/xuanju-residence/video2`
- 更新源：`https://gitee.com/xuanju-residence/video2/raw/master/`
- 发行版：`v0.1.101`
- 安装包：`VideoAuto2-0.1.101-x64-setup.exe`
- 安装包 SHA-512：`oOCqHCy1iDcN++yof6exGultxo2VGYz9/0EacPR0GBVksoDwDsLfsKgA1a5a/eNRsGEEOjwItxjgZREAqISoMQ==`
- 本地维护副本：`D:\自动化任务\video2\.tools\gitee-video2`
- 访问令牌：`D:\自动化任务\video2\.tools\gitee-token.txt`（已被 `.tools/` 忽略，禁止提交）

## 实测

- 公开仓库发行版附件可直接下载，无需登录；
- 下载会跳转到 Gitee CDN，带临时 token；
- 本机实测约 2.0 MB/s，98MB 安装包约 47 秒；
- Gitee 没有 GitHub 的 `releases/latest/download/` 路由，不能直接把发行版目录当静态源；
- 0.1.20 客户端实测：探测到 Gitee 源（699ms），识别 0.1.21，下载完成并通过 SHA-512 校验；0.1.22–0.1.101 已按同一流程发布（0.1.71–0.1.90 是安卓版）。Gitee 桌面版只保留最近 2 个发行版。

## 发布结构

由于没有 `latest/download`，采用“稳定 `latest.yml` + 版本化安装包”：

1. 安装包上传到 Gitee 发行版附件，标签使用版本号，例如 `v0.1.60`；
2. 仓库根目录维护 `latest.yml`，安装包地址写 Gitee 发行版的完整 URL；
3. 客户端更新源使用仓库 raw 目录：

```text
https://gitee.com/xuanju-residence/video2/raw/master/
```

这样 `${source}latest.yml` 始终可访问，安装包地址由 `latest.yml` 指向对应版本。

当前 `latest.yml`：

```yaml
version: 0.1.101
files:
  - url: https://gitee.com/xuanju-residence/video2/releases/download/v0.1.101/VideoAuto2-0.1.101-x64-setup.exe
    sha512: oOCqHCy1iDcN++yof6exGultxo2VGYz9/0EacPR0GBVksoDwDsLfsKgA1a5a/eNRsGEEOjwItxjgZREAqISoMQ==
    size: 98774322
path: https://gitee.com/xuanju-residence/video2/releases/download/v0.1.101/VideoAuto2-0.1.101-x64-setup.exe
sha512: oOCqHCy1iDcN++yof6exGultxo2VGYz9/0EacPR0GBVksoDwDsLfsKgA1a5a/eNRsGEEOjwItxjgZREAqISoMQ==
releaseDate: '2026-12-27T08:56:14.188Z'
```

客户端内置源：

```ts
const BUILT_IN_MIRRORS: string[] = [
  'https://gitee.com/xuanju-residence/video2/raw/master/'
]
```

## 发布下一版

两个更新源要一起发：**GitHub 是主源，Gitee 是国内镜像**。任一侧探测到新版本都能提示更新，但缺了 `latest.yml` 的那一侧会静默失效。

1. 改 `client/package.json` 版本号，并在 `CHANGELOG.md` 顶部补对应条目；
2. 重新打包服务端（`server` 目录 PyInstaller），再 `npm run build:win`，产物自动归档到 `release/<version>/`；
3. 确认安装包低于 100M（Gitee 单附件限制）；
4. 发 GitHub Release（主源）；
5. 发 Gitee 发行版（镜像）；
6. 提交并推送代码、两个 `latest.yml`。

### GitHub Release（主源）

GitHub 凭据存在 Windows 凭据管理器（账号 `tykj1234`，自带 `repo` 权限），不需要 `gh`，直接用 API 发布：

```powershell
$out = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
$token = (($out -split "`n" | Where-Object { $_ -like 'password=*' }) -replace '^password=', '').Trim()
$headers = @{ Authorization = "token $token"; "User-Agent" = "video2-release"; Accept = "application/vnd.github+json" }
$ver = '0.1.54'

$rel = Invoke-RestMethod -Uri "https://api.github.com/repos/tykj1234/video-auto2-lite/releases" `
  -Headers $headers -Method Post -ContentType 'application/json; charset=utf-8' `
  -Body (@{ tag_name = "v$ver"; target_commitish = 'main'; name = "v$ver"; body = "见 CHANGELOG $ver" } | ConvertTo-Json)

$upload = $rel.upload_url -replace '\{.*\}$', ''
$dir = "release\$ver"
foreach ($name in @("latest.yml", "VideoAuto2-$ver-x64-setup.exe", "VideoAuto2-$ver-x64-setup.exe.blockmap")) {
  $file = (Resolve-Path (Join-Path $dir $name)).Path
  curl.exe -sS -X POST -H "Authorization: token $token" -H "User-Agent: video2-release" `
    -H "Content-Type: application/octet-stream" --data-binary "@$file" "${upload}?name=$name" |
    ConvertFrom-Json | Select-Object name, state, size
}
```

几个必须注意的点：

- `latest.yml` 也要作为资产上传，否则 `releases/latest/download/latest.yml` 会 404，GitHub 源失效；
- 拼接 URL 必须写成 `"${upload}?name=..."`，写成 `$upload?name=` 会被 PowerShell 解析坏（curl 直接 exit 3）；
- 100M 左右的安装包用 `curl.exe --data-binary @文件` 流式上传，不要用 `Invoke-RestMethod -InFile`（会整体读内存，可能 OOM）；
- 传完验证 `https://github.com/tykj1234/video-auto2-lite/releases/latest/download/latest.yml` 返回 200 且版本正确。

### Gitee 发行版（国内镜像）

1. 用 API 创建发行版（`POST /repos/xuanju-residence/video2/releases`，`tag_name=v<版本>`、`target_commitish=master`）；创建时 `access_token` 可以放 form body；
2. 上传安装包附件（`POST /releases/{id}/attach_files`）——**`access_token` 必须放 URL query**，放在 multipart form 里会返回 401；
3. 附件大于几十兆时用 `HttpClient + StreamContent` 流式上传，`File.ReadAllBytes` 后包成 PowerShell 数组会 OOM；
4. 用新安装包的 `sha512`、`size`、完整下载 URL 更新 `.tools/gitee-video2/latest.yml`；
5. 提交并推送该仓库的 `latest.yml`；
6. Gitee 附件总量 1G；桌面版和安卓版各保留最近 2 个发行版，发布后删除更旧版本，否则新安装包会因配额已满上传失败。

## 注意事项

- 仓库必须公开；
- `latest.yml` 和安装包的 SHA-512、大小必须一致；
- 每次发布更新 `latest.yml` 并提交，客户端才能发现新版本；
- 安装包放发行版附件，不放 Git 仓库，避免超过单文件 50M 限制；
- 发行版附件 1G 是仓库级配额，旧版本要清理；
- 未签名安装包仍可能触发 SmartScreen；
- 代码签名完成后，Gitee 上的安装包必须是同一份已签名文件；
- Gitee 附件要用 GitHub Release 里的同一份安装包（CI 构建产物），不要用本地 `release/` 的另一次构建，否则两源文件哈希不一致；
- Windows 版成为 GitHub 最新发行版后，须给该 Release 补传当前的 `latest-android.yml`（取上一个最新发行版的安卓清单），否则 `releases/latest/download/latest-android.yml` 会 404，安卓端自动更新失效。
- 发布工作流只匹配桌面版标签 `v*.*.*` 并跳过 `-android` 标签；创建安卓发行版不会再触发 Windows 构建，也不会覆盖桌面发行版的安装包与清单。
