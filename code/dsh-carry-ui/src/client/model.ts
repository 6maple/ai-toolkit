/** Validates model data before any business component is mounted. */
type Obj = Record<string, unknown>;
type Field = { label: string; value: string };
type Detail = { title: string; text: string };
type Group = { title: string; text?: string; fields?: Field[]; tone?: Tone };
export const tones = ["blue", "teal", "violet", "cyan", "rose", "slate"] as const;
type Tone = (typeof tones)[number];
const statuses = [
  "passed",
  "failed",
  "inProgress",
  "pending",
  "partial",
  "unknown",
  "blocked",
  "na",
  "notStarted",
] as const;
type Status = (typeof statuses)[number];
const severities = ["info", "tip", "warning", "danger"] as const;
type Severity = (typeof severities)[number];
type Certainty = "confirmed" | "suspected" | "unknown";
type Support = "supports" | "contradicts" | "inconclusive";
export type Model =
  | { kind: "answer"; title?: string; answer: string; conditions?: Field[]; details?: Detail[] }
  | { kind: "overview"; title: string; groups: Group[]; details?: Detail[] }
  | { kind: "profile"; name: string; description?: string; fields?: Field[]; groups?: Group[] }
  | {
      kind: "explain";
      title: string;
      definition: string;
      concepts?: Group[];
      relations?: string[];
      details?: Detail[];
      example?: string;
      boundary?: string;
    }
  | {
      kind: "compare";
      title?: string;
      options: { id: string; name: string; summary: string }[];
      criteria: { label: string; values: { optionId: string; value: string }[] }[];
      recommendation?: string;
      conditions?: string;
    }
  | {
      kind: "result";
      title: string;
      items: { name: string; status: Status; detail?: string }[];
      remaining?: string;
    }
  | {
      kind: "diagnosis";
      symptom: string;
      causes: { text: string; certainty: Certainty }[];
      impact?: string;
      direction?: string;
      details?: Detail[];
    }
  | { kind: "notice"; items: { severity: Severity; title: string; message: string }[] }
  | {
      kind: "steps";
      title: string;
      items: { action: string; goal?: string; detail?: string }[];
      conditions?: string;
    }
  | {
      kind: "evidence";
      claim: string;
      assessment: string;
      items: {
        title: string;
        finding: string;
        support: Support;
        scope?: string;
        source?: string;
        url?: string;
      }[];
      limitations?: string;
    }
  | { kind: "svg"; title?: string; markup: string; description?: string };

