import type { TemplateResult } from './actions';

export type GeminiTheme = 'dark' | 'light';

const EDITOR_SELECTORS = [
  'rich-textarea .ql-editor[contenteditable="true"]',
  'div.ql-editor[contenteditable="true"]',
  '[role="textbox"][contenteditable="true"]',
];

const SEND_BUTTON_SELECTORS = [
  'button.send-button',
  'button[aria-label*="Send"]',
  'button[aria-label*="发送"]',
  'button[data-test-id="send-button"]',
  '.send-button-container button',
];

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function findPromptEditorRaw(): HTMLElement | null {
  for (const selector of EDITOR_SELECTORS) {
    const el = document.querySelector(selector);
    if (el instanceof HTMLElement && document.contains(el)) return el;
  }
  return null;
}

export function findPromptEditor(): HTMLElement | null {
  for (const selector of EDITOR_SELECTORS) {
    const el = document.querySelector(selector);
    if (isElementVisible(el)) return el;
  }
  return null;
}

export function findRichTextareaHost(editor?: HTMLElement | null): HTMLElement | null {
  const target = editor ?? findPromptEditorRaw();
  if (!target) return null;
  const host = target.closest('rich-textarea');
  return host instanceof HTMLElement ? host : null;
}

const HIDDEN_STYLE_PROPS: ReadonlyArray<[string, string]> = [
  ['position', 'absolute'],
  ['opacity', '0'],
  ['pointer-events', 'none'],
  ['width', '1px'],
  ['height', '1px'],
  ['min-height', '0'],
  ['max-height', '1px'],
  ['overflow', 'hidden'],
  ['margin', '0'],
  ['padding', '0'],
  ['clip-path', 'inset(50%)'],
];

const hiddenStyleObservers = new WeakMap<HTMLElement, MutationObserver>();

function applyHiddenInlineStyle(host: HTMLElement): void {
  for (const [prop, value] of HIDDEN_STYLE_PROPS) {
    if (
      host.style.getPropertyValue(prop) !== value ||
      host.style.getPropertyPriority(prop) !== 'important'
    ) {
      host.style.setProperty(prop, value, 'important');
    }
  }
}

function clearHiddenInlineStyle(host: HTMLElement): void {
  for (const [prop] of HIDDEN_STYLE_PROPS) {
    host.style.removeProperty(prop);
  }
}

export function setRichTextareaHidden(host: HTMLElement, hidden: boolean): void {
  if (hidden) {
    host.dataset.gpbOverlayHidden = 'true';
    applyHiddenInlineStyle(host);
    if (!hiddenStyleObservers.has(host)) {
      const obs = new MutationObserver(() => {
        if (host.dataset.gpbOverlayHidden === 'true') {
          applyHiddenInlineStyle(host);
        }
      });
      obs.observe(host, { attributes: true, attributeFilter: ['style'] });
      hiddenStyleObservers.set(host, obs);
    }
  } else {
    delete host.dataset.gpbOverlayHidden;
    const obs = hiddenStyleObservers.get(host);
    if (obs) {
      obs.disconnect();
      hiddenStyleObservers.delete(host);
    }
    clearHiddenInlineStyle(host);
  }
}

function hasVisibleBackground(style: CSSStyleDeclaration): boolean {
  const bg = style.backgroundColor;
  if (!bg || bg === 'transparent') return false;
  const rgba = bg.match(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\s*\)/);
  if (rgba && Number.parseFloat(rgba[1]!) === 0) return false;
  return true;
}

function isRoundedPillElement(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 240 || rect.height < 36 || rect.height > 360) return false;
  if (rect.width > window.innerWidth * 0.98) return false;

  const style = window.getComputedStyle(el);
  const radius = Number.parseFloat(style.borderTopLeftRadius || '0');
  if (!Number.isFinite(radius) || radius < 16) return false;

  const borderWidth = Number.parseFloat(style.borderTopWidth || '0');
  return hasVisibleBackground(style) || borderWidth > 0 || style.boxShadow !== 'none';
}

