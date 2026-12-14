/** Build a self-contained, offline acceptance page using the actual DSH client bundle.
 * Run with the project-local runtime via scripts/pnpm.ps1 preview:build.
 * No network, DSH process, or Desktop profile is touched.
 */
import { readFile, writeFile, mkdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const examples = JSON.parse(await read("test/html-examples.json"));
const resolveReactDom = createRequire(
  await realpath(new URL("node_modules/react-dom/package.json", root)),
);
const schedulerPath = join(
  dirname(resolveReactDom.resolve("scheduler")),
  "cjs/scheduler.production.js",
);
const [react, reactDom, reactClient, jsxRuntime, scheduler, bundle] = await Promise.all([
  read("node_modules/react/cjs/react.production.js"),
  read("node_modules/react-dom/cjs/react-dom.production.js"),
  read("node_modules/react-dom/cjs/react-dom-client.production.js"),
  read("node_modules/react/cjs/react-jsx-runtime.production.js"),
  readFile(schedulerPath, "utf8"),
  read("lib/client.js"),
]);
const hash = createHash("sha256").update(bundle).digest("hex");
const script = (source) => "<script>" + source.replace(/<\/script/giu, "<\\/script") + "</script>";
const json = (value) => JSON.stringify(value).replace(/</gu, "\\u003c");
const fixture = [
  ...examples,
  {
    kind: "overview",
    label: "边界样例：较多分组及长文本",
    code:
      '<dsh-carry-overview heading="较多分组 · 16 项"><dl slot="summary">' +
      Array.from(
        { length: 16 },
        (_, i) =>
          "<dt>第 " +
          (i + 1) +
          " 组</dt><dd>" +
          "此处展示可变数量、长内容及连续阅读。".repeat((i % 4) + 1) +
          "</dd>",
      ).join("") +
      "</dl></dsh-carry-overview>",
  },
  {
    kind: "answer",
    label: "边界样例：长字符串及换行",
    code:
      '<dsh-carry-answer heading="内容不会截断"><p slot="lead">较窄的容器也能阅读</p><section slot="details"><h4>长字符串</h4><p><code>' +
      "Example".repeat(20) +
      "</code><br>第二行仍然可见。</p></section></dsh-carry-answer>",
  },
  {
    kind: "notice",
    label: "连续提示 · 同一围栏",
    code:
      '<dsh-carry-notice severity="warning" heading="资料权限"><p>确认共享权限后发布。</p></dsh-carry-notice>' +
      '<dsh-carry-notice severity="info" heading="试点范围"><p>仅内部资料。</p></dsh-carry-notice>' +
      '<dsh-carry-notice severity="tip" heading="整理建议"><p>优先高频内容，检索验证后邀请成员试用，收集实际查找反馈。</p></dsh-carry-notice>' +
      '<dsh-carry-notice severity="danger" heading="停止条件"><p>发现未授权敏感资料时停止发布。</p></dsh-carry-notice>',
  },
];
const names = [
  "核心答案",
  "信息总览",
  "对象概览",
  "信息解释",
  "方案对比",
  "结果概览",
  "问题诊断",
  "注意事项",
  "行动步骤",
  "证据概览",
  "SVG 图形",
];
const boot = `
(() => {
  const examples = ${json(fixture)};
  const names = ${json(names)};
  const errors = [];
  window.addEventListener("error", e => errors.push(String(e.message || e.error)));
  window.addEventListener("unhandledrejection", e => errors.push(String(e.reason)));
  const root = ReactDOM.createRoot(document.getElementById("samples"));
  const records = examples.map((e, i) => ({
    key: i, kind: e.kind, label: e.label || names[i],
    code: e.code
  }));
  function App({ streaming = false, invalid = false }) {
    const rows = records.map(r => React.createElement("section", { key: r.key, className: "sample", id: "sample-" + r.key },
      React.createElement("h2", null, (r.key+1).toString().padStart(2, "0") + " · " + r.label),
      React.createElement(window.FenceLayer, {lang:"dsh-carry-ui",code:r.code,streaming,sessionId:"preview"},React.createElement("pre",{className:"fallback"},r.code))
    ));
    if (invalid) rows.push(React.createElement(window.FenceLayer,{key:"invalid",lang:"dsh-carry-ui",code:"<dsh-carry-answer>{broken}</dsh-carry-answer>",streaming:false,sessionId:"preview"},React.createElement("pre",{className:"fallback"},"错误输入：回退源代码")));
    return React.createElement(React.Fragment,null,...rows);
  }
  function draw(streaming = false, invalid = false) {
    ReactDOM.flushSync(() => root.render(React.createElement(App,{streaming,invalid})));
  }
  const delay = () => new Promise(resolve => setTimeout(resolve, 40));
  const frames = () => Array.from(document.querySelectorAll(".dsh-carry-content > *")).map(el=>el.shadowRoot.querySelector(".cu-frame")).filter(Boolean);
  function setWidth(w) {
    document.getElementById("samples").style.width = w === "auto" ? "" : w + "px";
  }
  async function setTheme(theme) {
    const f = frames()[0];
    if (f && f.dataset.theme !== theme) f.querySelector("button.cu-theme-toggle").click();
    await delay();
    document.documentElement.dataset.theme = theme;
  }
  function inspect(width,theme) {
    const fs=frames();
    const sample=document.getElementById("samples");
    const problems=[];
    for(const [i,f] of fs.entries()) {
      const r=f.getBoundingClientRect();
      const host=f.getRootNode().host.getBoundingClientRect();
      const body=f.querySelector(".cu-content").getBoundingClientRect();
      if(r.width>host.width+1 || r.width>sample.clientWidth+1 || f.scrollWidth>f.clientWidth+1 || body.right>r.right+1) problems.push("横向溢出: "+i+" "+f.dataset.kind+" "+r.width+"/"+host.width);
      if(Math.abs(r.width-host.width)>1) problems.push("组件未占满回复列: "+i+" "+f.dataset.kind+" "+r.width+"/"+host.width);
      if(f.dataset.theme!==theme) problems.push("主题不一致: "+i);
      if(!f.textContent.trim()) problems.push("空内容: "+i);
      if(f.dataset.kind!=="notice" && getComputedStyle(f).backgroundColor === "rgba(0, 0, 0, 0)") problems.push("缺少背景: "+i);
      const svg=f.querySelector(".cu-svg svg");
      if(f.dataset.kind==="svg") {
        const sr=svg?.getBoundingClientRect();
        const vb=svg?.viewBox.baseVal;
        if(!sr || !vb || sr.width<=0 || sr.height<=0 || Math.abs(sr.width-body.width)>1 || Math.abs(sr.height-sr.width*vb.height/vb.width)>1) problems.push("SVG 宽度或比例错误: "+i);
      }
      const btn=f.querySelector(".cu-theme-toggle");
      const first=f.querySelector(".cu-content");
      if(btn && first) {
        const br=btn.getBoundingClientRect();
        // Check actual text ranges, not the containing block, for theme-control overlap.
        const walker=document.createTreeWalker(first,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()) {
          const node=walker.currentNode;
          if(!node.textContent.trim()) continue;
          const range=document.createRange();range.selectNodeContents(node);
          if([...range.getClientRects()].some(t=>t.right>br.left && t.left<br.right && t.bottom>br.top && t.top<br.bottom)) {problems.push("文字与主题按钮重叠: "+i);break;}
        }
      }
    }
    const noticeGroup=fs.slice(13);
    const widths=noticeGroup.map(f=>f.getBoundingClientRect().width);
    const themeControls=noticeGroup.filter(f=>f.querySelector(".cu-theme-toggle")).length;
    if(widths.length!==4 || Math.max(...widths)-Math.min(...widths)>1) problems.push("连续提示宽度不一致");
    if(themeControls!==1) problems.push("连续提示主题入口数量错误");
    const fontSize=fs[0]?parseFloat(getComputedStyle(fs[0].querySelector(".cu-content")).fontSize):0;
    if(fontSize<15)problems.push("正文小于15px");
    const pair=fs[1]?.querySelector(".cu-overview > .cu-pair");
    if(pair && pair.querySelector("dt").getBoundingClientRect().bottom>pair.querySelector("dd").getBoundingClientRect().top+1)problems.push("总览标题与正文未纵向排列");
    return {width,theme,frames:fs.length,noticeWidths:widths,themeControls,fontSize,problems};
  }
  async function run() {
    draw();await delay();
    const checks=[];
    for(const theme of ["light","dark"]) {
      await setTheme(theme);
      for(const w of [280,360,560,1000]) {setWidth(w);await delay();checks.push(inspect(w,theme));}
    }
    const fs=frames();
    const structure={types:fs.slice(0,11).map(f=>f.dataset.kind),largeGroups:fs[11]?.querySelectorAll(".cu-overview > .cu-pair").length,svg:!!fs[10]?.querySelector(".cu-svg svg"),resultCount:fs[5]?.querySelectorAll(".cu-results li").length,stepsCount:fs[8]?.querySelectorAll(".cu-steps li").length};
    draw(true);await delay();
    const streamingFallback=document.querySelectorAll(".fallback").length===records.length && frames().length===0;
    draw(false,true);await delay();
    const invalidFallback=document.querySelectorAll(".fallback").length===1 && frames().length===records.length+3;
    draw();await delay();
    const selectedTheme=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
    await setTheme(selectedTheme);
    const selectedWidth=Number(new URLSearchParams(location.search).get("width"))||560;
    setWidth(selectedWidth);
    const report={bundleHash:"${hash}",checks,structure,streamingFallback,invalidFallback,errors};
    report.ok=checks.every(c=>c.frames===records.length+3&&!c.problems.length)&&structure.types.join(",")===examples.slice(0,11).map(e=>e.kind).join(",")&&structure.largeGroups===16&&structure.svg&&structure.resultCount===6&&structure.stepsCount===5&&streamingFallback&&invalidFallback&&!errors.length;
    document.getElementById("report").textContent=JSON.stringify(report,null,2);
    document.getElementById("status").textContent=report.ok?"浏览器自动检查通过":"浏览器自动检查存在问题";
    document.body.dataset.result=report.ok?"pass":"fail";
  }
  document.getElementById("width").addEventListener("change",e=>setWidth(e.target.value));
  document.getElementById("theme").addEventListener("click",()=>setTheme(frames()[0]?.dataset.theme==="light"?"dark":"light"));
  run().catch(e=>{document.getElementById("report").textContent=String(e.stack||e);document.body.dataset.result="error"});
})();
`;
const runtime = `
(() => {
  const modules = {};
  const define = (id, factory) => { const module={exports:{}}; factory(name=>{if(!(name in modules))throw Error("Missing preview module "+name);return modules[name]},module,module.exports);modules[id]=module.exports; };
  define("scheduler",(require,module,exports)=>{${scheduler}});
  define("react",(require,module,exports)=>{${react}});
  define("react-dom",(require,module,exports)=>{${reactDom}});
  define("react-dom/client",(require,module,exports)=>{${reactClient}});
  define("react/jsx-runtime",(require,module,exports)=>{${jsxRuntime}});
  window.React=modules.react;window.ReactDOM={...modules["react-dom"],...modules["react-dom/client"]};window.previewModules=modules;
})();
`;
const loader = `
window.__ModuleLoader__ = {load({factory}) {
  const modules=window.previewModules;
  const plugin=factory(id=>{if(!modules[id])throw Error("Unexpected module "+id);return modules[id]});
  plugin.apply({emit(){throw Error("Unexpected business event")},slots:{inject(name,cb){if(name!=="conversation.chat.markdown.fence")throw Error(name);return cb()},register(def,component){if(def.key!=="dsh-carry-ui")throw Error("Wrong key");window.FenceLayer=component;return ()=>{}}}});
}};
`;
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Carry UI · 实际构建验收</title>
<style>html{color-scheme:light;--bg:#f3f5f8;--ink:#172334;--muted:#536477;--line:#dce4ec}html[data-theme=dark]{color-scheme:dark;--bg:#131b25;--ink:#e8eef5;--muted:#a6b5c6;--line:#354252}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}main{padding:18px;max-width:1100px;margin:auto}h1{font-size:22px;margin:0 0 5px}p{margin:4px 0;color:var(--muted)}.toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}button,select{font:inherit;padding:5px 8px}#status{font-weight:650}#samples{max-width:100%;width:560px}.sample{margin:12px 0 15px;padding-top:6px;border-top:1px solid var(--line)}h2{font-size:13px;color:var(--muted);margin:0 0 5px}pre{font:12px/1.5 monospace;white-space:pre-wrap;overflow-wrap:anywhere}#report{max-width:100%;border:1px solid var(--line);padding:10px}</style>
</head><body><main><h1>Carry UI · 实际构建验收</h1><p>V6 精修：十种业务组件与 SVG，附容量、长文本及连续提示样例。使用真实 client.js 和 React 19.3.1，模拟 Fence Slot，无需 DSH 或网络。</p><div class="toolbar"><button id="theme">切换主题</button><label>容器宽度 <select id="width"><option value="280">280 px</option><option value="360">360 px</option><option value="560" selected>560 px</option><option value="1000">1000 px</option><option value="auto">自动</option></select></label><span id="status">检查中</span></div><div id="samples"></div><details><summary>浏览器自动检查报告</summary><pre id="report"></pre></details><p>构建 SHA-256：${hash}</p></main>${script(runtime)}${script(loader)}${script(bundle)}${script(boot)}</body></html>`;
await mkdir(new URL(".cache/acceptance/", root), { recursive: true });
await writeFile(new URL(".cache/acceptance/preview.html", root), html, "utf8");
console.log("Offline preview: .cache/acceptance/preview.html; client SHA-256 " + hash);
