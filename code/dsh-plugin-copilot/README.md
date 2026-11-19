# dsh-plugin-copilot

Copilot 作为 DSH 插件，让用户在原对话委托工作、跟进执行并取得结果。它有自己的项目目录，现阶段文档先于插件实现。

## 开工前先看

- [Base](doc/base/README.md) 记录立项目的、用户怎么用，以及用什么结果判断工作做成了。
- [原始讨论与历史参考](doc/archive/2026-11-18-to-19-discussion.md) 保存用户原话、pi-mp 来源和原型入口。具体做法按用户决定重新设计。
- [Brain DSH 插件](../brain-dsh-plugin/README.md) 可核对 DSH 宿主接入、会话挂钩、工具注册和包配置。
- [审批插件](../custom-dsh-plugin/README.md) 可核对已有 DSH 插件怎样组织 host、client 和界面插槽，以及怎样构建和装配。

开始实现时，先核对目标 DSH 版本能够提供的消息、会话、工具与界面接口，再选一条最小路径验证插件可被宿主加载，并能在预期位置提供入口。确认这条路径需要哪些实际依赖后，在本目录建立包清单与锁文件。

工程入口见 [ai-toolkit 开发入口](../../doc/development.md)。
