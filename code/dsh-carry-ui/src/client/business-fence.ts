/** Parse in an inert native template; copy only approved HTML and static SVG nodes.
 * No HTML source is inserted into the live page. JSON is a legacy read path only.
 */
import { kinds, type Kind } from "./model.js";
import { readLegacy } from "./legacy-html.js";
import { buildSvg } from "./static-svg.js";
export const componentTags = kinds.map((k) => "dsh-carry-" + k);
const htmlNs = "http://www.w3.org/1999/xhtml";
const tags = new Set(
  "section div p h3 h4 h5 dl dt dd ul ol li strong b em i code pre kbd samp span small a br hr blockquote figure figcaption table caption thead tbody tfoot tr th td details summary dsh-carry-tag dsh-carry-item".split(
    " ",
  ),
);
const slots = new Set(
  "summary details lead conditions options criteria relation boundary causes highlights excluded outcome claim".split(
    " ",
  ),
);
const semanticAttrs = {
  "data-status": [
    "passed",
    "failed",
    "inProgress",
    "pending",
    "partial",
    "unknown",
    "blocked",
    "na",
    "notStarted",
  ],
  "data-certainty": ["confirmed", "suspected", "unknown"],
  "data-support": ["supports", "contradicts", "inconclusive"],
};
const severity = ["info", "tip", "warning", "danger"];
const tagVariants = ["neutral", "outline", "info", "success", "warning", "danger"];
function nonempty(e: Element) {
  return !!e.textContent?.trim();
}
function requireContent(e: Element, kind: Kind) {
  if (kind === "svg") {
    if (e.querySelectorAll(":scope > svg").length !== 1) throw Error("Expected one SVG");
    return;
  }
  // A business component is a semantic presentation aid, not a required form.
  // Recognizable optional structures are enhanced by the corresponding renderer.
  if (!nonempty(e) && !e.getAttribute("heading")?.trim()) throw Error("Empty component");
}
function parseHtml(source: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = source;
  // Use a separate inert document for approved nodes; no custom element constructors run during validation.
  const inert = template.content.ownerDocument;
  const result = inert.createDocumentFragment();
  let count = 0;
  function copy(e: Element, depth: number, kind: Kind): Element {
    if (++count > 20000 || depth > 64) throw Error("HTML complexity limit");
    if (
      e.namespaceURI === "http://www.w3.org/2000/svg" &&
      e.localName === "svg" &&
      kind === "svg" &&
      depth === 1
    ) {
      // Preserve native SVG syntax and apply the existing static allowlist.
      const svg = buildSvg(
        e.outerHTML.includes("xmlns=")
          ? e.outerHTML
          : e.outerHTML.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"'),
      );
      return inert.importNode(svg, true);
    }
    if (
      e.namespaceURI !== htmlNs ||
      (depth === 0 ? !componentTags.includes(e.localName) : !tags.has(e.localName))
    )
      throw Error("Unsupported element");
    const out = inert.createElement(e.localName);
    for (const a of e.attributes) {
      if (a.namespaceURI !== null) throw Error("Unsupported attribute");
      if (depth === 0 && a.name === "heading") {
        if (a.value.trim()) out.setAttribute(a.name, a.value);
        continue;
      }
      if (depth === 0 && kind === "notice" && a.name === "severity" && severity.includes(a.value)) {
        out.setAttribute(a.name, a.value);
        continue;
      }
      if (
        e.localName === "dsh-carry-tag" &&
        a.name === "variant" &&
        tagVariants.includes(a.value)
      ) {
        out.setAttribute("variant", a.value);
        continue;
      }
      if (e.localName === "details" && a.name === "open") {
        out.setAttribute("open", "");
        continue;
      }
      if (depth > 0 && a.name === "slot" && slots.has(a.value)) {
        out.setAttribute(a.name, a.value);
        continue;
      }
      if (e.localName === "li" && a.name in semanticAttrs && Object.hasOwn(semanticAttrs, a.name)) {
        const values = semanticAttrs[a.name as keyof typeof semanticAttrs];
        if (!values.includes(a.value)) throw Error("Invalid semantic value");
        out.setAttribute(a.name, a.value);
        continue;
      }
      if (
        e.localName === "th" &&
        a.name === "scope" &&
        ["row", "col", "rowgroup", "colgroup"].includes(a.value)
      ) {
        out.setAttribute("scope", a.value);
        continue;
      }
      if (
        ["th", "td"].includes(e.localName) &&
        ["colspan", "rowspan"].includes(a.name) &&
        /^[1-9][0-9]{0,2}$/u.test(a.value) &&
        Number(a.value) <= 100
      ) {
        out.setAttribute(a.name, a.value);
        continue;
      }
      if (
        kind === "compare" &&
        e.localName === "tr" &&
        a.name === "data-recommended" &&
        a.value === "true"
      ) {
        out.setAttribute(a.name, a.value);
        continue;
      }
      if (e.localName === "a" && a.name === "href") {
        const url = new URL(a.value);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
          throw Error("Unsafe link");
        out.setAttribute("href", url.href);
        out.setAttribute("target", "_blank");
        out.setAttribute("rel", "noopener noreferrer");
        continue;
      }
      throw Error("Unsupported attribute");
    }
    for (const child of e.childNodes) {
      if (child.nodeType === 1) out.append(copy(child as Element, depth + 1, kind));
      else if (child.nodeType === 3) out.append(inert.createTextNode(child.textContent ?? ""));
    }
    if (e.localName === "dsh-carry-tag" && (!nonempty(out) || out.childElementCount))
      throw Error("Expected tag text");
    if (e.localName === "dsh-carry-item" && !nonempty(out)) throw Error("Empty item");
    if (e.localName === "details") {
      const summary = out.firstElementChild;
      if (
        summary?.localName !== "summary" ||
        !nonempty(summary) ||
        Array.from(out.children).filter((child) => child.localName === "summary").length !== 1
      )
        throw Error("Expected a single leading summary");
      if (
        Array.from(out.childNodes)
          .slice(0, Array.from(out.childNodes).indexOf(summary))
          .some((child) => child.nodeType === 3 && child.textContent?.trim())
      )
        throw Error("Unexpected text before summary");
    }
    if (e.localName === "summary" && e.parentElement?.localName !== "details")
      throw Error("Summary requires details");
    return out;
  }
  for (const n of template.content.childNodes) {
    if (n.nodeType === 8 || (n.nodeType === 3 && !n.textContent?.trim())) continue;
    if (n.nodeType !== 1) throw Error("Expected a component");
    const e = n as Element;
    const kind = e.localName.slice("dsh-carry-".length) as Kind;
    if (!componentTags.includes(e.localName)) throw Error("Unknown component");
    if (
      kind === "notice" &&
      e.hasAttribute("severity") &&
      !severity.includes(e.getAttribute("severity") ?? "")
    )
      throw Error("Missing severity");
    const node = copy(e, 0, kind);
    requireContent(node, kind);
    result.append(node);
  }
  if (!result.childElementCount) throw Error("Empty fence");
  return result;
}
export function parseBusinessFence(source: string): DocumentFragment | undefined {
  if (source.length > 512100) return;
  try {
    // Detect historical JSON, including old typed wrappers. Invalid JSON must
    // never become raw text in an otherwise accepted HTML component.
    const trimmed = source.trim();
    const legacy = trimmed.startsWith("{") || /^<dsh-carry-[a-z]+>\s*\{/u.test(trimmed);
    if (legacy) {
      const html = readLegacy(source);
      return html ? parseHtml(html) : undefined;
    }
    return parseHtml(source);
  } catch {
    return;
  }
}
