# local-shell-mcp

为 Windows 官方 Gemini 桌面端提供的本机 MCP 服务：Gemini 经公网 HTTPS 调用本机 PowerShell、管理长任务，并可通过可选入口读写文件。它是个人使用的自定义 MCP 应用，不是要发布到 Google Connected Apps 目录的通用连接器。

> 要在另一台 Windows 11 电脑上由 AI 辅助配置，见 [SETUP.md](./SETUP.md)。本文件保留为功能、参数和技术参考。

## 组成

```text
Gemini desktop
  ├─ https://<host>/local-shell-mcp          （Shell）
  └─ https://<host>/local-shell-mcp-for-web  （Shell + 文件，可选）
       └─ Tailscale Funnel
            └─ 127.0.0.1:38475，同一 Node 进程
                 ├─ MCP 入口 /local-shell-mcp：wsh / wjob / wstop
                 ├─ MCP 入口 /local-shell-mcp-for-web：另加 read / write / edit / read_image
                 ├─ 两套独立 OAuth 实例（独立 issuer、客户端、令牌、状态文件）
                 └─ 共享 JobManager 与 owner.txt
```

- `/local-shell-mcp-for-web` 默认关闭，只有传 `--for-web-path` 或设置 `LOCAL_SHELL_MCP_FOR_WEB_PATH` 才启用；旧入口不受影响。
- 运行时入口是构建产物 `local-shell-mcp.mjs`。普通 Shell 工具已打包在产物中；`read_image` 运行时需要同目录 `node_modules` 里的 `sharp`（首次部署执行 `pnpm install`）。
- 构建期使用官方 `@modelcontextprotocol/sdk`、`zod` 和 `esbuild`。
- MCP 使用无状态 Streamable HTTP、JSON 响应；`GET` 返回 405，符合 Gemini 的接入要求。
- OAuth 2.1 使用授权码流程、动态客户端注册、PKCE S256（客户端提交 `code_challenge` 时校验）和本机批准码；只接受 Google 的 OAuth 回调域名与本机回环回调。批准页由本服务直接提供。两个入口的 OAuth 客户端、令牌与状态文件互不通用。
- DCR 按客户端请求的 `token_endpoint_auth_method` 处理（`none`、`client_secret_post`、`client_secret_basic`，省略时用 `client_secret_post`）；请求需要密钥的方法时生成并在注册响应中返回 `client_secret`。允许 Gemini 的六个 Google 回调 URI（`oauth-redirect*.googleusercontent.com` 的 `/r/` 与 `/a/`）。
- 对已登记的 Gemini Google user-bound 回调使用受控通配：客户端登记过 `/r/` 或 `/a/` 家族后，授权时同家族的 `user_bound_custom-mcp-*` 回调 ID 可以变化；主机仍限 `oauth-redirect*.googleusercontent.com`，其他回调仍精确匹配。
- **连接 Gemini 桌面端时使用手动 OAuth 客户端**：在“其他设置”填入客户端 ID 和密钥，不要让 Gemini 自动注册（已多次失败）。手动客户端同样通过 `/register` 预先创建；每个入口需要自己的客户端。
- OAuth 设计参考了 [gemini-hands](https://github.com/luckfu/gemini-hands) 中已经与 Gemini 配合过的流程；MCP 协议由官方 SDK 承担。
- 新入口 `local-shell-mcp-for-web` 的准入设计：issuer 是 `https://<host>/local-shell-mcp-for-web`；PRM 位于 `/.well-known/oauth-protected-resource/local-shell-mcp-for-web`；AS metadata 同时提供 `/.well-known/oauth-authorization-server/local-shell-mcp-for-web` 与 `/local-shell-mcp-for-web/.well-known/oauth-authorization-server`（兼容标准路径与 Gemini 文档的路径发现方式）；授权、令牌、注册和批准页位于 `/local-shell-mcp-for-web/{authorize,token,register,oauth/approve}`。

## 环境

- Windows 11
- Node.js 24+
- PowerShell 7（默认 `C:\Program Files\PowerShell\7\pwsh.exe`，找不到时退回 `powershell.exe`）
- Tailscale 在线，且 tailnet 已启用 Funnel / HTTPS 证书
- 使用 `read_image` 时，本目录要有安装好的 `node_modules`（`sharp` 是运行时依赖）

## 构建

在 `code/local-shell-mcp` 目录：

```powershell
pnpm install
pnpm build
pnpm test
```

产物为同目录下的 `local-shell-mcp.mjs`。Shell 工具只需要 Node 和这一个文件；启用 `read_image` 时还要保留同目录的 `node_modules`（至少 `sharp`）。若 `sharp` 缺失，服务仍可启动，`read_image` 会返回明确错误。

## 启动

```powershell
node .\local-shell-mcp.mjs `
  --public-base-url https://<your-machine>.<tailnet>.ts.net `
  --for-web-path /local-shell-mcp-for-web `
  --funnel `
  --tailscale "C:\Program Files\Tailscale\tailscale.exe"
```

默认监听 `127.0.0.1:38475`，默认公网路径为 `/local-shell-mcp`。加上 `--for-web-path` 后同时提供：

```text
https://<your-machine>.<tailnet>.ts.net/local-shell-mcp
https://<your-machine>.<tailnet>.ts.net/local-shell-mcp-for-web
```

启动后会打印公网 URL、本机批准码以及批准码文件位置。`--funnel` 会让本服务启动一个前台 `tailscale funnel --https=443 http://127.0.0.1:38475` 子进程；本服务退出时一并停止它；子进程异常退出时按 2 秒到 60 秒退避自动重启。给出的公网 URL 应在启动完成后才配置到 Gemini。

常用参数：

| 参数 | 默认 | 含义 |
|---|---|---|
| `--public-base-url` | 必填 | OAuth 元数据中的公开 origin，如 `https://host.ts.net` |
| `--public-host` | — | `--public-base-url` 的简写，自动加 `https://` |
| `--public-path` | `/local-shell-mcp` | MCP 公网路径 |
| `--for-web-path` | 关 | 启用全量文件工具入口的路径，例如 `/local-shell-mcp-for-web`；也可用环境变量 `LOCAL_SHELL_MCP_FOR_WEB_PATH` |
| `--port` | `38475` | 本机回环端口 |
| `--state-dir` | `%LOCALAPPDATA%\local-shell-mcp` | OAuth 状态、批准码、审计日志目录 |
| `--sync-wait-ms` | `45000` | `wsh` / `wjob(wait)` 每次最多等待多久 |
| `--funnel` | 关 | 由本服务起停 Tailscale Funnel 子进程；异常退出时按退避自动重启 |
| `--tailscale` | 常见安装路径或 PATH | Tailscale 可执行文件 |
| `--debug` | 关 | 向 stderr 输出带时间戳的请求与协议调试信息（不含令牌和批准码）；OAuth 失败和 Funnel 重启日志始终输出 |

只支持回环监听（`127.0.0.1` 或 `::1`）。公网暴露由 Tailscale Funnel 完成。

## 常驻运行（PM2）

参考 `mcp-for-chatgpt-web-tunnel` 的 PM2 方式，由全局安装的 PM2 托管本服务（PM2 不是项目依赖）：

```powershell
npm install --global pm2   # 如果本机还没有 pm2
```

先在 `code/local-shell-mcp` 创建 `.env.local`（已由本目录 `.gitignore` 忽略），例如：

```dotenv
LOCAL_SHELL_MCP_PUBLIC_BASE_URL=https://<your-machine>.<tailnet>.ts.net
# 启用全量文件工具入口（不需要时删除此行）：
LOCAL_SHELL_MCP_FOR_WEB_PATH=/local-shell-mcp-for-web
# 可选：
# LOCAL_SHELL_MCP_PUBLIC_PATH=/local-shell-mcp
# LOCAL_SHELL_MCP_PORT=38475
# LOCAL_SHELL_MCP_TAILSCALE=C:\Program Files\Tailscale\tailscale.exe
# LOCAL_SHELL_MCP_SYNC_WAIT_MS=45000
# LOCAL_SHELL_MCP_DEBUG=1
```

常用命令（在 `code/local-shell-mcp` 下）：

```powershell
pnpm start:pm2     # 启动并托管；已在运行则保持不动
pnpm restart:pm2   # 修改 .env.local 后重新加载
pnpm stop:pm2      # 停止并移除 PM2 记录
pm2 logs local-shell-mcp
```

启动脚本会自动检查并配置 `pm2-logrotate`（单文件超过 10MB 或每天轮转，保留最近 7 份并压缩；首次安装需要访问 npm registry）。日志文件在 `logs/local-shell-mcp.out.log` 与 `logs/local-shell-mcp.err.log`（日志会包含启动时打印的本机批准码，不要外传）。PM2 托管的服务在关闭终端后继续运行；电脑重启后默认不会自动启动，需要重新执行 `pnpm start:pm2`。OAuth 状态保存在 `<state-dir>`，服务重启不需要重新授权。

正在手工运行时不要同时用 PM2 启动（端口会冲突）；切换前先停掉手工进程。

## 连接 Gemini

> 完整的本地准备、手动 OAuth 客户端生成和配置流程见 [SETUP.md](./SETUP.md)。本节只列 Gemini 中的连接步骤。

### Shell 入口（旧）

1. 在 Gemini 的自定义应用中新增一个连接器。
2. MCP 服务器 URL 填 `https://host/local-shell-mcp`。
3. 展开“其他设置”，填入本机为该入口预注册的 OAuth 客户端 ID 和客户端密钥（不要留空走自动注册）。
4. 浏览器会打开本服务的批准页；输入启动时显示的本机批准码并确认。
5. 回到 Gemini，确认连接成功、可用工具出现 `wsh`、`wjob`、`wstop`。
6. 在对话中调用工具。当前 Gemini 对自定义应用通常需要 `@<你的连接器名>` 或提及连接器；如果 Chat 模式无法选中，可切到 Task 模式。

### 文件工具入口（for-web，可选）

服务启用 `--for-web-path /local-shell-mcp-for-web` 后，在 Gemini 里再新增一个连接器：

1. MCP 服务器 URL 填 `https://host/local-shell-mcp-for-web`。
2. 展开“其他设置”，填入本机为新入口单独预注册的 OAuth 客户端 ID 和客户端密钥（不能复用旧入口的凭据；不要留空走自动注册）。
3. 批准页会额外说明此入口可读写本机文件；输入同一个本机批准码并确认。
4. 确认可用工具出现 `wsh`、`wjob`、`wstop`、`read`、`write`、`edit`、`read_image`。

这是一个独立连接器和独立 OAuth 授权；旧连接器继续使用 `/local-shell-mcp`，不需要重新授权。两个入口可以同时使用。后续在同一入口下再新建 Gemini 连接器时，可以继续使用该入口已有的客户端 ID/密钥；Google user-bound 回调按同一 `/r/` 或 `/a/` 家族匹配，不再需要改服务端。

批准码保存在 `<state-dir>/owner.txt`，只在本机可见。不要在对话里或公开渠道泄露它。删除 `<state-dir>/state.json` 只让旧入口的客户端和令牌失效；删除 `<state-dir>/state-for-web.json` 只让新入口失效（下次 Gemini 需要重新授权；批准码保留）。

## 工具

Shell 工具（两个入口都有）：

| 工具 | 角色 | 注解 |
|---|---|---|
| `wsh` | 执行 PowerShell 命令，返回状态、退出码、标准输出/错误、时长；超过等待窗口则返回任务 id | `destructiveHint=true`、`openWorldHint=true` |
| `wjob` | 不传 `id` 时列出最近任务；传 `id` 查状态/输出；`wait: true` 再等待一个窗口 | `readOnlyHint=true` |
| `wstop` | 终止任务及其子进程树 | `destructiveHint=true` |

文件工具（仅 `/local-shell-mcp-for-web`）：

| 工具 | 角色 | 注解 |
|---|---|---|
| `read` | 读取 UTF-8 文本文件；支持 `start_line`（1 起）、`line_count`、`max_chars`（默认 50000，最多 1000000）；返回 JSON 中的路径、内容、起止行、总行数和截断状态 | `readOnlyHint=true` |
| `write` | 创建或整文件覆盖 UTF-8 文件，自动创建父目录；返回写入路径和字节数 | `destructiveHint=true` |
| `edit` | 将 `old_string` 精确替换为 `new_string`；`old_string` 必须恰好匹配一次；保留原文件 BOM 与换行风格 | `destructiveHint=true` |
| `read_image` | 读取 PNG / JPEG / GIF / WebP，返回 MCP 图片内容块和 JSON 元数据；大图自动缩放和压缩 | `readOnlyHint=true` |

Shell 工具共同行为：

- 命令以当前登录用户身份运行，不提权；`stdin` 关闭，所以不支持交互式输入。
- `cwd` 省略时以用户主目录为工作目录（可用 `LOCAL_SHELL_MCP_CWD` 覆盖默认值）；相对路径相对主目录解析。
- 单条命令最长 16000 字符；同时最多 4 个运行中的任务，最多保留 32 个任务记录。
- 每个输出流最多保留最后 256K 字符；工具结果最多返回约 32K 字符，并标记是否截断。超长输出请在命令里先过滤。
- 已完成任务的记录保留 30 分钟；服务进程退出时全部任务结束。
- 审计日志写入 `<state-dir>/audit.jsonl`（命令、任务、退出码、时长、输出字节数；不写输出正文）。5MB 轮换一次。
- 退出码由 PowerShell 进程决定：显式 `exit N` 或终止性错误能反映在 `exit_code`；非终止性的 cmdlet 错误可能仍以退出码 0 返回，需要看 `stderr`。

文件工具行为：

- 路径不设工作区或白名单限制，按运行服务的 Windows 用户权限访问。绝对路径直接使用；相对路径使用与 `wsh` 相同的默认工作目录（用户主目录，可用 `LOCAL_SHELL_MCP_CWD` 覆盖），并支持 `~`。
- `read` 只读文本文件，按行号分页，返回解析后的绝对路径；`write` 和 `edit` 针对同一路径的写入在进程内串行。
- 为容纳较大的 `write`，MCP 请求体上限为 8 MiB。
- `read_image` 运行时调用 `sharp`。小于等于 1 MiB 且宽高都不超过 2048 的图片原样返回；超过任一阈值时自动旋转、只取第一帧、按不超过 2048 缩放并转为 WebP（质量 85、effort 2）。只有压缩结果更小时才替换原图；需要缩放时使用缩放结果。输入上限 100 MiB，发送上限 20 MiB；返回图片内容和包含尺寸、压缩状态、耗时等字段的 JSON 元数据。

## 安全边界

- 这是远程执行任意命令的能力。连接后，获得令牌的 Gemini 客户端可以以你的用户权限运行本机命令。
- `/local-shell-mcp-for-web` 还授予文件读写能力；文件工具不设工作区或路径限制，可访问运行用户有权限的任意文件。只在确实需要时启用这个入口。
- 服务依赖 OAuth + 本机批准码；两个入口的未授权请求都返回 401 并引导各自的 OAuth。不要把他人的 OAuth 地址当作自己的来批准。
- 两个入口的 OAuth issuer、客户端和令牌分开，一个入口的令牌不能调用另一个入口；但它们共用同一个本机批准码和同一个服务进程。
- 重定向地址仅对已登记的 Google user-bound 回调按 `/r/` 或 `/a/` 家族做受控通配，其他地址仍要求精确匹配。
- `wsh` 标记为破坏性/开放环境工具，Gemini 应在调用前提示确认；批准页只解决“是否允许这个连接”，不替代每次命令的确认。
- 没有管理员提权、UAC 绕过、沙箱或交互式终端。需要管理员权限的命令会失败；文件工具也只能访问当前用户有权限的路径。
- 没有本地 GUI 的逐命令审批；如果这个边界不够，应在当前基础上加本地确认，而不是关闭 OAuth。
- 没有 `POST /revoke`；清理连接可停服务后删除 `state.json` 或 `state-for-web.json`。
- 不写开机自启或 Windows 服务；由使用者自行决定何时启动和停止。

## 停止与清理

- 前台运行时按 Ctrl+C；服务会终止本机任务并停掉由它启动的 Funnel 子进程。
- 用 PM2 托管时：`pnpm stop:pm2` 停止并移除 PM2 记录。
- 确认 Funnel 是否还有残留：`tailscale funnel status`。只有在确认该映射确实属于本服务、且没有其他 Serve/Funnel 配置时，才执行 `tailscale funnel reset`。
- Tailscale 会在 Funnel 活跃的节点上显示 `funnel-ingress-node`（`tag:ingress`）条目；这是 Funnel 的中继节点，不是本服务创建的机器。它们随 Funnel 关闭/映射移除而消失，可通过 `tailscale status --json` 核对。
- 停止服务后可从 Gemini 中删除自定义连接。

## 开发与测试

```powershell
pnpm test
```

`test/integration.test.mjs` 启动临时本地服务，验证：

- 旧入口：OAuth 元数据、DCR 回调白名单、PKCE、Basic / `client_secret_post` / public client 三种令牌请求、刷新令牌、MCP initialize/tools/list/tools/call、`wsh` 正常退出/非零退出/cwd、长任务轮询、`wstop`、输出上限和审计日志。
- 进程可靠性：Funnel 子进程退出后的退避重启，以及未开启 `--debug` 时的带时间戳 OAuth 失败日志。
- `local-shell-mcp-for-web`：两套 OAuth 元数据与发现路径、客户端和令牌隔离、受控 Google user-bound 回调通配、两个入口的工具清单、`read` 分页与截断、`write` 创建父目录/覆盖/大请求、`edit` 唯一匹配/BOM/CRLF、无工作区限制的绝对路径、`read_image` 原样返回/超 2048 缩放/超 1 MiB 压缩/不支持格式，以及旧入口在双入口模式下的回归。
- `test/oauth-redirect.test.mjs`：Google user-bound 回调的 `/r/`、`/a/` 家族通配及拒绝跨家族、带 query/hash、非 user-bound 路径、非 Google 主机和非 HTTPS 地址。

这些测试不连接真实 Gemini；`read_image` 测试需要本目录已安装 `sharp`。
