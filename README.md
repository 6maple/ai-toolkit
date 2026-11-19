# ai-toolkit

中文文档：[README.zh-CN.md](README.zh-CN.md).

A monorepo of tools, skills, and host plugins for AI agents. Start with the component you need or open the [development guide](doc/development.md) for setup and tests.

## Components

| Path | Purpose |
| --- | --- |
| [code/brain](code/brain/README.md) | Brain runtime, MCP tools, memory, and thinking workflow. |
| [code/brain-cli](code/brain-cli/README.md) | Host installation, updates, memory migration, and optional dependencies. |
| [code/brain-skill-toolkit-cli](code/brain-skill-toolkit-cli/README.md) | The brain-skill command and setup guide. |
| [code/brain-codex-plugin](code/brain-codex-plugin/README.md) | Brain integration for Codex. |
| [code/brain-claude-plugin](code/brain-claude-plugin/README.md) | Brain integration for Claude Code. |
| [code/brain-dsh-plugin](code/brain-dsh-plugin/README.md) | Brain integration for DSH. |
| [code/brain-web](code/brain-web/README.md) | Local browser for Brain data. |
| [code/dsh-plugin-copilot](code/dsh-plugin-copilot/README.md) | DSH Copilot design and development entry. |
| [code/custom-dsh-plugin](code/custom-dsh-plugin/README.md) | DSH approval review plugin. |
| [code/router-creator](code/router-creator/README.md) | DSH creator-mode agent preset and supporting tools. |
| [skills/lsh](skills/lsh/README.md) | Explicit-only local Skill discovery, use, management and on-demand dependency checks; [install guide](skills/lsh/INSTALL.md), [bundled Skill link manager](skills/lsh/LINK-SKILLS.md), and [original background and goals](skills/lsh/BASE.md). |
| [skills/history-research](skills/history-research/SKILL.md) | One-time historical AI conversation/project research Skill; on-demand streaming reads, staged research, evidence and mandatory overall reviews. No model execution built in. |

## Brain setup

Brain provides persistent Global and Project memory, discovery and maintenance commands, and guidance for continuing work across conversations.

### Host plugin / MCP

Integrate Brain with Codex, Claude Code, or DSH to restore context at user-message boundaries and expose memory tools. From the repository root:

```sh
pnpm --dir code/brain install
pnpm --dir code/brain stub
pnpm --dir code/brain-cli install
node code/brain-cli/index.mjs install --agent codex --source local --path .
```

Use `--agent claude` for Claude Code, or `--agent dsh --profile <name>` for DSH. Installation and updates prepare the six formal brain-ai methods and their Global Core route from the selected source before changing the host integration. Different existing content is preserved and reported as a conflict. Follow the install result to restart the host and complete trust or enablement steps. Prerequisites and update commands are in the [installer README](code/brain-cli/README.md).

### CLI + skill

Explicitly select the [brain skill](skills/brain/SKILL.md) for a task, or use individual memory commands through `brain-skill`. Prepare the local command from the repository root:

```sh
pnpm --dir code/brain install
pnpm --dir code/brain stub
pnpm --dir code/brain-cli install
node code/brain-cli/index.mjs pack install brain-ai
pnpm --dir code/brain-skill-toolkit-cli install
pnpm --dir code/brain-skill-toolkit-cli stub
node code/brain-skill-toolkit-cli/dist/brain-skill.mjs --help
```

Follow the [CLI README](code/brain-skill-toolkit-cli/README.md) to link `brain-skill`, then the [project setup guide](code/brain-skill-toolkit-cli/INSTALL.md) to install the skill. Copying the skill alone does not install the CLI or Global methods. A custom data root also needs method preparation using `node code/brain-cli/index.mjs pack install brain-ai --brain-root <directory>` and verification against that same root. Full `think` / `step` workflows require a real host conversation ID; individual memory commands can run separately. See the [command reference](skills/brain/references/commands.md).

Brain data defaults to `~/.brain-data`. Configuration, memory semantics, and optional semantic search are documented in the [runtime README](code/brain/README.md).

## Documentation and development

- [Documentation index](doc/README.md) and [Brain design history](code/brain/doc/README.md).
- [AI-readable entry](llm.txt).
- [Project collaboration and change process](AGENTS.md); Claude reads the same rules through [CLAUDE.md](CLAUDE.md).
- [Development guide](doc/development.md) for component setup, local checks, and the Copilot entry point.
- [License](LICENSE).