function stepOutOfHorizontalRow(el: HTMLElement): HTMLElement {
  let current = el;
  for (let i = 0; i < 4; i++) {
    const parent = current.parentElement;
    if (!parent || parent === document.body || parent.tagName === 'MAIN') break;
    const pStyle = window.getComputedStyle(parent);
    const isRowFlex =
      (pStyle.display === 'flex' || pStyle.display === 'inline-flex') &&
      (pStyle.flexDirection === 'row' || pStyle.flexDirection === 'row-reverse');
    if (!isRowFlex) break;
    const pRect = parent.getBoundingClientRect();
    if (pRect.height > 380) break;
    current = parent;
  }
  return current;
}

/**
 * Finds the outer rounded input pill container so our shortcut bar mounts
 * OUTSIDE and directly BELOW the pill (above the disclaimer text).
 */
export function findBarMountAnchor(): HTMLElement | null {
  const editor = findPromptEditor() ?? findPromptEditorRaw();
  if (!editor) return null;

  // 1. Walk up from the editor to find the outermost visible rounded pill
  let outermostPill: HTMLElement | null = null;
  let cursor: HTMLElement | null = editor.parentElement;
  for (let depth = 0; depth < 14 && cursor; depth++) {
    if (cursor === document.body || cursor.tagName === 'MAIN') break;
    if (isRoundedPillElement(cursor)) {
      outermostPill = cursor;
    }
    cursor = cursor.parentElement;
  }

  if (outermostPill) {
    return stepOutOfHorizontalRow(outermostPill);
  }

  // 2. Fallback to Gemini's known outer input component wrappers
  const fallback =
    editor.closest('input-area-v2') ??
    editor.closest('fieldset') ??
    document.querySelector('input-area-v2');
  if (isElementVisible(fallback)) {
    return stepOutOfHorizontalRow(fallback);
  }

  return null;
}

export function syncHostWidthWithAnchor(
  shadowHost: HTMLElement,
  anchor: HTMLElement,
): void {
  shadowHost.style.display = 'block';
  shadowHost.style.width = '100%';
  shadowHost.style.boxSizing = 'border-box';

  const anchorStyle = window.getComputedStyle(anchor);
  if (anchorStyle.maxWidth && anchorStyle.maxWidth !== 'none') {
    shadowHost.style.maxWidth = anchorStyle.maxWidth;
    shadowHost.style.marginLeft = 'auto';
    shadowHost.style.marginRight = 'auto';
  }
}

