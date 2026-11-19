# ai-toolkit 开发入口

`ai-toolkit` 在一个 Git 仓库里维护多个组件。根目录提供项目索引。每个组件在自己的目录安装依赖、构建、验证和准备交付。

| 路径 | 用途 |
| --- | --- |
| [`code/`](../code/) | 运行时、CLI、宿主插件、应用和预设。组件的设计与历史文档放在自己的 `doc/`。 |
| [`skills/`](../skills/) | 可以单独发现、接入和使用的 Skills。 |
| [`scripts/`](../scripts/) | 仓库级维护脚本。 |
| [`doc/`](README.md) | 仓库级规范、跨项目方法与各组件文档索引。 |

## 开发一个组件

按[组件索引](../README.zh-CN.md#组件)打开该组件的 README，在组件目录安装依赖，运行该组件的构建和测试命令。组件的包清单和锁文件确定安装范围与依赖版本。需要同仓库的其他组件时，通过相对路径引用，并按 README 依次准备。例如 Brain CLI、Brain Web 和 Brain DSH 插件声明 `brain` 为 `link:../brain`，先按各自的说明准备 Brain 产物。

组件的宿主接入、打包和发布命令以它自己的说明为准。Brain 的宿主安装与更新从 [Brain CLI](../code/brain-cli/README.md) 进入，审批插件的 host 和 client 构建见[审批插件](../code/custom-dsh-plugin/README.md#构建)。

## 开始做 Copilot

从 [dsh-plugin-copilot](../code/dsh-plugin-copilot/README.md) 进入。插件的依据、前期讨论和既有 DSH 接入代码都从那里查找。
