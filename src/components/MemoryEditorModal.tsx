// =============================================================================
// Memory Board – MemoryEditorModal Component
//
// Full-screen modal for creating and editing memories.
//
// Layout (top→bottom):
//   ┌──────────────────────────────────────────────────┐
//   │ Header: title input + close button               │
//   ├──────────────────────────────────────────────────┤
//   │ Toolbar: bold, italic, H1-H3, code block, image  │
//   │ TipTap editor (rich text, paste/drop images)     │
//   ├──────────────────────────────────────────────────┤
//   │ Colour theme picker                              │
//   │ Tags input (comma / Enter to add)                │
//   │ Attachments (files ≤ 1 MB)                       │
//   ├──────────────────────────────────────────────────┤
//   │ Footer: Cancel + Save buttons                    │
//   └──────────────────────────────────────────────────┘
//
// Image data flow:
//   Paste / drop → imageOptimizer.optimizeImage() → blobToDataUrl()
//   → editor.setImage({ src: dataUrl })
//   The data-URL is embedded directly in contentHtml; no separate storage.
//
// Attachment data flow:
//   File picker → apiService.uploadAttachment() (1 MB cap) → metadata on draft
//   Save / backdrop autosave → apiService.saveMemory() → IndexedDB write-through
// =============================================================================

import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import { generateHTML } from '@tiptap/core';
import { useEditor, EditorContent, ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import ImageExtension from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { createLowlight, common } from 'lowlight';

import type { Memory, MemoryAttachment, ColorTheme } from '../types/memory';
import {
  THEME_CLASSES,
  MEMORY_THEME_OPTIONS,
  resolveMemoryTheme,
} from '../types/memory';
import { DEFAULT_COLOR_THEME } from '../db/database';
import {
  optimizeImage,
  blobToDataUrl,
  formatBytes,
} from '../services/imageOptimizer';
import {
  isViableDraft,
  wrapSelectionAsCodeBlock,
} from '../editor/editorConfig';
import { apiService, MAX_ATTACHMENT_BYTES } from '../services/apiService';
import { isSafeHref, normaliseLinkUrl, sanitiseAnchorsInHtml } from '../utils/sanitiser';
import { CodeBlockView } from './CodeBlock';
import { TagInput, normalizeTag } from './TagInput';
import { timed, perfInfo } from '../utils/perfLog';

// ---------------------------------------------------------------------------
// Setup lowlight (syntax highlighting for code blocks)
// ---------------------------------------------------------------------------

const lowlight = createLowlight(common);

// Custom CodeBlock extension: React NodeView (copy button) + contiguous wrap
const RichCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Alt-c': () => wrapSelectionAsCodeBlock(this.editor),
    };
  },
}).configure({ lowlight });

// ---------------------------------------------------------------------------
// Serialisation extensions (schema-only, no DOM / NodeView involvement)
//
// Used by generateHTML() to convert the ProseMirror JSON document to HTML
// using only renderHTML() rules — this path never touches the live editor
// DOM, so React NodeView artefacts (e.g. the "Copy" button rendered by
// CodeBlockView) are completely excluded from the stored contentHtml.
//
// Placeholder is intentionally omitted: it is a pure UI decoration that adds
// no nodes or marks to the schema and has zero effect on HTML output.
// ---------------------------------------------------------------------------
const SafeLink = Link.configure({
  openOnClick: false,
  autolink: true,
  HTMLAttributes: {
    target: '_blank',
    rel: 'noopener noreferrer',
  },
  validate: (href) => isSafeHref(href),
});

