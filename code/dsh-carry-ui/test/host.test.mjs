import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("host registers automatic model guidance through the native prompt service", async () => {
  const host = await import("../lib/index.js");
  assert.deepEqual(host.inject, ["systemPrompt"]);
  let section;
  host.apply({
    systemPrompt: {
      section(value) {
        section = value;
        return () => {};
      },
    },
  });
  assert.equal(section.name, "carry-ui-presentation");
  assert.equal(section.interpolate, false);
  const prompt = section.text({ session: { header: {} } });
  assert.match(prompt, /按信息类型组织/);
  assert.match(prompt, /使用下列对应组件/);
  assert.match(prompt, /先用 overview/);
  assert.doesNotMatch(prompt, /明显降低阅读成本/);
  for (const name of [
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
  ])
    assert.ok(prompt.includes("- " + name + "："), name);
  assert.ok(prompt.includes("<dsh-carry-overview"));
  assert.ok(prompt.includes("不使用 JSON"));
  assert.doesNotMatch(prompt, /"kind":/);
  assert.equal(section.text({ session: { header: { parentSession: "parent" } } }), "");
});
test("manifest and bundle metadata match the installed DSH compatibility target", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.deepEqual(manifest.dsh.client.inject, ["@deepseek-ai/dsh-client-ui-chat"]);
  assert.equal(manifest.engines.dsh, ">=0.3.0-rc.1");
  assert.equal(manifest.devDependencies.react, "19.3.1");
  const patch = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");
  assert.match(patch, /name: dsh-carry-ui/);
  for (const lang of ["en", "zh"]) {
    const locale = JSON.parse(
      await readFile(new URL("../locale/" + lang + ".json", import.meta.url), "utf8"),
    );
    assert.ok(locale.meta.title && locale.meta.description);
  }
});
