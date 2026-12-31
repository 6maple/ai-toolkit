# local-shell-mcp 配置说明（供 AI 执行）

本文件给能执行命令、读写本机文件的 AI 助手使用，用于在一台 Windows 11 电脑上配置 `local-shell-mcp` 并接入 Gemini 桌面端。AI 完成本机的自动化步骤；Tailscale 登录和 Funnel 授权、Gemini 页面操作、浏览器批准由使用者完成。

## 使用者发给 AI 的话

把下面这段交给 AI，并按实际需要填写入口：

```text
请完整阅读 code/local-shell-mcp/SETUP.md，并按其中的“执行流程”配置本机。
我要启用：〔只 Shell / Shell + 文件工具〕。
你可以执行本机命令、读写本机文件；不要修改无关文件，不要 git commit/push，不要把密钥或批准码写入仓库，也不要删除已有 OAuth 状态。
遇到 Tailscale 登录、Funnel 授权、Gemini 页面操作或浏览器批准时停下来让我处理。
```

## 支持什么

服务在同一个 Node 进程、同一个端口里提供两个 MCP 入口；它们共用本机批准码和任务管理器，但 OAuth 客户端与令牌互不通用。

| 入口 | 启用方式 | 可用工具 |
|---|---|---|
| `/local-shell-mcp` | 始终提供 | `wsh`、`wjob`、`wstop` |
| `/local-shell-mcp-for-web` | 在 `.env.local` 设置 `LOCAL_SHELL_MCP_FOR_WEB_PATH=/local-shell-mcp-for-web` | 前三个工具，加 `read`、`write`、`edit`、`read_image` |

- 文件入口默认关闭；打开后 Shell 入口仍然存在。工具不能单独开关：启用文件入口会同时开放 Shell 和全部文件工具。
- 每个要接入 Gemini 的已启用入口，都需要一个独立的手动 OAuth 客户端，并在 Gemini 里各建一个连接器。旧入口的客户端不能用于新入口，反之亦然。
- `read`、`write`、`edit` 用于 UTF-8 文本；`read_image` 读取 PNG、JPEG、GIF、WebP，并会缩放、压缩大图，运行时依赖 `node_modules` 中的 `sharp`。
- 文件工具不设工作区限制，以当前 Windows 用户权限访问。没有目录列举、移动或删除工具；这些操作用 `wsh`。
- 运行前提：Windows 11、Node.js 24+、PowerShell 7、pnpm、PM2、Tailscale 在线且已启用 MagicDNS、HTTPS 证书和 Funnel、Gemini 桌面端，以及本仓库的本机副本。
- 不支持：macOS、Linux、多人共用同一个实例、Gemini 自动客户端注册（DCR）。

## AI 与使用者的分工

AI 负责：检查环境、安装 pnpm/PM2、安装依赖、构建、生成手动 OAuth 客户端、写 `.env.local`、启动或重启 PM2、检查公网入口、读取批准码、准备最终配置卡。

使用者负责：安装需要管理员权限的系统软件，登录 Tailscale，在 Tailscale 管理后台开启 MagicDNS、HTTPS 证书和 Funnel（包括打开首次 Funnel 授权链接），在 Gemini 里添加连接器，在浏览器批准页输入批准码。不要代替使用者修改 Tailscale 账户设置。

## 执行流程

以下命令默认在 PowerShell 7 中运行，组件命令在仓库的 `code/local-shell-mcp` 目录运行。如果每次命令都在新的 shell 进程中执行，要把已经求出的实际值代入后续命令，不要把变量只留在上一个 shell 里。

### 1. 确认入口

如果使用者没有说明，先问清楚：只要 Shell，还是同时要文件工具？不要自行决定是否开放文件读写。

- 只 Shell：不设置 `LOCAL_SHELL_MCP_FOR_WEB_PATH`。
- Shell + 文件工具：设置 `LOCAL_SHELL_MCP_FOR_WEB_PATH=/local-shell-mcp-for-web`。

### 2. 检查环境

```powershell
node --version
pwsh --version
pnpm --version
pm2 --version
tailscale status
```

