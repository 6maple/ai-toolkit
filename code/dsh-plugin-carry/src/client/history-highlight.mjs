import { useEffect } from 'react';
import styles from './workbench.module.css';

const name = styles['carry-history-match'];
const blockSelector = 'p, li, th, td, pre, h1, h2, h3, h4, h5, h6, [data-message-bubble]';
const ignored = 'button, script, style, [aria-hidden="true"], [data-code-block-banner]';

export function historySearchPattern(query) {
  const text = query.trim();
  return text ? new RegExp(text.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'), 'giu') : null;
}

function messageRanges(body, pattern) {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, doc.defaultView.NodeFilter.SHOW_TEXT);
  const ranges = [];
  let group;
  let text = '';
  let parts = [];

  function finishGroup() {
    let first = 0;
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      while (parts[first].end <= match.index) first++;
      let last = first;
      while (parts[last].end < end) last++;
      const range = doc.createRange();
      range.setStart(parts[first].node, match.index - parts[first].start);
      range.setEnd(parts[last].node, end - parts[last].start);
      ranges.push(range);
    }
    text = '';
    parts = [];
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.length || node.parentElement.closest(ignored)) continue;
    const next = node.parentElement.closest(blockSelector) ?? body;
    if (group !== next) { finishGroup(); group = next; }
    const start = text.length;
    text += node.data;
    parts.push({ node, start, end: text.length });
  }
  finishGroup();
  return ranges;
}

export function useHistoryHighlights(ref, pattern) {
  useEffect(() => {
    const area = ref.current;
    const view = area?.ownerDocument.defaultView;
    const registry = view?.CSS?.highlights;
    if (!pattern || !registry || !view.Highlight) return;
    const highlights = registry.get(name) ?? new view.Highlight();
    registry.set(name, highlights);
    let current = [];
    let frame;

    function refresh() {
      frame = undefined;
      for (const range of current) highlights.delete(range);
      // 标记浏览器的文本范围，保留宿主的 Markdown、复制和附件 DOM。
      current = [...area.querySelectorAll('[data-carry-history-body]')]
        .flatMap(body => messageRanges(body, pattern));
      for (const range of current) highlights.add(range);
    }

    const observer = new view.MutationObserver(() => {
      frame ??= view.requestAnimationFrame(refresh);
    });
    observer.observe(area, { childList: true, characterData: true, subtree: true });
    refresh();
    return () => {
      observer.disconnect();
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      for (const range of current) highlights.delete(range);
      if (highlights.size === 0 && registry.get(name) === highlights) registry.delete(name);
    };
  }, [ref, pattern]);
}
