# 工程规范与兼容性

当前项目遵循 pnpm、Vite+、TypeScript strict、React、Tailwind v4、Lucide、Shadow DOM 与 tsdown 的 DSH 打包约定。保留 shadcn Base Nova 作为工程基础，当前业务组件使用项目自己的布局和 CSS。正式渲染不依赖旧 Probe、DOMPurify 或 DSH 主题色值。

开发与验证基准：实查 DSH 0.3.0-rc.1，Cordis 4.2.0，React / ReactDOM 19.3.1，Node 24.21.0，pnpm 11.28.5。用户报告的 0.3.1-rc1 尚未从已知安装路径核实。项目内依赖、pnpm store、缓存、构建、预览和测试文件均限项目目录。

- pnpm verify：格式、Lint、TypeScript、Host/Client 构建与 Node/jsdom 集成测试。
- pnpm preview:build：生成独立离线实际构建预览。
- 业务字段、使用指南和 Host 提示词保持同步；真实未知值明确注明；列表数量不固定。
- 测试覆盖全部组件、可变内容量、主题、流式与错误回退、SVG 静态约束、重连和 Host 原生提示词注册。
- 运行时复用宿主共享 React，不重复打包；Host 的 DSH 类型导入不引入宿主服务的运行时代码。
- 实际 DSH 启动、加载及模型交互由用户完成，不能用模拟 Slot 结果替代宿主验收。