const SERIALISATION_EXTENSIONS = [
  StarterKit.configure({ codeBlock: false }),
  RichCodeBlock,
  SafeLink,
  ImageExtension.configure({ inline: true, allowBase64: true }),
];

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface MemoryEditorModalProps {
  /** Null means "create new memory". */
  memory: Memory | null;
  /** Current total number of memories (used to assign initial orderIndex). */
  nextOrderIndex: number;
  /** Existing tags across all memories (for datalist suggestions). */
  existingTags: string[];
  /**
   * Tags to pre-fill when creating a memory (the board's active filters).
   * Ignored while editing an existing memory.
   */
  initialTags?: string[];
  onSave: (memory: Memory) => Promise<void>;
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface ToolbarButtonProps {
  onClick: () => void;
  onMouseDown?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  active?: boolean;
  title: string;
  children: React.ReactNode;
}

const ToolbarButton: React.FC<ToolbarButtonProps> = ({
  onClick,
  onMouseDown,
  active,
  title,
  children,
}) => (
  <button
    type="button"
    onClick={onClick}
    onMouseDown={onMouseDown}
    title={title}
    className={`
      px-2 py-1 rounded text-sm font-medium transition-colors
      ${active
        ? 'bg-indigo-100 text-indigo-700'
        : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
      }
    `}
  >
    {children}
  </button>
);

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const MemoryEditorModal: React.FC<MemoryEditorModalProps> = ({
  memory,
  nextOrderIndex,
  existingTags,
  initialTags,
  onSave,
  onClose,
}) => {
  // ---- Local form state ---------------------------------------------------

  const [title, setTitle] = useState(memory?.title ?? '');
  const [tags, setTags] = useState<string[]>(
    memory ? [...memory.tags] : [...(initialTags ?? [])],
  );
  const [tagInput, setTagInput] = useState('');
  const [colorTheme, setColorTheme] = useState<ColorTheme>(
    resolveMemoryTheme(memory?.colorTheme ?? DEFAULT_COLOR_THEME),
  );
  const [attachments, setAttachments] = useState<MemoryAttachment[]>(
    memory?.attachments ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isPinned, setIsPinned] = useState(memory?.isPinned ?? false);
  const [linkPromptOpen, setLinkPromptOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');

  // Refs
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const attachmentFileInputRef = useRef<HTMLInputElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const savedDomRangeRef = useRef<Range | null>(null);
  const savedSelectionRef = useRef<{ from: number; to: number } | null>(null);
  // Stable ref to the latest image-insertion handler (avoids stale closure in
  // editor editorProps which is only evaluated once on creation)
  const insertImageRef = useRef<((file: File | Blob) => Promise<void>) | null>(null);
  const pasteLinkRef = useRef<((href: string, from: number, to: number) => boolean) | null>(null);

  // ---- TipTap editor ------------------------------------------------------

  const editor = useEditor({
    // Share the same extension set as SERIALISATION_EXTENSIONS so the schema
    // used by useEditor and by generateHTML() is always identical.
    extensions: [
      ...SERIALISATION_EXTENSIONS,
      Placeholder.configure({
        placeholder: 'Write your thought… paste an image, add code blocks…',
      }),
    ],
    content: memory?.contentHtml ?? '',
    editorProps: {
      // Handle paste events – intercept image items and optimise them
      handlePaste(view, event) {
        const items = Array.from(event.clipboardData?.items ?? []);
        const imageItem = items.find((it) => it.type.startsWith('image/'));
        if (imageItem) {
          const file = imageItem.getAsFile();
          if (file) {
            void insertImageRef.current?.(file);
            return true; // Prevent default paste (which would insert raw PNG)
          }
        }

        const pasted = event.clipboardData?.getData('text/plain')?.trim() ?? '';
        const { from, to, empty } = view.state.selection;
        if (!empty && pasted && !/\s/.test(pasted)) {
          const href = normaliseLinkUrl(pasted);
          if (isSafeHref(href) && pasteLinkRef.current?.(href, from, to)) {
            return true;
          }
        }

        // HTML (including <a> tags) falls through to TipTap's schema paste.
        return false;
      },
      transformPastedHTML(html) {
        return sanitiseAnchorsInHtml(html);
      },
      // Handle file drop into the editor
      handleDrop(_view, event, _slice, moved) {
        if (moved) return false; // ProseMirror internal node move – allow default
        const files = Array.from(event.dataTransfer?.files ?? []);
        const imageFile = files.find((f) => f.type.startsWith('image/'));
        if (imageFile) {
          void insertImageRef.current?.(imageFile);
          return true;
        }
        return false;
      },
      attributes: {
        class: 'tiptap-content focus:outline-none min-h-[220px] px-1',
      },
    },
  });

  // Keep the image-insertion handler current whenever editor changes
  useEffect(() => {
    if (!editor) return;
    insertImageRef.current = async (file: File | Blob) => {
      try {
        setError(null);
        const optimised = await optimizeImage(file);
        const dataUrl   = await blobToDataUrl(optimised);
        editor.chain().focus().setImage({ src: dataUrl }).run();
      } catch (err) {
        setError(String(err));
      }
    };
    pasteLinkRef.current = (href, from, to) =>
      editor.chain().focus().setTextSelection({ from, to }).setLink({ href }).run();
  }, [editor]);

  const captureLinkSelection = useCallback(() => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      savedDomRangeRef.current = selection.getRangeAt(0).cloneRange();
    }
    if (!editor) return;
    const { from, to } = editor.state.selection;
    if (from !== to) savedSelectionRef.current = { from, to };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    editor.on('selectionUpdate', captureLinkSelection);
    return () => {
      editor.off('selectionUpdate', captureLinkSelection);
    };
  }, [editor, captureLinkSelection]);

  const openLinkPrompt = () => {
    captureLinkSelection();
    setError(null);
    setLinkPromptOpen(true);
    requestAnimationFrame(() => linkInputRef.current?.focus());
  };

  const applyLink = () => {
    const href = normaliseLinkUrl(linkUrl);
    if (!isSafeHref(href)) {
      setError('Enter an http, https, or mailto URL.');
      return;
    }
    const saved = savedSelectionRef.current;
    if (!editor || !saved || saved.from === saved.to) {
      setError('Select the text you want to turn into a link.');
      return;
    }
    const applied = editor
      .chain()
      .focus()
      .setTextSelection(saved)
      .setLink({ href })
      .run();
    if (!applied) {
      setError('Could not apply that link.');
      return;
    }
    setLinkPromptOpen(false);
    setLinkUrl('');
    setError(null);
  };

  // ---- Tag helpers --------------------------------------------------------

  const addTag = useCallback((raw: string) => {
    const tag = normalizeTag(raw);
    if (tag) {
      setTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
    }
    setTagInput('');
  }, []);

  const removeTag = (tag: string) =>
    setTags((prev) => prev.filter((t) => t !== tag));

  // ---- Attachment helpers -------------------------------------------------

  const handleAttachmentPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    setError(null);

    for (const file of files) {
      try {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          throw new Error(
            `"${file.name}" exceeds the 1 MB attachment limit.`,
          );
        }
        const uploaded = await apiService.uploadAttachment(file);
        setAttachments((prev) => [...prev, uploaded]);
      } catch (err) {
        setError(String(err));
        return;
      }
    }
  };

  const removeAttachment = (id: string) =>
    setAttachments((prev) => prev.filter((a) => a.id !== id));

  const downloadAttachment = (att: MemoryAttachment) => {
    if (att.data) {
      const blob =
        att.data instanceof Blob
          ? att.data
          : new Blob([att.data], { type: att.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return;
    }

    if (att.storedFilename) {
      const a = document.createElement('a');
      a.href = `/api/uploads/${encodeURIComponent(att.storedFilename)}`;
      a.download = att.name;
      a.click();
    }
  };

  // ---- Draft collection / save --------------------------------------------

  /**
   * Snapshot the current form + editor into a Memory record.
   * Pending tag-input text is folded in so a backdrop click does not drop it.
   * Returns null when the TipTap instance is not yet ready.
   */
  const collectDraft = (): { memory: Memory; viable: boolean } | null => {
    if (!editor) return null;

    // generateHTML uses only renderHTML() rules (pure schema path) so React
    // NodeView artefacts such as the "Copy" button are never stored.
    const serialiseStart = performance.now();
    const contentHtml = generateHTML(editor.getJSON(), SERIALISATION_EXTENSIONS);
    perfInfo(`save: serialise editor content ${Math.round(performance.now() - serialiseStart)} ms`);
    const scratch = document.createElement('div');
    scratch.innerHTML = contentHtml;
    const contentText = scratch.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    const pending = normalizeTag(tagInput);
    const finalTags =
      pending && !tags.includes(pending) ? [...tags, pending] : tags;

    const now = Date.now();
    const titleTrimmed = title.trim();

    return {
      viable: isViableDraft(titleTrimmed, contentText, attachments.length),
      memory: {
        id: memory?.id ?? crypto.randomUUID(),
        title: titleTrimmed || 'Untitled',
        contentHtml,
        contentText,
        tags: finalTags,
        colorTheme,
        isPinned,
        orderIndex: memory?.orderIndex ?? nextOrderIndex,
        attachments,
        createdAt: memory?.createdAt ?? now,
        updatedAt: now,
      },
    };
  };

  const persistDraft = async (draft: Memory): Promise<boolean> => {
    setError(null);
    setIsSaving(true);
    try {
      // The parent updates the board, closes the editor and uploads in the
      // background, so the user does not wait on the server.
      await timed('save: hand off to board (editor closes)', () => onSave(draft));
      return true;
    } catch (err) {
      setError(`Failed to save: ${String(err)}`);
      setIsSaving(false);
      return false;
    }
  };

  const hasUnsavedChanges = useCallback((): boolean => {
    const currentTitle = title.trim();
    const initialTitle = (memory?.title ?? '').trim();
    if (currentTitle !== initialTitle) return true;

    const initialTagsNorm = memory ? [...memory.tags] : [...(initialTags ?? [])];
    if (tags.join('\0') !== initialTagsNorm.join('\0')) return true;
    if (tagInput.trim().length > 0) return true;

    const initialTheme = resolveMemoryTheme(memory?.colorTheme ?? DEFAULT_COLOR_THEME);
    if (colorTheme !== initialTheme) return true;
    if (isPinned !== (memory?.isPinned ?? false)) return true;

    const initialAttIds = (memory?.attachments ?? []).map((a) => a.id).join('\0');
    const currentAttIds = attachments.map((a) => a.id).join('\0');
    if (currentAttIds !== initialAttIds) return true;

    if (editor) {
      const currentHtml = generateHTML(editor.getJSON(), SERIALISATION_EXTENSIONS);
      const initialHtml = memory?.contentHtml ?? '';
      if (currentHtml !== initialHtml) {
        // Treat empty TipTap paragraph as equivalent to empty initial HTML for new notes.
        const isEmptyBoth =
          initialHtml === '' && currentHtml === '<p></p>';
        if (!isEmptyBoth) return true;
      }
    }

    return false;
  }, [title, tags, tagInput, colorTheme, isPinned, attachments, editor, memory, initialTags]);

  const requestClose = useCallback(() => {
    if (isSaving) return;
    if (hasUnsavedChanges() && !window.confirm('Discard unsaved changes?')) {
      return;
    }
    onClose();
  }, [isSaving, hasUnsavedChanges, onClose]);

  const handleSave = async () => {
    const snapshot = collectDraft();
    if (!snapshot) return;
    if (!snapshot.viable) {
      setError('Please enter a title or some content before saving.');
      return;
    }
    await persistDraft(snapshot.memory);
  };

  /**
   * Backdrop click: persist when the draft is viable, otherwise close without
   * storing a blank note.  Parent onSave already closes the modal on success.
   */
  const handleBackdropClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (isSaving) return;

    const snapshot = collectDraft();
    if (!snapshot?.viable) {
      onClose();
      return;
    }
    await persistDraft(snapshot.memory);
  };

  // Close inline link prompt first on Escape; otherwise confirm before discarding edits.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (linkPromptOpen) {
        e.preventDefault();
        setLinkPromptOpen(false);
        setLinkUrl('');
        return;
      }
      requestClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [linkPromptOpen, requestClose]);

  // ---- Render -------------------------------------------------------------

  return (
    /* Backdrop */
    <div
      data-testid="editor-backdrop"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center px-3"
      onClick={handleBackdropClick}
    >
      {/* Modal panel */}
      <div
        className="shadow-2xl flex flex-col overflow-hidden bg-white border border-gray-200"
        style={{
          width: 'min(94vw, 1200px)',
          height: '88vh',
          borderRadius: 12,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >

        {/* ================================================================
            Sticky chrome – title, pin, save/close + formatting toolbar
            ================================================================ */}
        <div className="sticky top-0 z-20 border-b border-gray-200 bg-white">
          <div data-theme={colorTheme} className="theme-chrome px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Memory title…"
                autoFocus
                className="theme-header-title min-w-0 flex-1 text-lg font-semibold bg-transparent placeholder:text-current placeholder:opacity-50 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSave}
                disabled={isSaving}
                className="shrink-0 px-3 py-1.5 text-sm font-semibold bg-indigo-500 hover:bg-indigo-600 disabled:bg-indigo-300 text-white rounded-lg shadow-sm transition-colors"
              >
                {isSaving ? 'Saving…' : (
                  <>
                    <span className="sm:hidden">Save</span>
                    <span className="hidden sm:inline">💾 Save Memory</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={requestClose}
                className="theme-header-fg shrink-0 w-8 h-8 text-2xl leading-none transition-colors hover:opacity-70"
                title="Close (Esc)"
                aria-label="Close modal"
              >
                ×
              </button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPinned((prev) => !prev)}
                className={`theme-header-fg shrink-0 px-2.5 py-1 text-sm rounded-lg border transition-colors ${
                  isPinned
                    ? 'bg-yellow-100 border-yellow-300 text-yellow-800'
                    : 'border-current/30 bg-white/10 hover:bg-white/20'
                }`}
                title={isPinned ? 'Unpin memory' : 'Pin memory'}
              >
                📌 {isPinned ? 'Pinned' : 'Pin'}
              </button>
              <select
                className="theme-header-fg sm:hidden min-w-0 flex-1 rounded-lg border border-current/30 bg-white/80 px-2 py-1 text-sm"
                aria-label="Choose card theme"
                value={colorTheme}
                onChange={(event) => setColorTheme(resolveMemoryTheme(event.target.value))}
              >
                {MEMORY_THEME_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {THEME_CLASSES[option].label}
                  </option>
                ))}
              </select>
              <div
                className="hidden sm:flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-0.5"
                role="group"
                aria-label="Card theme"
              >
                {MEMORY_THEME_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    data-theme={option}
                    title={THEME_CLASSES[option].label}
                    aria-label={THEME_CLASSES[option].label}
                    aria-pressed={colorTheme === option}
                    onClick={() => setColorTheme(option)}
                    className={`theme-swatch ${colorTheme === option ? 'is-selected' : ''}`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-0.5 px-4 py-2 bg-gray-50">
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleBold().run()}
              active={editor?.isActive('bold')}
              title="Bold (Ctrl+B)"
            >
              <strong>B</strong>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleItalic().run()}
              active={editor?.isActive('italic')}
              title="Italic (Ctrl+I)"
            >
              <em>I</em>
            </ToolbarButton>

            <div className="w-px h-5 bg-gray-200 mx-1" />

            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
              active={editor?.isActive('heading', { level: 1 })}
              title="Heading 1"
            >
              H1
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
              active={editor?.isActive('heading', { level: 2 })}
              title="Heading 2"
            >
              H2
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
              active={editor?.isActive('heading', { level: 3 })}
              title="Heading 3"
            >
              H3
            </ToolbarButton>

            <div className="w-px h-5 bg-gray-200 mx-1" />

            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
              active={editor?.isActive('bulletList')}
              title="Bullet list"
            >
              • List
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              active={editor?.isActive('orderedList')}
              title="Ordered list"
            >
              1. List
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              active={editor?.isActive('blockquote')}
              title="Blockquote"
            >
              ❝
            </ToolbarButton>

            <div className="w-px h-5 bg-gray-200 mx-1" />

            <ToolbarButton
              onClick={() => editor && wrapSelectionAsCodeBlock(editor)}
              active={editor?.isActive('codeBlock')}
              title="Code block (Ctrl+Alt+C) — wraps the whole selection"
            >
              &lt;/&gt;
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor?.chain().focus().toggleCode().run()}
              active={editor?.isActive('code')}
              title="Inline code"
            >
              `code`
            </ToolbarButton>

            <div className="w-px h-5 bg-gray-200 mx-1" />

            <ToolbarButton
              onClick={() => imageFileInputRef.current?.click()}
              title="Insert image"
            >
              🖼
            </ToolbarButton>
            <ToolbarButton
              onMouseDown={(event) => {
                event.preventDefault();
                captureLinkSelection();
              }}
              onClick={openLinkPrompt}
              active={editor?.isActive('link') || linkPromptOpen}
              title="Link"
            >
              Link
            </ToolbarButton>
            {linkPromptOpen && (
              <form
                className="flex items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  applyLink();
                }}
              >
                <input
                  ref={linkInputRef}
                  type="text"
                  inputMode="url"
                  value={linkUrl}
                  onChange={(event) => setLinkUrl(event.target.value)}
                  placeholder="https://…"
                  aria-label="Link URL"
                  className="w-44 px-2 py-1 text-sm border border-gray-300 rounded bg-white text-gray-800"
                />
                <button
                  type="submit"
                  className="px-2 py-1 text-sm font-medium text-indigo-700 hover:bg-indigo-50 rounded"
                >
                  Apply
                </button>
              </form>
            )}
            <input
              ref={imageFileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) await insertImageRef.current?.(file);
              }}
            />
          </div>
        </div>

        {/* ================================================================
            Editor body (scrollable)
            ================================================================ */}
        <div className="flex-1 overflow-y-auto p-6 min-h-0">
          <EditorContent editor={editor} />

          <div className="mt-8 pt-6 border-t border-gray-100 space-y-4">
            <TagInput
              tags={tags}
              inputValue={tagInput}
              onInputChange={setTagInput}
              existingTags={existingTags}
              onAddTag={addTag}
              onRemoveTag={removeTag}
            />

            <div>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                Attachments <span className="font-normal normal-case">(max 1 MB per file)</span>
              </p>

              {attachments.length > 0 && (
                <ul className="space-y-1.5 mb-3">
                  {attachments.map((att) => (
                    <li
                      key={att.id}
                      className="flex items-center gap-2 text-sm bg-white border border-gray-200 rounded-lg px-3 py-2"
                    >
                      <span className="text-base">📄</span>
                      <span className="flex-1 truncate text-gray-700">{att.name}</span>
                      <span className="text-xs text-gray-400 shrink-0">{formatBytes(att.size)}</span>
                      <button
                        type="button"
                        onClick={() => downloadAttachment(att)}
                        className="text-indigo-500 hover:text-indigo-700 text-xs px-1"
                        title="Download attachment"
                      >
                        ⬇
                      </button>
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        className="text-red-400 hover:text-red-600 text-xs px-1"
                        title="Remove attachment"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <button
                type="button"
                onClick={() => attachmentFileInputRef.current?.click()}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-dashed border-gray-300 rounded-lg text-gray-500 hover:border-indigo-400 hover:text-indigo-600 transition-colors"
              >
                📎 Attach file…
              </button>
              <input
                ref={attachmentFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleAttachmentPick}
              />
            </div>

            {error && (
              <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 flex items-start gap-2">
                <span>⚠️</span>
                <span>{error}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
