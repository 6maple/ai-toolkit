# pi-plugin-carry

面向本机 Pi `1.8.0`。开启 Carry 后，原对话模型调用一次 `carry_run`，程序从原对话分支，在同一个独立 SDK 会话依次运行 C1–C4。需要澄清时，在 Pi 原生输入框取得答复，再继续当前阶段。C4 的任务说明作为工具结果回到原对话。

子会话继承原会话较早的消息、附件、工具结果和项目指令，本轮原话和附件在 C2 送入。子会话调用父会话当前启用且允许调用的原生工具，使用父会话自己的执行器。父会话对同名内置工具的替换及执行拦截会生效。Carry 的按需工具发现仍在子会话内工作。

Pi 1.8.0 的 `createAgentSession` 使用 `ModelRuntime`。扩展从父会话公开的 `modelRegistry` 读取已注册 Provider，在相同的 Pi agent directory 下创建子 Runtime，并复制扩展 Provider 注册。离线测试已验证子会话能使用扩展注册的固定测试 Provider。当前 SDK 没有向扩展直接提供父 Runtime；复制注册不能保留仅存在于父 Runtime 内存中的凭据或可变状态，依赖这类状态的 Provider 仍需单独验收。

## 加载候选

在要工作的目录运行以下 PowerShell 命令。每次使用新的试用记忆目录时重新设置环境变量。

```powershell
$env:CARRY_PI_MEMORY_ROOT = Join-Path ([System.IO.Path]::GetTempPath()) ('carry-pi-' + [guid]::NewGuid())
pi -e 'D:/Workspace/ai-projects/ai-toolkit/code/pi-plugin-carry/index.ts'
```

单独发送 `/carry` 开启或退出当前会话的 Carry 模式。开启后用普通输入发送委托和纠正。入口调用后能看到 Carry 阶段状态。如果原模型没有调用入口，会显示「Carry 未启动」。

普通 Pi 对话及认知子会话都可查用全局和项目记忆，并通过 `tool_search` 按需发现 `carry_remember`。认知从 C2 开放工具发现。明确记忆及主动发现的长期认识均提交独立 carry-memory-service，保留用户原话、实际会话前文和附件；维护完成后向原会话显示回执。默认记忆目录与 DSH、CLI 一致，使用 ~/.carry-brain，CARRY_BRAIN_ROOT 可统一覆盖；CARRY_PI_MEMORY_ROOT 用于显式指定试用根。上述临时根的实际记忆维护须由使用同一根的隔离服务执行。Pi 不再创建本地维护者，也不作为第一版自动扫描来源。

## 本地开发

要让 Pi 每次启动自动加载，可以在 Pi 中登记本地 TypeScript 入口一次。

```powershell
pi install 'D:/Workspace/ai-projects/ai-toolkit/code/pi-plugin-carry/index.ts'
```

这条命令在 Pi 设置中记录源文件路径。Pi 直接加载该路径的 TypeScript，编辑后在当前 Pi 终端会话空闲时执行 `/reload`，或重启 Pi。日常编辑无需构建或重新安装。用 `-e` 临时试用时，下次启动仍需传入入口路径。运行提示词在使用时直接读取 `prompts/` 中的文件。[Pi Packages 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md#choose-a-source) · [扩展文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) · [Pi 1.8.0 发布说明](https://pi.dev/changelog/releases/1.8.0)

## 复现验证

先运行不启动 Pi 会话的 M3 提交规则测试：

```powershell
node --experimental-strip-types --test 'D:/Workspace/ai-projects/ai-toolkit/code/pi-plugin-carry/test/finish-policy.test.ts'
```

再运行固定输出的 Pi RPC 测试：

```powershell
python 'D:/Workspace/ai-projects/ai-toolkit/code/pi-plugin-carry/test/smoke.py'
```

脚本在临时工作区使用本机 Pi 原生 RPC 和固定输出的本地测试模型。测试同时验证扩展注册的 Provider 可用于子会话，以及从 Pi 1.8.0 的 system message 读取系统提示词；业务场景覆盖三轮认知、真实 RPC 提问往返、上轮认识带入、从“刚才那个记一下”定位前文、记忆受理和实际保存、新会话读取、查证项目事实后修订，以及全局偏好和项目记忆在不同项目中的边界。

本机 Pi RPC 固定响应测试及 M3 提交时序测试已通过。新增覆盖包括父会话工具的拦截和同名替换、工具结果跨阶段保留、提问期间排入后续委托，以及模型未调用入口的状态。真实模型启动率、终端界面的实际交互、运行时切换会话及按需联网调查仍待验证。第一版范围到 C4 与明确记忆保存、修订。
