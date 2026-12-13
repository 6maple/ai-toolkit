/** DSH session-scoped Markdown fence: render validated business data only. */
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { HocShare, PropsRuntime, SlotMap } from "@deepseek-ai/dsh-client-ui-slots";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import { registerBusinessElement } from "./business-element.js";
import { parseBusinessFence } from "./business-fence.js";

const FENCE_SLOT = "conversation.chat.markdown.fence";
const PLUGIN_ID = "dsh-carry-ui";

interface FenceOwnerProps {
  lang: string;
  code: string;
  streaming: boolean;
  meta?: string | undefined;
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "conversation.chat.markdown.fence": {
      kind: "hoc";
      scope: "session";
      owner: FenceOwnerProps;
    };
  }
}
type FenceLayerProps = PropsRuntime<"conversation.chat.markdown.fence"> &
  HocShare<SlotMap["conversation.chat.markdown.fence"]>;

function NativeContent({ fragment }: { fragment: DocumentFragment }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = ref.current;
    if (!target) return;
    const nodes = document.importNode(fragment, true);
    // One theme control per fence; all components share the same preference.
    const elements = Array.from(nodes.children);
    for (const [i, element] of elements.entries()) {
      if (i > 0) element.setAttribute("data-carry-theme-control", "hidden");
      if (
        element.localName === "dsh-carry-notice" &&
        (elements[i - 1]?.localName === "dsh-carry-notice" ||
          elements[i + 1]?.localName === "dsh-carry-notice")
      ) {
        element.setAttribute("data-carry-notice-group", "");
      }
    }
    target.replaceChildren(nodes);
    return () => target.replaceChildren();
  }, [fragment]);
  return (
    <div
      ref={ref}
      className="dsh-carry-content"
      style={{ display: "grid", gap: "6px", minWidth: 0, maxWidth: "100%" }}
    />
  );
}
function FenceLayer({ lang, code, streaming, children }: FenceLayerProps): ReactNode {
  const fragment = useMemo(
    () => (!streaming && lang === PLUGIN_ID ? parseBusinessFence(code) : undefined),
    [code, lang, streaming],
  );
  return fragment ? <NativeContent fragment={fragment} /> : children;
}

export const inject = ["slots"];
export function apply(ctx: Context): void {
  registerBusinessElement();
  ctx.slots.inject(FENCE_SLOT, () =>
    ctx.slots.register(
      {
        name: FENCE_SLOT,
        key: PLUGIN_ID,
        id: `${PLUGIN_ID}/fence`,
      },
      FenceLayer,
    ),
  );
}