- Node.js 必须为 24 或更高；PowerShell 必须为 7.x。
- 缺少 Node.js、PowerShell 7、Tailscale 或 Gemini 桌面端时，停下来请使用者安装或登录，不要自行提权。
- 缺少 pnpm 时，可在权限允许时运行 `npm install --global pnpm`；缺少 PM2 时运行 `npm install --global pm2`。如果安装因权限失败，交给使用者处理。
- 如果 `tailscale` 不在 PATH，可使用 `C:\Program Files\Tailscale\tailscale.exe`。

### 3. 安装依赖并构建

```powershell
pnpm install
pnpm build
```

### 4. 取得公开地址

需要 Tailscale 已登录并在线；使用 MagicDNS 名称作为公开地址。

```powershell
$tailscale = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $tailscale) { $tailscale = 'C:\Program Files\Tailscale\tailscale.exe' }
$status = & $tailscale status --json | ConvertFrom-Json
if (-not $status.Self.Online -or -not $status.Self.DNSName) {
  throw 'Tailscale 未登录、未在线或 MagicDNS 名称不可用；请让使用者处理'
}
$publicBase = 'https://' + $status.Self.DNSName.TrimEnd('.')
$publicBase
```

### 5. 写入 `.env.local`

在 `code/local-shell-mcp/.env.local` 写入或更新以下键；已有文件中的其他键保留。这个文件已被 Git 忽略，不要提交。

```dotenv
LOCAL_SHELL_MCP_PUBLIC_BASE_URL=<上一步得到的公开地址>
```

只有选择“Shell + 文件工具”时再写入这一行；如果原有配置中有这一行而这次不启用文件入口，删除或注释掉它。

```dotenv
LOCAL_SHELL_MCP_FOR_WEB_PATH=/local-shell-mcp-for-web
```

### 6. 启动并确认公网入口

首次启动用 `pnpm start:pm2`；已经运行过且修改了 `.env.local` 时用 `pnpm restart:pm2`。命令会同时启动服务的 Tailscale Funnel 子进程；Funnel 子进程异常退出时，服务会按退避自动重启它。

```powershell
pnpm start:pm2
```

等待最多约 60 秒，然后检查公网健康地址：

```powershell
Invoke-WebRequest "$publicBase/healthz"
```

需要 HTTP 200。再检查已启用入口的 OAuth 元数据：

- Shell 入口：`$publicBase/.well-known/oauth-protected-resource`
- 文件入口：`$publicBase/.well-known/oauth-protected-resource/local-shell-mcp-for-web`

启用哪个就检查哪个；都返回 200 后继续。

如果公网健康地址不通，先查看服务日志：

```powershell
pm2 logs local-shell-mcp --nostream --lines 80
```

如果日志显示 Funnel 未启动或退出，服务会按退避自动重试；如果公网健康地址仍不通，按以下顺序交给使用者处理：

