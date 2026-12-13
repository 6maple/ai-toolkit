/** Shadow DOM adapter for static business components, with an independent shared theme. */
import { createElement, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Moon, Sun } from "lucide-react";
import shadowCss from "virtual:shadow-css";
import { present } from "./html-presentation.js";
import { kinds, type Kind } from "./model.js";

type Theme = "light" | "dark";
let override: Theme | undefined;
const listeners = new Set<() => void>();
let media: MediaQueryList | undefined;
function theme(): Theme {
  return override ?? (media?.matches ? "dark" : "light");
}
function notify(): void {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  if (!listeners.size && typeof window.matchMedia === "function") {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      media?.removeEventListener("change", notify);
      media = undefined;
    }
  };
}
function BusinessFrame({ host, kind }: { host: HTMLElement; kind: Kind }) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = content.current;
    if (!target) return;
    target.replaceChildren(present(host, kind));
    return () => target.replaceChildren();
  }, [host, kind]);
  const current = useSyncExternalStore(subscribe, theme, () => "light");
  const label = current === "light" ? "切换到深色主题" : "切换到浅色主题";
  const showTheme = host.getAttribute("data-carry-theme-control") !== "hidden";
  return (
    <article
      className="cu-frame"
      data-theme={current}
      data-kind={kind}
      data-theme-control={showTheme ? "visible" : "hidden"}
      data-notice-group={host.hasAttribute("data-carry-notice-group") ? "yes" : undefined}
    >
      {showTheme && (
        <button
          className="cu-theme-toggle"
          type="button"
          aria-label={label}
          title={label}
          onClick={() => {
            override = current === "light" ? "dark" : "light";
            notify();
          }}
        >
          {current === "light" ? (
            <Moon size={14} aria-hidden="true" />
          ) : (
            <Sun size={14} aria-hidden="true" />
          )}
        </button>
      )}
      <div className="cu-body" ref={content} />
    </article>
  );
}

class CarryBusinessElement extends HTMLElement {
  private readonly mountNode: HTMLDivElement;
  private root: Root | undefined;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.dataset.dshCarryUi = "shadow";
    style.textContent = shadowCss;
    this.mountNode = document.createElement("div");
    this.mountNode.className = "cu-root";
    shadow.append(style, this.mountNode);
  }
  connectedCallback(): void {
    if (!this.root) this.root = createRoot(this.mountNode);
    this.renderContent();
  }
  disconnectedCallback(): void {
    const root = this.root;
    if (!root) return;
    queueMicrotask(() => {
      if (this.isConnected || this.root !== root) return;
      root.unmount();
      this.root = undefined;
    });
  }
  private renderContent(): void {
    if (!this.root) return;
    const kind = this.localName.slice("dsh-carry-".length) as Kind;
    this.root.render(createElement(BusinessFrame, { host: this, kind }));
  }
}
export function registerBusinessElement(): void {
  if (typeof customElements === "undefined") return;
  for (const kind of kinds) {
    const tag = "dsh-carry-" + kind;
    if (!customElements.get(tag)) customElements.define(tag, class extends CarryBusinessElement {});
  }
}
