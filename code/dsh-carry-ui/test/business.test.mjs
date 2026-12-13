import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
    const host = await import("../lib/index.js");
    let section;
    host.apply({
      systemPrompt: {
        section(value) {
          section = value;
          return () => {};
        },
      },
    });
    const prompt = section.text({ session: { header: {} } });
    const blocks = [...prompt.matchAll(/\x60{3}dsh-carry-ui\n([\s\S]*?)\n\x60{3}/gu)].map((m) => ({
      code: m[1],
    }));
    assert.equal(blocks.length, 11);
    render(blocks);
    await pause();
    assert.deepEqual(
      content().map((f) => f?.dataset.kind),
      htmlExamples.map((e) => e.kind),
    );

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
      ].map((inner) => ({ code: "<dsh-carry-answer>" + inner + "</dsh-carry-answer>" })),
      { code: '<dsh-carry-result><ul><li data-status="maybe">bad</li></ul></dsh-carry-result>' },
      { code: '<dsh-carry-notice severity="maybe"><p>bad</p></dsh-carry-notice>' },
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