export function findSendButton(): HTMLButtonElement | null {
  for (const selector of SEND_BUTTON_SELECTORS) {
    const candidates = document.querySelectorAll(selector);
    for (const candidate of candidates) {
      if (candidate instanceof HTMLButtonElement && isElementVisible(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function isStopGeneratingButton(btn: Element | null): boolean {
  if (!(btn instanceof HTMLElement)) return false;
  const label = (
    btn.getAttribute('aria-label') ||
    btn.getAttribute('mattooltip') ||
    btn.textContent ||
    ''
  ).toLowerCase();
  if (label.includes('stop') || label.includes('停止')) return true;
  if (btn.classList.contains('stop') || btn.classList.contains('stop-button')) {
    return true;
  }
  const iconText = (btn.querySelector('mat-icon')?.textContent || '').toLowerCase();
  return iconText.includes('stop');
}

export function isSendButtonDisabled(btn: HTMLButtonElement | null): boolean {
  if (!btn) return true;
  return btn.disabled || btn.getAttribute('aria-disabled') === 'true';
}

export function isAutocompleteMenuOpen(): boolean {
  const candidates = document.querySelectorAll(
    '[role="listbox"], .cdk-overlay-pane [role="menu"], .cdk-overlay-pane [role="option"], .mention-menu',
  );
  for (const el of candidates) {
    if (isElementVisible(el)) return true;
  }
  return false;
}

export function hasEditorAttachments(): boolean {
  const anchor = findBarMountAnchor();
  if (!anchor) return false;
  const preview = anchor.querySelector(
    'uploader-file-preview, [data-test-id*="file-preview"], .file-preview, .attachment-chip',
  );
  return isElementVisible(preview);
}

export function readEditorText(editor: HTMLElement): string {
  if (editor.classList.contains('ql-blank')) {
    return '';
  }

  const paragraphs = editor.querySelectorAll(':scope > p');
  if (paragraphs.length > 0) {
    const lines = Array.from(paragraphs).map((p) => {
      const text = p.textContent ?? '';
      return text === '\n' ? '' : text;
    });
    const joined = lines.join('\n');
    return joined.replace(/\u200B/g, '');
  }

  return (editor.innerText || editor.textContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u200B/g, '')
    .replace(/\n$/, '');
}

function isChipNode(node: Node): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (node.getAttribute('contenteditable') === 'false') return true;
  const tag = node.tagName.toLowerCase();
  if (tag === 'p' || tag === 'br' || tag === 'div' || tag === 'span') {
    const cls = node.className || '';
    if (typeof cls === 'string' && /mention|chip|extension|blot/i.test(cls)) {
      return true;
    }
    return false;
  }
  return true;
}

export function hasStructuredChips(editor: HTMLElement): boolean {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode();
  while (current) {
    if (isChipNode(current)) return true;
    current = walker.nextNode();
  }
  return false;
}

function dispatchTextInput(editor: HTMLElement, text: string): boolean {
  editor.focus();

  // Primary path: execCommand('insertText') preserves native Ctrl+Z undo stack
  // and triggers Quill / Angular change listeners.
  try {
    if (typeof document.execCommand === 'function') {
      const ok = document.execCommand('insertText', false, text);
      if (ok) return true;
    }
  } catch {
    // Fall through to paste / range fallback
  }

  // Fallback 1: synthetic ClipboardEvent('paste') matches Quill's paste pipeline
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertFromPaste',
        data: text,
      }),
    );
    return true;
  } catch {
    // Fall through to direct Range insertion
  }

  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const textNode = document.createTextNode(text);
  range.insertNode(textNode);
  range.setStartAfter(textNode);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  editor.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }),
  );
  return true;
}

