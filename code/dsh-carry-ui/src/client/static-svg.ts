/** Static SVG input: rebuild only supported SVG elements and presentation attributes. */
const ns = "http://www.w3.org/2000/svg";
const tags = new Set(
  "svg g path rect circle ellipse line polyline polygon text tspan title desc defs linearGradient radialGradient stop clipPath mask marker pattern".split(
    " ",
  ),
);
const attrs = new Set(
  "viewBox width height x y x1 y1 x2 y2 cx cy r rx ry d points dx dy rotate transform opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit clip-rule clip-path mask marker-start marker-mid marker-end vector-effect text-anchor dominant-baseline alignment-baseline font-size font-weight font-style font-family letter-spacing textLength lengthAdjust id offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod fx fy fr clipPathUnits maskUnits maskContentUnits markerWidth markerHeight markerUnits refX refY orient patternUnits patternContentUnits patternTransform preserveAspectRatio".split(
    " ",
  ),
);
const colorAttrs = new Set(["fill", "stroke", "stop-color"]);
const palette =
  /^var\(--carry-(?:ink|muted|paper|soft|line|blue|bluebg|teal|tealbg|violet|violetbg|cyan|cyanbg|rose|rosebg|slate|slatebg|green|greenbg|amber|amberbg|red|redbg)\)$/u;
const localReference = /^url\(#[A-Za-z_][\w.-]*\)$/u;
let sequence = 0;

/** The returned node contains no stylesheets, scripts, hyperlinks, embedded images or remote references. */
export function buildSvg(markup: string): SVGSVGElement {
  if (/<!DOCTYPE|<!ENTITY|<\?/iu.test(markup)) throw new Error("Unsupported SVG declaration");
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== ns || parsed.querySelector("parsererror")) {
    throw new Error("Expected well-formed SVG with xmlns");
  }
  const viewBox = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (
    viewBox.length !== 4 ||
    viewBox.some((v) => !Number.isFinite(v)) ||
    viewBox[2] <= 0 ||
    viewBox[3] <= 0
  ) {
    throw new Error("SVG requires a finite positive viewBox");
  }
  let count = 0;
  const prefix = `carry-svg-${++sequence}-`;
  const ids = new Set<string>();
  const references: string[] = [];
  function copy(element: Element, depth: number): SVGElement {
    if (++count > 20_000 || depth > 64) throw new Error("SVG complexity limit");
    if (element.namespaceURI !== ns || !tags.has(element.localName))
      throw new Error("Unsupported SVG element");
    const node = document.createElementNS(ns, element.localName);
    for (const a of element.attributes) {
      if (a.namespaceURI === "http://www.w3.org/2000/xmlns/" && a.name === "xmlns") continue;
      if (a.namespaceURI !== null || !attrs.has(a.name))
        throw new Error("Unsupported SVG attribute");
      const value = a.value.trim();
      if (a.name === "id") {
        if (!/^[A-Za-z_][\w.-]*$/u.test(value) || ids.has(value)) throw new Error("Invalid SVG id");
        ids.add(value);
      }
      if (localReference.test(value)) {
        if (
          ![
            "fill",
            "stroke",
            "clip-path",
            "mask",
            "marker-start",
            "marker-mid",
            "marker-end",
          ].includes(a.name)
        )
          throw new Error("Invalid SVG reference");
        references.push(value.slice(5, -1));
      } else if (colorAttrs.has(a.name) && palette.test(value)) {
        // The component theme owns these variables.
      } else if (
        /[\\;{}<>]|url\s*\(|var\s*\(|@import|javascript:|data:|https?:|\/\//iu.test(value)
      ) {
        throw new Error("Unsupported SVG attribute value");
      } else if (
        ["clip-path", "mask", "marker-start", "marker-mid", "marker-end"].includes(a.name) &&
        value !== "none"
      ) {
        throw new Error("Expected a local SVG reference");
      }
      if (element === root && (a.name === "width" || a.name === "height")) continue;
      const rewritten =
        a.name === "id"
          ? prefix + value
          : localReference.test(value)
            ? `url(#${prefix}${value.slice(5, -1)})`
            : value;
      node.setAttribute(a.name, rewritten);
    }
    for (const child of element.childNodes) {
      if (child.nodeType === 1) node.append(copy(child as Element, depth + 1));
      else if (child.nodeType === 3 || child.nodeType === 4)
        node.append(document.createTextNode(child.textContent ?? ""));
    }
    return node;
  }
  const output = copy(root, 0) as SVGSVGElement;
  if (references.some((id) => !ids.has(id))) throw new Error("Unresolved SVG reference");
  output.setAttribute("viewBox", viewBox.join(" "));
  output.setAttribute("preserveAspectRatio", "xMinYMin meet");
  output.setAttribute("role", "img");
  return output;
}
