import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("host exposes an on-demand bundled skill without registering system prompts", async () => {
  const host = await import("../lib/index.js");
  assert.deepEqual(host.inject, ["skills"]);
  let provider;
  host.apply({
    skills: {
      registerProvider(factory) {
        provider = factory();
        return () => {};
      },
    },
    systemPrompt: {
      section() {
        assert.fail("Presentation must not register a system prompt");
      },
    },
  });
  assert.equal(provider.name, "dsh-carry-ui-presentation");
  const candidates = await provider.list({});
  assert.equal(candidates.length, 1);
  const candidate = candidates[0];
  assert.equal(candidate.name, "carry-presentation");
  assert.equal(candidate.source, "bundled");
  assert.equal(candidate.rank, 600);
  assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
  assert.equal(candidate.resourceBase.kind, "directory");
  assert.ok(!("content" in candidate), "catalog must not contain the skill body");
  const source = await readFile(candidate.path, "utf8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(source);
  assert.ok(frontmatter);
  assert.match(frontmatter[1], /^name: carry-presentation$/mu);
  const description = /^description: (.+)$/mu.exec(frontmatter[1]);
  assert.equal(candidate.description, JSON.parse(description[1]));
  const loaded = await provider.get(candidate, {});
  assert.equal(loaded.content, frontmatter[2].trim());
  assert.deepEqual(loaded.resourceBase, candidate.resourceBase);
  assert.match(loaded.content, /^# 信息表达$/mu);
  assert.match(loaded.content, /^## 内容呈现$/mu);
  assert.match(loaded.content, /references\/organization.md/);
  assert.match(loaded.content, /references\/carry-ui.md/);
  assert.match(loaded.content, /references\/examples.md/);
  assert.doesNotMatch(loaded.content, /<dsh-carry-overview/);
  for (const path of ["carry-ui.md", "examples.md", "organization.md"]) {
    const resource = await readFile(
      new URL("../skills/carry-presentation/references/" + path, import.meta.url),
      "utf8",
    );
    assert.ok(resource.length > 0);
  }
  const indexUrl = new URL("references/carry-ui.md", pathToFileURL(candidate.path));
  const index = await readFile(indexUrl, "utf8");
  const componentLinks = [...index.matchAll(/\]\((components\/[a-z]+\.md)\)/gu)];
  assert.ok(componentLinks.length > 0);
  for (const [, link] of componentLinks) {
    assert.ok((await readFile(new URL(link, indexUrl), "utf8")).length > 0, link);
  }
  assert.equal(await provider.get({ ...candidate, name: "unknown" }, {}), undefined);
});
test("manifest and bundle metadata match the installed DSH compatibility target", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.deepEqual(manifest.dsh.client.inject, ["@deepseek-ai/dsh-client-ui-chat"]);
  assert.equal(manifest.engines.dsh, ">=0.3.0-rc.1");
  assert.equal(manifest.devDependencies.react, "19.3.1");
  assert.ok(manifest.files.includes("skills"));
  assert.equal(manifest.dependencies["@deepseek-ai/dsh-skill"], "0.3.0-rc.1");
  assert.ok(!("@deepseek-ai/dsh-system-prompt" in manifest.dependencies));
  const patch = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");
  assert.match(patch, /name: dsh-carry-ui/);
  for (const lang of ["en", "zh"]) {
    const locale = JSON.parse(
      await readFile(new URL("../locale/" + lang + ".json", import.meta.url), "utf8"),
    );
    assert.ok(locale.meta.title && locale.meta.description);
  }
});
