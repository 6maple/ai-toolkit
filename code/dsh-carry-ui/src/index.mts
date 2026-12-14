/** Bundled, on-demand presentation skill. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillProvider,
} from "@deepseek-ai/dsh-skill";

const providerName = "dsh-carry-ui-presentation";
const directory = new URL("../skills/carry-presentation/", import.meta.url);
const bodyUrl = new URL("SKILL.md", directory);
const candidate: SkillCandidate = {
  name: "carry-presentation",
  description:
    "面向用户清楚地表达信息，帮助用户理解概念和机制、了解项目和进展、比较方案、分析问题和作出决定。也用于改写难读的文字。",
  path: fileURLToPath(bodyUrl),
  source: "bundled",
  provider: providerName,
  invocation: { modelInvocable: true, userInvocable: true },
  resourceBase: { kind: "directory", path: fileURLToPath(directory) },
  rank: BUNDLED_SKILL_RANK,
  locator: bodyUrl,
};
const provider: SkillProvider = {
  name: providerName,
  list: async () => [candidate],
  async get(selected, options) {
    if (selected.name !== candidate.name || selected.provider !== providerName) return undefined;
    const source = await readFile(bodyUrl, { encoding: "utf8", signal: options.signal });
    // The bundled SKILL.md has standard frontmatter; expose only its instruction body.
    const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/u.exec(source);
    if (!match?.[1].trim()) throw new Error("Invalid bundled carry-presentation SKILL.md");
    return {
      name: candidate.name,
      description: candidate.description,
      path: candidate.path,
      source: candidate.source,
      provider: candidate.provider,
      invocation: candidate.invocation,
      resourceBase: candidate.resourceBase,
      content: match[1].trim(),
    };
  },
};

export const name = "dsh-carry-ui";
export const inject = ["skills"];

export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => provider);
}
