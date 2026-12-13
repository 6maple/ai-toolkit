/** Host-side prompt contribution; no model tools or business actions. */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-system-prompt";
import { modelInstructions } from "./model-instructions.mjs";

export const name = "dsh-carry-ui";
export const inject = ["systemPrompt"];

export function apply(ctx: Context): void {
  ctx.systemPrompt.section({
    name: "carry-ui-presentation",
    order: 90,
    interpolate: false,
    text: ({ session }) => (session?.header.parentSession ? "" : modelInstructions),
  });
}