function setCollapsedCaret(node: Node, offset: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Inserts text at the beginning of the editor, stepping past any leading
 * structured `@connector` chip nodes so existing chips are preserved.
 */
export function prependTextToEditor(editor: HTMLElement, prefix: string): boolean {
  if (!prefix) return false;
  editor.focus();

  const firstParagraph = editor.querySelector(':scope > p') ?? editor;
  let targetIndex = 0;
  const children = firstParagraph.childNodes;
  while (targetIndex < children.length && isChipNode(children[targetIndex]!)) {
    targetIndex++;
  }

  setCollapsedCaret(firstParagraph, targetIndex);
  return dispatchTextInput(editor, prefix);
}

/**
 * Appends text at the very end of the editor without touching earlier chips.
 */
export function appendTextToEditor(editor: HTMLElement, suffix: string): boolean {
  if (!suffix) return false;
  editor.focus();

  const paragraphs = editor.querySelectorAll(':scope > p');
  const container =
    paragraphs.length > 0 ? paragraphs[paragraphs.length - 1]! : editor;
  setCollapsedCaret(container, container.childNodes.length);
  return dispatchTextInput(editor, suffix);
}

/**
 * Replaces editor contents with a full text value (preserving undo via insertText).
 */
export function replaceEditorText(editor: HTMLElement, nextText: string): boolean {
  editor.focus();
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return dispatchTextInput(editor, nextText);
}

/**
 * Applies a template result safely: if the editor contains structured chips
 * and the template is a single `{{input}}` wrap, inserts prefix/suffix at the
 * boundaries so chips are not destroyed.
 */
export function applyTemplateToEditor(
  editor: HTMLElement,
  result: TemplateResult,
): boolean {
  if (result.singleWrap && hasStructuredChips(editor)) {
    let ok = true;
    if (result.singleWrap.prefix) {
      ok = prependTextToEditor(editor, result.singleWrap.prefix) && ok;
    }
    if (result.singleWrap.suffix) {
      ok = appendTextToEditor(editor, result.singleWrap.suffix) && ok;
    }
    return ok;
  }

  return replaceEditorText(editor, result.nextText);
}

export function waitForSendReadyAndClick(
  onBeforeBypassClick: () => void,
  options: {
    minDelayMs?: number;
    timeoutMs?: number;
    onAbort?: () => void;
  } = {},
): void {
  const { minDelayMs = 0, timeoutMs = 350, onAbort } = options;
  const start = performance.now();

  const step = () => {
    const elapsed = performance.now() - start;
    const btn = findSendButton();

    if (
      elapsed >= minDelayMs &&
      btn &&
      !isSendButtonDisabled(btn) &&
      !isStopGeneratingButton(btn)
    ) {
      onBeforeBypassClick();
      btn.click();
      return;
    }

    if (elapsed >= timeoutMs) {
      if (btn && !isStopGeneratingButton(btn)) {
        onBeforeBypassClick();
        btn.click();
      } else {
        onAbort?.();
      }
      return;
    }

    window.requestAnimationFrame(step);
  };

  window.requestAnimationFrame(step);
}

export function detectGeminiTheme(): GeminiTheme {
  const body = document.body;
  const html = document.documentElement;

  if (
    body?.classList.contains('dark-theme') ||
    html?.classList.contains('dark-theme') ||
    html?.getAttribute('data-theme') === 'dark' ||
    body?.getAttribute('data-theme') === 'dark'
  ) {
    return 'dark';
  }

  if (
    body?.classList.contains('light-theme') ||
    html?.classList.contains('light-theme') ||
    html?.getAttribute('data-theme') === 'light' ||
    body?.getAttribute('data-theme') === 'light'
  ) {
    return 'light';
  }

  const bg = body ? window.getComputedStyle(body).backgroundColor : '';
  const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (match) {
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance < 0.5 ? 'dark' : 'light';
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function dispatchFilesToInput(input: HTMLInputElement, files: File[]): boolean {
  if (files.length === 0) return false;
  try {
    const dt = new DataTransfer();
    for (const file of files) {
      dt.items.add(file);
    }
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Forwards pasted or dropped files into Gemini's permanent hidden file inputs
 * (`input.hidden-file-input`), routing images/videos to the media input and
 * documents/code to the general file input.
 */
export function forwardFilesToGemini(fileList: FileList | File[]): boolean {
  const files = Array.from(fileList);
  if (files.length === 0) return false;

  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input.hidden-file-input, input[type="file"]'),
  );
  if (inputs.length === 0) return false;

  const mediaInput =
    inputs.find((el) => (el.accept || '').toLowerCase().includes('image')) ?? inputs[0]!;
  const docInput =
    inputs.find((el) => !(el.accept || '').toLowerCase().includes('image/*')) ?? inputs[0]!;

  const mediaFiles: File[] = [];
  const otherFiles: File[] = [];
  for (const file of files) {
    if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
      mediaFiles.push(file);
    } else {
      otherFiles.push(file);
    }
  }

  let forwarded = false;
  if (mediaFiles.length > 0) {
    forwarded = dispatchFilesToInput(mediaInput, mediaFiles) || forwarded;
  }
  if (otherFiles.length > 0) {
    forwarded = dispatchFilesToInput(docInput, otherFiles) || forwarded;
  }
  return forwarded;
}