export const kinds = [
  "answer",
  "overview",
  "profile",
  "explain",
  "compare",
  "result",
  "diagnosis",
  "notice",
  "steps",
  "evidence",
  "svg",
] as const;
export type Kind = (typeof kinds)[number];
function object(v: unknown): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("Expected object");
  return v as Obj;
}
function str(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("Expected nonempty string");
  return v;
}
function optional(v: unknown): string | undefined {
  return v === undefined ? undefined : str(v);
}
function choice<T extends string>(v: unknown, choices: readonly T[]): T {
  if (typeof v !== "string" || !choices.includes(v as T)) throw new Error("Invalid option");
  return v as T;
}
function array<T>(v: unknown, parse: (x: unknown) => T, min = 1): T[] {
  if (!Array.isArray(v) || v.length < min) throw new Error("Invalid list");
  return v.map(parse);
}
function optArray<T>(v: unknown, parse: (x: unknown) => T): T[] | undefined {
  return v === undefined ? undefined : array(v, parse, 0);
}
function field(v: unknown): Field {
  const x = object(v);
  return { label: str(x.label), value: str(x.value) };
}
function detail(v: unknown): Detail {
  const x = object(v);
  return { title: str(x.title), text: str(x.text) };
}
function group(v: unknown): Group {
  const x = object(v);
  const text = optional(x.text);
  const fields = optArray(x.fields, field);
  if (!text && !fields?.length) throw new Error("Empty group");
  return {
    title: str(x.title),
    text,
    fields,
    // Optional decoration must never reject otherwise valid business content.
    tone:
      typeof x.tone === "string" && tones.includes(x.tone as Tone) ? (x.tone as Tone) : undefined,
  };
}
function safeUrl(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const value = str(v);
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Invalid source URL");
  return url.href;
}
/** No business count cap. The transport has a bounded input size to avoid excessive work. */
export function parseModel(kind: Kind, source: string): Model {
  if (source.length > 512_000) throw new Error("Fence payload too large");
  const x = object(JSON.parse(source));
  const details = () => optArray(x.details, detail);
  switch (kind) {
    case "answer":
      return {
        kind,
        title: optional(x.title),
        answer: str(x.answer),
        conditions: optArray(x.conditions, field),
        details: details(),
      };
    case "overview":
      return { kind, title: str(x.title), groups: array(x.groups, group), details: details() };
    case "profile": {
      const fields = optArray(x.fields, field);
      const groups = optArray(x.groups, group);
      const description = optional(x.description);
      if (!description && !fields?.length && !groups?.length) throw new Error("Empty profile");
      return { kind, name: str(x.name), description, fields, groups };
    }
    case "explain": {
      const concepts = optArray(x.concepts, group);
      const relations = optArray(x.relations, str);
      if (relations?.length && (!concepts || relations.length !== concepts.length - 1))
        throw new Error("Relation count mismatch");
      return {
        kind,
        title: str(x.title),
        definition: str(x.definition),
        concepts,
        relations,
        details: details(),
        example: optional(x.example),
        boundary: optional(x.boundary),
      };
    }
    case "compare": {
      const options = array(
        x.options,
        (v) => {
          const o = object(v);
          return { id: str(o.id), name: str(o.name), summary: str(o.summary) };
        },
        2,
      );
      const ids = new Set(options.map((o) => o.id));
      if (ids.size !== options.length) throw new Error("Duplicate option id");
      const criteria = array(x.criteria, (v) => {
        const c = object(v);
        const values = array(c.values, (y) => {
          const z = object(y);
          return { optionId: str(z.optionId), value: str(z.value) };
        });
        if (
          values.length !== ids.size ||
          new Set(values.map((y) => y.optionId)).size !== ids.size ||
          values.some((y) => !ids.has(y.optionId))
        )
          throw new Error("Incomplete comparison");
        return { label: str(c.label), values };
      });
      return {
        kind,
        title: optional(x.title),
        options,
        criteria,
        recommendation: optional(x.recommendation),
        conditions: optional(x.conditions),
      };
    }
    case "result":
      return {
        kind,
        title: str(x.title),
        items: array(x.items, (v) => {
          const i = object(v);
          return {
            name: str(i.name),
            status: choice(i.status, statuses),
            detail: optional(i.detail),
          };
        }),
        remaining: optional(x.remaining),
      };
    case "diagnosis":
      return {
        kind,
        symptom: str(x.symptom),
        causes: array(x.causes, (v) => {
          const c = object(v);
          return {
            text: str(c.text),
            certainty: choice(c.certainty, ["confirmed", "suspected", "unknown"] as const),
          };
        }),
        impact: optional(x.impact),
        direction: optional(x.direction),
        details: details(),
      };
    case "notice":
      return {
        kind,
        items: array(x.items, (v) => {
          const i = object(v);
          return {
            severity: choice(i.severity, severities),
            title: str(i.title),
            message: str(i.message),
          };
        }),
      };
    case "steps":
      return {
        kind,
        title: str(x.title),
        items: array(x.items, (v) => {
          const i = object(v);
          return { action: str(i.action), goal: optional(i.goal), detail: optional(i.detail) };
        }),
        conditions: optional(x.conditions),
      };
    case "evidence":
      return {
        kind,
        claim: str(x.claim),
        assessment: str(x.assessment),
        items: array(x.items, (v) => {
          const i = object(v);
          return {
            title: str(i.title),
            finding: str(i.finding),
            support: choice(i.support, ["supports", "contradicts", "inconclusive"] as const),
            scope: optional(i.scope),
            source: optional(i.source),
            url: safeUrl(i.url),
          };
        }),
        limitations: optional(x.limitations),
      };
    case "svg":
      return {
        kind,
        title: optional(x.title),
        markup: str(x.markup),
        description: optional(x.description),
      };
  }
}
export type { Field, Group, Detail, Status, Severity, Tone };
