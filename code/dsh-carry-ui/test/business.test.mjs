import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const examples = JSON.parse(
  await readFile(new URL("./business-examples.json", import.meta.url), "utf8"),
);
const htmlExamples = JSON.parse(
  await readFile(new URL("./html-examples.json", import.meta.url), "utf8"),
);
const fence = (kind, data) => JSON.stringify({ kind, ...data });
const legacy = (kind, data, close = kind) =>
  `<dsh-carry-${kind}>\n${JSON.stringify(data)}\n</dsh-carry-${close}>`;
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

test("built plugin renders all eleven types, validates inputs, and switches theme", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    pretendToBeVisual: true,
    runScripts: "outside-only",
    url: "https://carry.test/",
  });
  const globals = [
    "window",
    "document",
    "HTMLElement",
    "customElements",
    "MutationObserver",
    "CustomEvent",
    "Node",
    "Event",
    "navigator",
    "DOMParser",
  ];
  const previous = new Map(
    globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === "window" ? dom.window : dom.window[key],
    });
  let root;
  try {
    const React = await import("react");
    const ReactDOM = await import("react-dom");
    const ReactDOMClient = await import("react-dom/client");
    const jsxRuntime = await import("react/jsx-runtime");
    const bundle = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
    const modules = {
      react: React,
      "react-dom": ReactDOM,
      "react-dom/client": ReactDOMClient,
      "react/jsx-runtime": jsxRuntime,
    };
    let plugin;
    dom.window.__ModuleLoader__ = {
      load({ factory }) {
        plugin = factory((id) => {
          assert.ok(modules[id], id);
          return modules[id];
        });
      },
    };
    dom.window.eval(bundle);
    let Layer;
    plugin.apply({
      emit() {
        throw new Error("Read-only content should not emit an action");
      },
      slots: {
        inject(_name, cb) {
          return cb();
        },
        register(_def, component) {
          Layer = component;
          return () => {};
        },
      },
    });
    assert.ok(Layer);
    const mount = document.createElement("div");
    document.body.append(mount);
    root = ReactDOMClient.createRoot(mount);
    const fallback = React.createElement("pre", { "data-fallback": "" }, "raw fence");
    const render = (items) => {
      ReactDOM.flushSync(() =>
        root.render(
          React.createElement(
            React.Fragment,
            null,
            ...items.map((it, i) =>
              React.createElement(
                Layer,
                {
                  key: i,
                  lang: it.lang ?? "dsh-carry-ui",
                  code: it.code,
                  streaming: it.streaming ?? false,
                  sessionId: "business-test",
                },
                fallback,
              ),
            ),
          ),
        ),
      );
    };
    const elements = () => [...mount.querySelectorAll(".dsh-carry-content > *")];
    const content = () => elements().map((el) => el.shadowRoot?.querySelector(".cu-frame"));
    render(htmlExamples.map(({ code }) => ({ code })));
    await pause();
    const frames = content();
    assert.equal(frames.length, 11);
    assert.deepEqual(
      frames.map((f) => f?.dataset.kind),
      examples.map((e) => e.kind),
    );
    for (const frame of frames) {
      assert.ok(frame);
      assert.ok(frame.querySelector(".cu-theme-toggle"));
      assert.ok(frame.textContent.trim());
      assert.equal(frame.querySelector("script"), null);
      assert.ok(frame.getRootNode().querySelector("style").textContent.includes("--carry-paper"));
    }
    assert.equal(frames[1].querySelectorAll(".cu-overview > .cu-pair").length, 3);
    assert.equal(frames[1].querySelectorAll(".cu-overview-group").length, 3);
    assert.equal(frames[1].querySelectorAll(".cu-overview-group ul li").length, 3);
    assert.equal(frames[1].querySelectorAll(".cu-overview-group dl .cu-pair").length, 2);
    assert.equal(frames[5].querySelectorAll(".cu-count-label").length, 4);
    assert.equal(frames[4].querySelectorAll(".cu-criteria .cu-pair").length, 5);
    assert.equal(frames[5].querySelectorAll(".cu-results li").length, 6);
    assert.deepEqual(
      [...frames[5].querySelectorAll(".cu-count strong")].map((x) => x.textContent),
      ["3", "1", "1", "1"],
    );
    assert.equal(frames[7].querySelectorAll(".cu-notice").length, 1);
    assert.equal(frames[8].querySelectorAll(".cu-steps li").length, 5);
    assert.equal(frames[9].querySelectorAll(".cu-evidence > li").length, 2);
    assert.equal(frames[10].querySelector(".cu-svg svg").getAttribute("viewBox"), "0 0 340 220");
    assert.equal(frames[10].querySelector(".cu-svg").style.width, "");
    assert.equal(elements()[0].localName, "dsh-carry-answer");
    assert.ok(frames[0].querySelector("strong"));
    assert.ok(frames[2].querySelector("code"));
    assert.equal(frames[5].textContent.match(/全文检索/g).length, 1);
    const initialTheme = frames[0].dataset.theme;
    frames[0].querySelector(".cu-theme-toggle").click();
    await pause();
    assert.ok(frames.every((f) => f.dataset.theme !== initialTheme));
    frames[0].querySelector(".cu-theme-toggle").click();
    await pause();
    assert.ok(frames.every((f) => f.dataset.theme === initialTheme));

    // Replay the actual failure patterns using synthetic data; no private conversation content stored.
    render([
      {
        code: legacy("overview", {
          title: "Project",
          groups: [{ title: "Scope", text: "Content", tone: "amber" }],
        }),
      },
      {
        code: legacy(
          "result",
          { title: "Result", items: [{ name: "Check", status: "passed" }] },
          "ui",
        ),
      },
      {
        code: legacy(
          "notice",
          { items: [{ severity: "warning", title: "Limit", message: "Check permission" }] },
          "ui",
        ),
      },
      {
        code: fence("overview", {
          title: "Palette",
          groups: [
            { title: "A", text: "One", tone: null },
            { title: "B", text: "Two", tone: "invalid" },
          ],
        }),
      },
    ]);
    await pause();
    assert.deepEqual(
      content().map((f) => f?.dataset.kind),
      ["overview", "result", "notice", "overview"],
    );
    assert.ok(content()[0].textContent.includes("Content"));
    assert.equal(content()[3].querySelectorAll(".cu-overview > .cu-pair").length, 2);
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);

    // Every historical fixture still works; canonical examples come from the host's real prompt.
    render(examples.map(({ kind, data }) => ({ code: legacy(kind, data) })));
    await pause();
    assert.equal(content().length, 14);
    const notices = content().filter((f) => f.dataset.kind === "notice");
    assert.equal(notices.length, 4);
    assert.equal(notices.filter((f) => f.querySelector(".cu-theme-toggle")).length, 1);
    const themeBefore = notices[0].dataset.theme;
    notices[0].querySelector(".cu-theme-toggle").click();
    await pause();
    assert.ok(content().every((f) => f.dataset.theme !== themeBefore));
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);
    const indexUrl = new URL(
      "../skills/carry-presentation/references/carry-ui.md",
      import.meta.url,
    );
    const index = await readFile(indexUrl, "utf8");
    const links = [...index.matchAll(/\]\((components\/[a-z]+\.md)\)/gu)].map((m) => m[1]);
    const docNames = [...htmlExamples.map((e) => e.kind), "tag", "item", "collapsible"];
    assert.deepEqual(
      links,
      docNames.map((name) => "components/" + name + ".md"),
    );
    assert.deepEqual(
      (await readdir(new URL("components/", indexUrl))).sort(),
      docNames.map((name) => name + ".md").sort(),
    );
    assert.doesNotMatch(index, /\x60{3}dsh-carry-ui/u);
    const blocks = [];
    for (const [i, link] of links.entries()) {
      const page = await readFile(new URL(link, indexUrl), "utf8");
      assert.match(page, /^# /u);
      assert.match(page, /^## 用法$/mu);
      assert.match(page, /^## API$/mu);
      const samples = [...page.matchAll(/\x60{3}dsh-carry-ui\r?\n([\s\S]*?)\r?\n\x60{3}/gu)];
      assert.ok(samples.length > 0, link);
      assert.equal(
        page.split("\n").filter((line) => line.trim() === "```dsh-carry-ui").length,
        samples.length,
        link,
      );
      const name = docNames[i];
      for (const [sampleIndex, m] of samples.entries()) {
        const kind = { tag: "profile", item: "overview", collapsible: "answer" }[name] ?? name;
        blocks.push({ code: m[1], name, sampleIndex, kind });
      }
    }
    render(blocks);
    await pause();
    const docFrames = content();
    assert.deepEqual(
      docFrames.map((f) => f?.dataset.kind),
      blocks.map((b) => b.kind),
    );
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);
    const docFrame = (name, sampleIndex = 0) =>
      docFrames[blocks.findIndex((b) => b.name === name && b.sampleIndex === sampleIndex)];
    assert.equal(docFrame("tag").querySelectorAll("dsh-carry-tag").length, 4);
    assert.equal(docFrame("tag", 1).querySelectorAll("dsh-carry-tag").length, 6);
    assert.equal(docFrame("item").querySelectorAll("dsh-carry-item").length, 2);
    assert.equal(docFrame("collapsible").querySelector("details").open, false);
    assert.equal(docFrame("collapsible", 1).querySelector("details").open, true);
    assert.equal(docFrame("compare", 1).querySelectorAll(".cu-candidate").length, 4);

    // The primitives compose inside every text component, including a native disclosure.
    const kinds = htmlExamples.map((e) => e.kind).filter((kind) => kind !== "svg");
    const primitiveBody =
      '<p>类型：<dsh-carry-tag>React 19</dsh-carry-tag><dsh-carry-tag variant="outline">TypeScript</dsh-carry-tag><dsh-carry-tag variant="info">信息</dsh-carry-tag><dsh-carry-tag variant="success">通过</dsh-carry-tag><dsh-carry-tag variant="warning">待确认</dsh-carry-tag><dsh-carry-tag variant="danger">失败</dsh-carry-tag></p><dsh-carry-item><h4>工作内容</h4><p>独立条目</p><dsh-carry-tag>作者</dsh-carry-tag></dsh-carry-item><dsh-carry-item><p>第二项</p><details><summary>补充日志</summary><pre>trace log</pre></details><details open><summary>展开细节</summary><p>可见内容</p></details></dsh-carry-item>';
    render(
      kinds.map((kind) => ({
        code: "<dsh-carry-" + kind + ">" + primitiveBody + "</dsh-carry-" + kind + ">",
      })),
    );
    await pause();
    assert.equal(content().length, kinds.length);
    for (const frame of content()) {
      assert.equal(frame.querySelectorAll("dsh-carry-tag").length, 7);
      assert.equal(frame.querySelectorAll("dsh-carry-item").length, 2);
      const disclosures = frame.querySelectorAll("details");
      assert.equal(disclosures[0].open, false);
      assert.equal(disclosures[1].open, true);
      assert.ok(disclosures[0].textContent.includes("trace log"));
      disclosures[0].querySelector("summary").click();
      assert.equal(disclosures[0].open, true);
      disclosures[0].querySelector("summary").click();
      assert.equal(disclosures[0].open, false);
    }
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);

    // No fixed business count cap; updates must preserve all supplied records.
    const large = {
      title: "Flexible count",
      groups: Array.from({ length: 65 }, (_, i) => ({ title: `Group ${i + 1}`, text: "content" })),
    };
    render([{ code: fence("overview", large) }]);
    await pause();
    assert.equal(content()[0].querySelectorAll(".cu-overview > .cu-pair").length, 65);
    render([
      { code: fence("overview", { title: "Small", groups: [{ title: "Only", text: "one" }] }) },
    ]);
    await pause();
    assert.equal(content()[0].querySelectorAll(".cu-overview > .cu-pair").length, 1);

    render([
      {
        code: '<dsh-carry-overview heading="分组"><section slot="summary"><h4>内容</h4><ul><li>一</li><li>二</li></ul></section></dsh-carry-overview>',
      },
    ]);
    await pause();
    assert.equal(content()[0].querySelectorAll(".cu-overview-group li").length, 2);
    render([{ code: htmlExamples[0].code + htmlExamples[7].code }]);
    await pause();
    assert.deepEqual(
      content().map((f) => f.dataset.kind),
      ["answer", "notice"],
    );
    render([
      {
        code: '<dsh-carry-profile heading="Rich"><p><strong>重点</strong> <a href="https://example.com/">来源</a></p><ul><li><code>abc</code></li></ul></dsh-carry-profile>',
      },
    ]);
    await pause();
    assert.equal(content()[0].querySelector("strong").textContent, "重点");
    assert.equal(content()[0].querySelector("a").rel, "noopener noreferrer");
    assert.equal(content()[0].querySelector("code").textContent, "abc");
    const safeText = '<img src=x onerror="window.injected=true"> & <script>not code</script>';
    render([{ code: fence("answer", { answer: safeText }) }]);
    await pause();
    assert.equal(content()[0].querySelector(".cu-answer").textContent, safeText);
    assert.equal(content()[0].querySelector("img,script"), null);
    assert.equal(dom.window.injected, undefined);

    // Optional business roles must not become mandatory forms. Exercise
    // safe variations from engineering, everyday life, study and other tasks.
    const flexible = JSON.parse(
      await readFile(new URL("./flexible-html-examples.json", import.meta.url), "utf8"),
    );
    render(flexible.map(({ code }) => ({ code })));
    await pause();
    const flexibleFrames = content();
    assert.equal(flexibleFrames.length, flexible.length);
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);
    for (const [i, example] of flexible.entries()) {
      const frame = flexibleFrames[i];
      assert.ok(frame?.textContent.includes(example.marker), example.id);
      const source = document.createElement("template");
      source.innerHTML = example.code;
      const walker = document.createTreeWalker(source.content, dom.window.NodeFilter.SHOW_TEXT);
      let offset = 0;
      let leaf;
      while ((leaf = walker.nextNode())) {
        const value = leaf.textContent.trim();
        if (!value) continue;
        const pos = frame.textContent.indexOf(value, offset);
        assert.ok(pos >= offset, example.id + ": source text lost or reordered");
        offset = pos + value.length;
      }
    }
    const flexibleFrame = (id) => flexibleFrames[flexible.findIndex((item) => item.id === id)];
    assert.equal(flexibleFrame("result-partial-marking").querySelectorAll(".cu-state").length, 3);
    assert.ok(
      flexibleFrame("result-partial-marking").textContent.includes("已标记状态的顶层事项 · 2 项"),
    );
    assert.equal(
      flexibleFrame("diagnosis-mixed").querySelectorAll('[data-carry-relation="confirmed"]').length,
      1,
    );
    assert.equal(
      flexibleFrame("diagnosis-mixed").querySelectorAll('[data-carry-relation="suspected"]').length,
      1,
    );
    assert.equal(
      flexibleFrame("diagnosis-no-invented-edge").querySelectorAll("[data-carry-relation]").length,
      0,
    );
    assert.ok(flexibleFrame("evidence-multi-claim").textContent.includes("支持主张"));
    assert.ok(flexibleFrame("evidence-legacy").textContent.includes("支持判断"));
    assert.equal(
      flexibleFrame("compare-row-candidates").querySelectorAll(".cu-recommended").length,
      1,
    );
    assert.equal(
      flexibleFrame("overview-long-highlight").querySelectorAll(".cu-short-highlight").length,
      1,
    );

    // Local SVG references are isolated per graphic. Remote resources and active SVG are rejected.
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="var(--carry-blue)"/></linearGradient></defs><rect width="40" height="40" fill="url(#g)"/></svg>';
    render([{ code: fence("svg", { markup: svg }) }, { code: fence("svg", { markup: svg }) }]);
    await pause();
    const drawings = content().map((f) => f.querySelector(".cu-svg svg"));
    const ids = drawings.map((s) => s.querySelector("linearGradient").id);
    assert.notEqual(ids[0], ids[1]);
    assert.ok(
      drawings.every((s, i) => s.querySelector("rect").getAttribute("fill") === `url(#${ids[i]})`),
    );

    const svgWrap = (inner) =>
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">' + inner + "</svg>";
    // The expression-method examples also use the real production HTML interface.
    const cases = await readFile(
      new URL("../skills/carry-presentation/references/examples.md", import.meta.url),
      "utf8",
    );
    const caseBlocks = [...cases.matchAll(/\x60{3}dsh-carry-ui\n([\s\S]*?)\n\x60{3}/gu)].map(
      (m) => ({ code: m[1] }),
    );
    assert.equal(caseBlocks.length, 1);
    render(caseBlocks);
    await pause();
    assert.deepEqual(
      content().map((f) => f.dataset.kind),
      ["result", "diagnosis", "notice"],
    );
    assert.equal(content()[0].querySelectorAll(".cu-results > li").length, 6);
    assert.equal(mount.querySelectorAll("[data-fallback]").length, 0);
    const invalid = [
      ...[
        "<script>alert(1)</script>",
        "<img src=x>",
        '<iframe src="https://example.com/"></iframe>',
        '<p onclick="alert(1)">bad</p>',
        '<p style="color:red">bad</p>',
        '<a href="javascript:alert(1)">bad</a>',
        "<dsh-carry-unknown>bad</dsh-carry-unknown>",
        "<template><p>bad</p></template>",
        '<dsh-carry-tag variant="invalid">bad</dsh-carry-tag>',
        '<dsh-carry-tag onclick="alert(1)">bad</dsh-carry-tag>',
        "<dsh-carry-tag><script>alert(1)</script></dsh-carry-tag>",
        "<dsh-carry-tag> </dsh-carry-tag>",
        "<dsh-carry-item><img src=x></dsh-carry-item>",
        "<dsh-carry-item></dsh-carry-item>",
        "<details><p>missing summary</p></details>",
        "<details><summary>one</summary><summary>two</summary></details>",
        "<summary>outside details</summary>",
        '<details ontoggle="alert(1)"><summary>bad</summary><p>log</p></details>',
      ].map((inner) => ({ code: "<dsh-carry-answer>" + inner + "</dsh-carry-answer>" })),
      {
        code: '<dsh-carry-compare><table><tr><td onclick="alert(1)">bad</td></tr></table></dsh-carry-compare>',
      },
      {
        code: '<dsh-carry-compare><table><tr><td colspan="999999">bad</td></tr></table></dsh-carry-compare>',
      },
      { code: '<dsh-carry-result><ul><li data-status="maybe">bad</li></ul></dsh-carry-result>' },
      { code: '<dsh-carry-notice severity="maybe"><p>bad</p></dsh-carry-notice>' },
      { code: "<dsh-carry-tag>root tag</dsh-carry-tag>" },
      { code: "<dsh-carry-item>root item</dsh-carry-item>" },
      { code: fence("answer", { answer: "Streaming" }), streaming: true },
      { code: fence("answer", { answer: "Wrong language" }), lang: "text" },
      { code: "<dsh-carry-answer>{bad json}</dsh-carry-answer>" },
      { code: fence("answer", { answer: 4 }) },
      { code: fence("overview", { title: "empty", groups: [] }) },
      { code: fence("overview", { title: "bad group", groups: [{ title: "empty" }] }) },
      {
        code: fence("compare", {
          options: [
            { id: "a", name: "A", summary: "A" },
            { id: "b", name: "B", summary: "B" },
          ],
          criteria: [{ label: "missing B", values: [{ optionId: "a", value: "only A" }] }],
        }),
      },
      { code: fence("result", { title: "invalid", items: [{ name: "x", status: "maybe" }] }) },
      {
        code: fence("evidence", {
          claim: "x",
          assessment: "x",
          items: [{ title: "x", finding: "x", support: "supports", url: "javascript:alert(1)" }],
        }),
      },
      {
        code: fence("explain", {
          title: "x",
          definition: "x",
          concepts: [{ title: "a", text: "x" }],
          relations: ["extra"],
        }),
      },
      ...[
        "<script>alert(1)</script>",
        "<foreignObject/>",
        '<image href="https://example.com/a.png"/>',
        '<rect onclick="alert(1)"/>',
        '<rect style="fill:red"/>',
        '<rect fill="url(https://example.com/a)"/>',
        '<rect fill="url(#missing)"/>',
        '<a href="https://example.com/"><text>x</text></a>',
        '<rect fill="var(--external)"/>',
      ].map((inner) => ({ code: fence("svg", { markup: svgWrap(inner) }) })),
      {
        code: fence("svg", {
          markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0"/>',
        }),
      },
      {
        code: fence("svg", {
          markup: '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>',
        }),
      },
      { code: fence("unknown", { title: "x" }) },
      { code: legacy("answer", { answer: "x" }, "notice") },
      { code: legacy("answer", { kind: "notice", answer: "x" }) },
      { code: '{"answer":"missing kind"}' },
      { code: "<dsh-carry-probe>旧测试围栏</dsh-carry-probe>" },
      { code: fence("answer", { answer: "a" }) + fence("answer", { answer: "b" }) },
    ];
    render(invalid);
    await pause();
    assert.equal(content().length, 0);
    assert.equal(mount.querySelectorAll("[data-fallback]").length, invalid.length);
    assert.equal(mount.querySelector("svg,script,img,iframe"), null);

    // Detach and reconnect the adapter after React unmounts its inner root.
    render([{ code: fence("answer", { answer: "Reconnect" }) }]);
    await pause();
    const element = elements()[0];
    ReactDOM.flushSync(() => root.render(null));
    await pause();
    assert.equal(element.shadowRoot.querySelector(".cu-frame"), null);
    document.body.append(element);
    await pause();
    assert.equal(element.shadowRoot.querySelector(".cu-answer").textContent, "Reconnect");
    element.remove();
    await pause();
  } finally {
    if (root) {
      root.unmount();
      await pause();
    }
    dom.window.close();
    for (const [key, value] of previous) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
