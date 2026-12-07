# Gitee 免费更新源方案

结论：Gitee 公开仓库和发行版附件可以免费用于更新分发，但有体积和配额限制。适合作为国内镜像。

## 免费额度

社区版公开仓库：

- 仓库数量：1000 个；
- 单仓库容量：500M；
- 用户总仓库容量：5G；
- 发行版单个附件：不超过 100M（GVP 项目 200M）；
- 单仓库附件总量：1G（推荐项目 5G，GVP 项目 20G）。

安装包缩小后为 93.63MiB（98,181,401 字节），低于 100M 单附件限制。

注意：1G 附件配额按安装包大小大约只能放 10 个版本。当前策略是**只保留最近 2 个版本**（当前为 0.1.29、0.1.30），发布新版本后删除更旧的发行版。

## 当前配置

- 公开仓库：`https://gitee.com/xuanju-residence/video2`
- 更新源：`https://gitee.com/xuanju-residence/video2/raw/master/`
- 发行版：`v0.1.30`
- 安装包：`VideoAuto2-0.1.30-x64-setup.exe`
- 安装包 SHA-512：`HZZQz8GOiKn/uc5Axi4sXcNmTpItH0lqpmWPMKnRsvyWQ/1xJU0TuoorNJ6nVThQg04dUBcq4xZIVBGPK3jYKQ==`
- 本地维护副本：`D:\自动化任务\video2\.tools\gitee-video2`
- 访问令牌：`D:\自动化任务\video2\.tools\gitee-token.txt`（已被 `.tools/` 忽略，禁止提交）

## 实测

- 公开仓库发行版附件可直接下载，无需登录；
- 下载会跳转到 Gitee CDN，带临时 token；
- 本机实测约 2.0 MB/s，98MB 安装包约 47 秒；
- Gitee 没有 GitHub 的 `releases/latest/download/` 路由，不能直接把发行版目录当静态源；
- 0.1.20 客户端实测：探测到 Gitee 源（699ms），识别 0.1.21，下载完成并通过 SHA-512 校验；0.1.22–0.1.30 已按同一流程发布。已清理 0.1.21–0.1.26 的 Gitee 附件以释放配额。

## 发布结构

由于没有 `latest/download`，采用“稳定 `latest.yml` + 版本化安装包”：

1. 安装包上传到 Gitee 发行版附件，标签使用版本号，例如 `v0.1.30`；
2. 仓库根目录维护 `latest.yml`，安装包地址写 Gitee 发行版的完整 URL；
3. 客户端更新源使用仓库 raw 目录：

```text
https://gitee.com/xuanju-residence/video2/raw/master/
```

这样 `${source}latest.yml` 始终可访问，安装包地址由 `latest.yml` 指向对应版本。

当前 `latest.yml`：

```yaml
version: 0.1.30
files:
  - url: https://gitee.com/xuanju-residence/video2/releases/download/v0.1.30/VideoAuto2-0.1.30-x64-setup.exe
    sha512: HZZQz8GOiKn/uc5Axi4sXcNmTpItH0lqpmWPMKnRsvyWQ/1xJU0TuoorNJ6nVThQg04dUBcq4xZIVBGPK3jYKQ==
    size: 98199954
path: https://gitee.com/xuanju-residence/video2/releases/download/v0.1.30/VideoAuto2-0.1.30-x64-setup.exe
sha512: HZZQz8GOiKn/uc5Axi4sXcNmTpItH0lqpmWPMKnRsvyWQ/1xJU0TuoorNJ6nVThQg04dUBcq4xZIVBGPK3jYKQ==
releaseDate: '2026-12-07T15:11:14.944Z'
```

客户端内置源：

```ts
const BUILT_IN_MIRRORS: string[] = [
  'https://gitee.com/xuanju-residence/video2/raw/master/'
]
```

## 发布下一版

1. 构建安装包，确认低于 100M；
2. 创建新的 Gitee 发行版，标签用新版本号；
3. 上传安装包附件；
4. 用新安装包的 `sha512`、`size` 和完整下载 URL 更新 `latest.yml`；
5. 提交并推送 `latest.yml`；
6. Gitee 只保留最近 2 个版本的发行版，发布后删除更旧版本，保持附件总量低于 1G。

## 注意事项

- 仓库必须公开；
- `latest.yml` 和安装包的 SHA-512、大小必须一致；
- 每次发布更新 `latest.yml` 并提交，客户端才能发现新版本；
- 安装包放发行版附件，不放 Git 仓库，避免超过单文件 50M 限制；
- 发行版附件 1G 是仓库级配额，旧版本要清理；
- 未签名安装包仍可能触发 SmartScreen；
- 代码签名完成后，Gitee 上的安装包必须是同一份已签名文件。
