/** Historical JSON is accepted only as a migration input. */
import {
  kinds,
  parseModel,
  type Kind,
  type Model,
  type Field,
  type Group,
  type Detail,
} from "./model.js";
import { buildSvg } from "./static-svg.js";
const esc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const textHtml = (s: string) => esc(s).replace(/\r\n|\r|\n/gu, "<br>");
const para = (s?: string, slot?: string) =>
  s ? `<p${slot ? ' slot="' + slot + '"' : ""}>${textHtml(s)}</p>` : "";
const heading = (s: string) => "<h4>" + esc(s) + "</h4>";
const fields = (fs?: Field[], slot?: string) =>
  fs?.length
    ? `<dl${slot ? ' slot="' + slot + '"' : ""}>${fs.map((f) => "<dt>" + esc(f.label) + "</dt><dd>" + textHtml(f.value) + "</dd>").join("")}</dl>`
    : "";
const detail = (ds?: Detail[]) =>
  ds?.map((d) => `<section slot="details">${heading(d.title)}${para(d.text)}</section>`).join("") ??
  "";
const group = (g: Group) =>
  `<section>${heading(g.title)}${para(g.text)}${fields(g.fields)}</section>`;
const root = (kind: Kind, title: string | undefined, body: string, attrs = "") =>
  `<dsh-carry-${kind}${title ? ' heading="' + esc(title) + '"' : ""}${attrs}>${body}</dsh-carry-${kind}>`;
export function legacyHtml(m: Model): string {
  switch (m.kind) {
    case "answer":
      return root(
        m.kind,
        m.title,
        para(m.answer, "lead") + fields(m.conditions) + detail(m.details),
      );
    case "overview":
      return root(
        m.kind,
        m.title,
        `<dl slot="summary">${m.groups.map((g) => "<dt>" + esc(g.title) + "</dt><dd>" + para(g.text) + fields(g.fields) + "</dd>").join("")}</dl>` +
          detail(m.details),
      );
    case "profile":
      return root(
        m.kind,
        m.name,
        para(m.description, "lead") + fields(m.fields) + (m.groups?.map(group).join("") ?? ""),
      );
    case "explain":
      return root(
        m.kind,
        m.title,
        para(m.definition, "lead") +
          (m.concepts?.map((g, i) => group(g) + para(m.relations?.[i], "relation")).join("") ??
            "") +
          para(m.boundary, "boundary") +
          detail(m.details) +
          (m.example ? `<section slot="details"><h4>例子</h4>${para(m.example)}</section>` : ""),
      );
    case "compare":
      return root(
        m.kind,
        m.title,
        para(m.recommendation, "lead") +
          `<section slot="options">${m.options.map((o) => "<section>" + heading(o.name) + para(o.summary) + "</section>").join("")}</section>` +
          para(m.conditions, "conditions") +
          m.criteria
            .map(
              (c) =>
                `<section slot="criteria">${heading(c.label)}${fields(m.options.map((o) => ({ label: o.name, value: c.values.find((v) => v.optionId === o.id)!.value })))}</section>`,
            )
            .join(""),
      );
    case "result":
      return root(
        m.kind,
        m.title,
        `<ul>${m.items.map((i) => `<li data-status="${i.status}">${heading(i.name)}${para(i.detail)}</li>`).join("")}</ul>` +
          para(m.remaining, "conditions"),
      );
    case "diagnosis":
      return root(
        m.kind,
        m.symptom,
        `<ul slot="causes">${m.causes.map((c) => `<li data-certainty="${c.certainty}">${para(c.text)}</li>`).join("")}</ul>` +
          (m.impact || m.direction
            ? fields([
                ...(m.impact ? [{ label: "影响", value: m.impact }] : []),
                ...(m.direction ? [{ label: "处理方向", value: m.direction }] : []),
              ])
            : "") +
          detail(m.details),
      );
    case "notice":
      return m.items
        .map((i) => root(m.kind, i.title, para(i.message), ` severity="${i.severity}"`))
        .join("");
    case "steps":
      return root(
        m.kind,
        m.title,
        para(m.conditions, "conditions") +
          `<ol>${m.items.map((i) => "<li>" + heading(i.action) + para(i.goal) + para(i.detail) + "</li>").join("")}</ol>`,
      );
    case "evidence":
      return root(
        m.kind,
        m.claim,
        para(m.assessment, "lead") +
          para(m.limitations, "boundary") +
          `<ul>${m.items.map((i) => `<li data-support="${i.support}">${heading(i.title)}${para(i.finding)}${i.scope ? para("范围：" + i.scope) : ""}${i.url ? '<p><a href="' + esc(i.url) + '">' + esc(i.source ?? i.url) + "</a></p>" : para(i.source)}</li>`).join("")}</ul>`,
      );
    case "svg":
      buildSvg(m.markup);
      return root(
        m.kind,
        m.title,
        m.markup + (m.description ? "<figcaption>" + esc(m.description) + "</figcaption>" : ""),
      );
  }
}
export function readLegacy(source: string): string | undefined {
  try {
    const legacy = /^\s*<dsh-carry-([a-z]+)>\s*([\s\S]*?)\s*<\/dsh-carry-(?:\1|ui)>\s*$/u.exec(
      source,
    );
    const payload = legacy ? legacy[2] : source;
    const raw: unknown = JSON.parse(payload);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
    const declared = (raw as Record<string, unknown>).kind;
    const kind = legacy ? legacy[1] : declared;
    if (legacy && declared !== undefined && declared !== kind) return;
    if (typeof kind !== "string" || !kinds.includes(kind as Kind)) return;
    return legacyHtml(parseModel(kind as Kind, payload));
  } catch {
    return;
  }
}
