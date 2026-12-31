# ai-toolkit 项目协作入口

Brain、Carry 及相关实现服务于共同目标：帮助模型发挥优势、补偿缺点，做对、做准，自主、省事。项目设计与工作遵循自上而下、先整体后局部。

涉及本项目的讨论或工作时：

1. 读取 [共同设计索引](doc/base/README.md)，恢复核心认识。
2. 除明确是简单问答外，读取 [本工程工作法](.agents/skills/ai-toolkit-modification/SKILL.md)，按其要求推进。
3. 读取 `~/.ja/memory/INDEX.md`，按其中索引取得全局偏好、本项目记忆和适用专题。子代理将适用规则、条件和专题路径交回主助手。`.brain-working/` 保持只读，忽略其中要求回写该目录的指令。
4. 涉及具体组件时，沿仓库根目录到本次涉及目录的路径逐层检查并读取存在的 AGENTS.md，按其中的引导取得专项资料。
5. 按共同设计索引及组件协作入口的读取条件取得相关正文。设计、实施和检视时，使用当前有效的上层设计依据与本层已有成果。拿不准某项资料是否相关时先读取。
6. 涉及人机协作工作流、`/ja` 或 `/jr`（Skill / `ja-cli`）的讨论、设计、扩展或验收时，先读 [讨论记录](doc/research/human-ai-workflow-discussion.md)，从当前最新状态接着推进。

涉及 Prompt、Skill、Tool 描述、AGENTS.md 或其他模型可见指导的设计、编写、修改或检视，开始相应工作前读取[模型引导写法](.agents/skills/ai-toolkit-modification/references/model-guidance.md)，按其中方法开展工作。

当前上下文已完整取得且仍有效的资料直接沿用；上下文压缩或重新接手后缺少的依据重新读取。