1. 确认 Tailscale 已在线，并已为当前 tailnet 启用 MagicDNS 和 HTTPS 证书。
2. 在 Tailscale 管理后台为这台设备启用 Funnel；第一次使用 Funnel 时可能需要打开命令给出的授权链接。详见 [Tailscale Funnel 文档](https://tailscale.com/docs/features/tailscale-funnel)。
3. 使用者处理完后，等待服务的自动重试，再检查公网健康地址；如果仍未恢复，执行 `pnpm restart:pm2` 后再检查。不要同时再手动启动一个 Funnel 进程。

### 7. 创建手动 OAuth 客户端

公网健康检查通过后，为每个要接入 Gemini 的入口各注册一个手动客户端。不要依赖 Gemini 的自动注册，也不要把同一个客户端用于两个入口。

先准备请求体：

```powershell
$registerBody = @{
  client_name = 'Google'
  token_endpoint_auth_method = 'client_secret_post'
  redirect_uris = @(
    'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-setup',
    'https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-setup'
  )
  grant_types = @('authorization_code', 'refresh_token')
  response_types = @('code')
  scope = 'local-shell'
} | ConvertTo-Json -Depth 5
```

只 Shell：

```powershell
$shellClient = Invoke-RestMethod -Method Post -Uri "$publicBase/register" -ContentType 'application/json' -Body $registerBody
$shellClient | Select-Object client_id, client_secret | ConvertTo-Json
```

Shell + 文件工具时，再执行：

```powershell
$webClient = Invoke-RestMethod -Method Post -Uri "$publicBase/local-shell-mcp-for-web/register" -ContentType 'application/json' -Body $registerBody
$webClient | Select-Object client_id, client_secret | ConvertTo-Json
```

- 两个种子回调只是占位。服务会接受与已登记回调同 `/r/` 或 `/a/` 家族的 `user_bound_custom-mcp-*` 回调；Gemini 实际连接器的回调 ID 可以不同。
- 注册响应中的 `client_id`、`client_secret` 就是 Gemini 要填的凭据。`client_secret` 只在注册响应中返回一次，要立即记录到最终配置卡中；不要写入仓库或提交到 Git。
- 同一个入口的客户端可被该入口的多个 Gemini 连接器复用。

### 8. 读取本机批准码

```powershell
Get-Content "$env:LOCALAPPDATA\local-shell-mcp\owner.txt"
```

如果已经配置过自定义 state 目录，从对应目录读取 `owner.txt`。两个入口共用同一个批准码；不要重新生成或删除已有的 `owner.txt`。

### 9. 交给使用者并完成 Gemini 连接

为每个选中的入口准备一张配置卡，把同一入口的 URL、客户端 ID、客户端密钥、本机批准码放在一起：

```text
入口：〔只 Shell / Shell + 文件工具〕
MCP URL：https://<公开主机名><对应路径>
客户端 ID：<client_id>
客户端密钥：<client_secret>
本机批准码：<owner.txt 内容>
```

对应路径：只 Shell 为 `/local-shell-mcp`；Shell + 文件工具为 `/local-shell-mcp-for-web`。

然后请使用者在 Gemini 桌面端操作：

1. 为入口新建自定义连接器，填入上面的 MCP URL。
2. 展开“其他设置”，填入客户端 ID 和客户端密钥；不要留空使用自动注册。
3. 点“下一个”，浏览器会打开本服务的批准页；输入本机批准码并确认。
4. 连接成功后确认工具出现：Shell 入口有 `wsh`、`wjob`、`wstop`；文件入口另有 `read`、`write`、`edit`、`read_image`。

AI 到这里停下，等使用者确认连接结果。文件入口会授予本机文件读写权限，配置卡和密钥只交给使用者本人。

## 常见问题

- **Gemini 提示“未能自动向此服务器注册，请输入你的 OAuth 客户端 ID 和客户端密钥”**：这是预期情况。按上面的手动客户端填写，不要继续尝试自动注册。
- **提示 `redirect_uri is not registered for this client`**：确认该客户端是在对应入口的注册地址创建的，并且 `redirect_uris` 同时包含 `/r/` 和 `/a/` 两个种子回调。修正后重新注册该入口的客户端。
- **公网健康地址超时或“请验证网址”**：优先检查 Tailscale/Funnel，而不是 OAuth。确认 Tailscale 在线、MagicDNS 和 HTTPS 已启用、设备允许 Funnel；使用者完成首次 Funnel 授权后等待服务的自动重试，如果仍未恢复，再执行 `pnpm restart:pm2` 并重试。
- **`read_image` 报缺少 sharp**：在 `code/local-shell-mcp` 目录执行 `pnpm install`，确认 `node_modules` 保留，然后重试。
- **批准页提示请求已过期或不存在**：在 Gemini 里重新开始这次连接；旧的待批准请求已经失效。
- **找不到 `package.json`**：`pnpm` 命令要在 `code/local-shell-mcp` 目录执行。
- **缺少 PM2**：运行 `npm install --global pm2`，或在权限不足时交给使用者安装。

## 安全与边界

- 这是远程执行任意 PowerShell 命令的能力；文件入口还允许读写当前用户有权限的任意文件。只在确实需要时启用文件入口。
- 客户端 ID、客户端密钥、本机批准码只交给使用者本人；不要写入仓库、日志或公开渠道。
- 服务以当前 Windows 用户权限运行，不提权，不是多用户服务。
- 完整功能、参数和安全说明见 [README.md](./README.md)。
