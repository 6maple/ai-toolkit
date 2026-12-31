import { ArrowUp, Sparkles } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import type { GeminiTheme } from '@/lib/gemini-dom';
import {
  applyLocalSkillSelection,
  filterLocalSkills,
  findActiveSlashQuery,
} from '@/lib/slash';
import type { LocalSkill } from '@/lib/types';

export interface OverlayComposerProps {
  theme: GeminiTheme;
  localSkills: LocalSkill[];
  localSkillsError: string | null;
  skillLoadTemplate: string;
  value: string;
  caretHint: number | null;
  focusSeq: number;
  lastSentText: string;
  isSending: boolean;
  hasAttachments: boolean;
  onChange: (nextValue: string) => void;
  onSubmit: () => void;
  onForwardFiles: (files: FileList | File[]) => boolean;
  onRefreshSkills: () => void;
}

export function OverlayComposer({
  theme,
  localSkills,
  localSkillsError,
  skillLoadTemplate,
  value,
  caretHint,
  focusSeq,
  lastSentText,
  isSending,
  hasAttachments,
  onChange,
  onSubmit,
  onForwardFiles,
  onRefreshSkills,
}: OverlayComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState<number>(value.length);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [slashDismissedAt, setSlashDismissedAt] = useState<number | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const slashMatch = useMemo(() => {
    const match = findActiveSlashQuery(value, caret);
    if (!match) return null;
    if (slashDismissedAt !== null && match.start === slashDismissedAt) {
      return null;
    }
    return match;
  }, [value, caret, slashDismissedAt]);

  const candidates = useMemo(() => {
    if (!slashMatch) return [];
    return filterLocalSkills(localSkills, slashMatch.query);
  }, [localSkills, slashMatch]);

  const showErrorHint = Boolean(
    slashMatch && candidates.length === 0 && localSkills.length === 0 && localSkillsError,
  );
  const showMenu = Boolean(slashMatch && menuPos && (candidates.length > 0 || showErrorHint));

  useEffect(() => {
    setSelectedIndex(0);
  }, [slashMatch?.query, slashMatch?.start]);

  useEffect(() => {
    if (!slashMatch) return;
    onRefreshSkills();
  }, [slashMatch?.start]);

  useEffect(() => {
    if (!slashMatch) {
      setSlashDismissedAt(null);
      setMenuPos(null);
      return;
    }
    const el = textareaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.min(Math.max(rect.width, 280), 420);
    const clampedLeft = Math.min(
      Math.max(rect.left, 12),
      Math.max(12, window.innerWidth - menuWidth - 12),
    );
    setMenuPos({
      left: clampedLeft,
      top: Math.max(12, rect.top - 10),
      width: menuWidth,
    });
  }, [slashMatch, value]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 26), 200);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 200 ? 'auto' : 'hidden';
  }, [value]);

  useEffect(() => {
    if (focusSeq === 0) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const pos = caretHint !== null ? Math.min(caretHint, el.value.length) : el.value.length;
    el.setSelectionRange(pos, pos);
    setCaret(pos);
  }, [focusSeq, caretHint]);

  const selectSkill = (skill: LocalSkill) => {
    if (!slashMatch) return;
    const { nextText, nextCaret } = applyLocalSkillSelection(
      value,
      slashMatch,
      skill,
      skillLoadTemplate,
    );
    setSlashDismissedAt(null);
    onChange(nextText);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
      setCaret(nextCaret);
    });
  };

  const syncCaretFromTarget = (el: HTMLTextAreaElement) => {
    setCaret(el.selectionStart ?? el.value.length);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (showMenu && candidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % candidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + candidates.length) % candidates.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const chosen = candidates[selectedIndex] ?? candidates[0];
        if (chosen) selectSkill(chosen);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (slashMatch) setSlashDismissedAt(slashMatch.start);
        return;
      }
    } else if (showMenu && event.key === 'Escape') {
      event.preventDefault();
      if (slashMatch) setSlashDismissedAt(slashMatch.start);
      return;
    }

    if (
      event.key === 'ArrowUp' &&
      value.length === 0 &&
      lastSentText.length > 0 &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      onChange(lastSentText);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.setSelectionRange(lastSentText.length, lastSentText.length);
        setCaret(lastSentText.length);
      });
      return;
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      if (!isSending && (value.trim().length > 0 || hasAttachments)) {
        onSubmit();
      }
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      // Gemini's own ancestor paste listener already receives composed paste events
      // and uploads clipboard files; only prevent stray text insertion here.
      event.preventDefault();
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault();
      setIsDragOver(true);
    }
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    setIsDragOver(false);
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      onForwardFiles(files);
    }
  };

  const canSubmit = !isSending && (value.trim().length > 0 || hasAttachments);

  return (
    <div
      className="gpb-overlay-root"
      data-theme={theme}
      data-dragover={isDragOver ? 'true' : 'false'}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="gpb-overlay-row">
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          placeholder="问问 Gemini（输入 / 装载本地 Skill）"
          aria-label="增强输入框"
          className="gpb-overlay-textarea"
          onChange={(e) => {
            setSlashDismissedAt(null);
            onChange(e.target.value);
            syncCaretFromTarget(e.target);
          }}
          onSelect={(e) => syncCaretFromTarget(e.currentTarget)}
          onClick={(e) => syncCaretFromTarget(e.currentTarget)}
          onKeyUp={(e) => syncCaretFromTarget(e.currentTarget)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />

        {canSubmit && (
          <button
            type="button"
            onClick={onSubmit}
            title="发送 (Enter)"
            aria-label="发送"
            className="gpb-overlay-send"
          >
            <ArrowUp className="size-3.5" />
          </button>
        )}
      </div>

      {showMenu && menuPos && (
        <div
          role="listbox"
          aria-label="本地 Skill 菜单"
          className="gpb-slash-menu"
          style={{
            position: 'fixed',
            left: `${menuPos.left}px`,
            top: `${menuPos.top}px`,
            width: `${menuPos.width}px`,
            transform: 'translateY(-100%)',
            zIndex: 2147483647,
          }}
        >
          {candidates.length > 0 ? (
            candidates.slice(0, 10).map((skill, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={skill.path}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-selected={isSelected ? 'true' : 'false'}
                  className="gpb-slash-item"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectSkill(skill);
                  }}
                >
                  <div className="gpb-slash-item-head">
                    <Sparkles className="size-3 shrink-0 opacity-85" />
                    <span className="gpb-slash-item-label">/{skill.name}</span>
                    <span className="gpb-slash-item-group">本地 Skill</span>
                  </div>
                  <div className="gpb-slash-item-preview">
                    {skill.description || skill.path}
                  </div>
                </button>
              );
            })
          ) : (
            <div className="gpb-slash-item-preview" style={{ padding: '6px 8px' }}>
              未连上本机 local-shell-mcp（127.0.0.1:38475），请确认服务已启动
            </div>
          )}
        </div>
      )}
    </div>
  );
}