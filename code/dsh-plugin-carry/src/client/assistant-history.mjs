import { createElement as h, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Input, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import styles from './workbench.module.css';
import { historySearchPattern, useHistoryHighlights } from './history-highlight.mjs';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const noSource = { getSnapshot: () => undefined, subscribe: () => () => {} };

const markdownLabels = {
  code: {
    copyLabel: '复制代码',
    copiedLabel: '已复制',
    toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消自动换行' },
  },
  footnotes: '脚注',
};

function userContent(data) {
  const text = [];
  const attachments = [];
  const extraBlocks = [];
  for (const block of data.content) {
    if (block.type === 'text') text.push(block.text);
    else if (block.type === 'image') attachments.push({ type: 'image', image: { attachment: block.attachment } });
    else if (block.type === 'file') attachments.push({ type: 'file', file: block.attachment });
    else extraBlocks.push(block);
  }
  return { text: text.join(''), attachments, extraBlocks, referenceLabels: data.referenceLabels };
}

function readRow(node, roster) {
  if (!node) return;
  const { data, kind, key } = node;
  if (kind === 'user' || kind === 'steering' || kind === 'carry-input') {
    const content = userContent(kind === 'carry-input' ? { content: [{ type: 'text', text: data.text }, ...(roster[node.id]?.content ?? [])] } : data);
    if (!content.text.trim() && !content.attachments.length && !content.extraBlocks.length) return;
    const names = content.attachments.map(part => part.type === 'file' ? part.file.name : part.image.attachment.name ?? '图片');
    return {
      key, role: 'user', time: data.time, content,
      searchText: [content.text, ...names, ...(content.referenceLabels ?? [])].join('\n'),
      facts: { sessionLabels: data.referenceLabels, skillNames: data.skillNames },
      commandId: kind === 'carry-input' ? node.id : undefined,
    };
  }
  if (kind === 'assistant-step' && data.status !== 'running') {
    const blocks = data.blocks.filter(block => block.kind === 'image' || (block.kind === 'text' && block.text.trim()));
    if (!blocks.length) return;
    const searchText = blocks.map(block => block.kind === 'text' ? block.text : block.attachment.name ?? '图片').join('\n');
    return { key, role: 'assistant', time: data.time, blocks, searchText };
  }
  if(kind==='carry-natural-reply'){
    const item=roster[data.commandId];
    const text=item?.text||item?.receipt;
    if(text?.trim())return {key,role:'assistant',time:item.updatedAt,blocks:[{kind:'text',text}],searchText:text,commandId:data.commandId};
  }
  if (kind === 'command' && (data.name === 'carry' || Object.hasOwn(roster, data.commandId))) {
    const item = roster[data.commandId];
    const text = item?.text || data.outcome?.text || item?.receipt;
    if (text?.trim()) return {
      key, role: 'assistant', time: item?.updatedAt ?? data.time,
      blocks: [{ kind: 'text', text }], searchText: text,commandId:data.commandId,
    };
  }
}

function HistoryMessage({ item, renderFactorySlot, loadImage, restore }) {
  return h('article', {
    className: [styles.archiveMessage, item.role === 'user' && styles.archiveUser].filter(Boolean).join(' '),
    'data-carry-archive-role': item.role,
  },
  h('div', { className: styles.historyMeta },
    h('strong', null, item.role === 'user' ? '你' : '助手'),
    Number.isFinite(item.time) && h('time', { dateTime: new Date(item.time).toISOString() }, dateTime.format(item.time)),
    restore && h(Button, { size: 'sm', variant: 'toolbar', onClick: restore }, '恢复到对话'),
  ),
  h('div', { className: styles.historyBody, 'data-carry-history-body': '' },
    item.role === 'user'
      ? renderFactorySlot('conversation.chat.user.content', { content: item.content, facts: item.facts, loadImage })
      : item.blocks.map((block, index) => block.kind === 'text'
        ? h(MarkdownText, { key: index, text: block.text, streaming: false, labels: markdownLabels, omitHtml: true })
        : h('div', { key: index }, renderFactorySlot('conversation.images.content', {
          images: [{ attachment: block.attachment }], loadImage, align: 'start',
        }))),
  ),
  );
}

export function AssistantHistory({ origin, roster, retainChat, display, renderFactorySlot }) {
  const [binding, setBinding] = useState(undefined);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(80);
  const [saveError, setSaveError] = useState(false);
  const cleared = useSyncExternalStore(display.subscribe, display.getSnapshot);

  useEffect(() => {
    const source = retainChat(origin);
    setBinding(source);
    return source.release;
  }, [origin, retainChat]);
  const chat = binding?.chat ?? noSource;
  const session = binding?.session ?? noSource;
  const snapshot = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const history = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const rows = useMemo(() => (snapshot?.order ?? []).flatMap(key => {
    const row = readRow(snapshot.nodes.get(key), roster);
    return row ? [row] : [];
  }), [snapshot, roster]);
  const searchPattern = useMemo(() => historySearchPattern(query), [query]);
  const matches = searchPattern ? rows.filter(row => row.searchText.search(searchPattern) !== -1) : rows;
  const historyRef = useRef(null);
  useHistoryHighlights(historyRef, searchPattern);
  const loading = !history || history.openState === 'cold' || history.openState === 'loading';
  const failed = history?.openState === 'error';
  const hasEarlier = history?.openState === 'open' && history.hasMore;
  const earlierFailed = hasEarlier && history.historyLoadStatus === 'error';
  const loadingEarlier = !!searchPattern && hasEarlier && !earlierFailed;
  const canLoad = loadingEarlier && !history.loadingOlder;
  useEffect(() => {
    if (canLoad) void session.loadHistory();
  }, [canLoad, session]);

  function restoreDisplay(id) {
    try {
      display.set([id], false);
      setSaveError(false);
    } catch { setSaveError(true); }
  }

  return h('section', { ref: historyRef, 'aria-label': 'Carry 会话历史' },
    h('div', { className: styles.archiveSearch, 'data-carry-history-search': '' },
      h(Input, {
        className: styles.archiveSearchInput,
        type: 'search', 'aria-label': '搜索会话历史', placeholder: '搜索会话历史',
        value: query, onChange: event => setQuery(event.target.value),
      }),
    ),
    loading && h('p', { className: styles.empty, role: 'status' }, '正在加载助手对话…'),
    saveError && h('p', { role: 'alert' }, '无法保存显示状态'),
    failed && h('p', { role: 'alert' }, '无法读取助手对话。'),
    !loading && !failed && h('div', { className: styles.assistantArchive },
      loadingEarlier && h('p', { className: styles.empty, role: 'status' }, '正在读取较早的会话记录…'),
      earlierFailed && h(Button, {
        size: 'sm', variant: 'outline', onClick: session.loadHistory,
      }, '重试读取较早记录'),
      !searchPattern && !earlierFailed && (matches.length > shown || hasEarlier) && h(Button, {
        size: 'sm', variant: 'outline', disabled: history.loadingOlder, onClick: async () => {
          if (hasEarlier && matches.length <= shown) await session.loadOlder();
          setShown(count => count + 80);
        },
      }, history.loadingOlder ? '正在读取…' : '查看更多早期消息'),
      !hasEarlier && matches.length === 0 && h('p', { className: styles.empty },
        searchPattern ? '没有匹配的消息。' : '没有可显示的对话消息。'),
      (searchPattern ? matches : matches.slice(-shown)).map(item => h(HistoryMessage, {
        key: item.key, item, renderFactorySlot, loadImage: binding?.loadImage,
        restore: item.commandId && cleared.has(item.commandId) ? () => restoreDisplay(item.commandId) : undefined,
      })),
    ),
  );
}
