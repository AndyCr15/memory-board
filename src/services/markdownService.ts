// =============================================================================
// Memory Board – Markdown export / import for a single memory
//
// File format:
//   ---
//   title: "My memory"
//   tags: ["work", "ideas"]
//   theme: blueprint
//   pinned: false
//   ---
//
//   Markdown body…
//
// Front-matter is optional on import. Title falls back to the first `# Heading`
// (removed from the body), then to the filename.
// =============================================================================

import TurndownService from 'turndown';
import { marked } from 'marked';
import { sanitizeHtml } from './sanitizer';
import type { Memory } from '../types/memory';
import { isMemoryTheme, resolveMemoryTheme } from '../types/memory';

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface MarkdownExportResult {
  markdown: string;
  /** Embedded (data-URL) images that cannot live in a .md file and were left out. */
  skippedImages: number;
}

const createTurndown = (counter: { skipped: number }): TurndownService => {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
  });

  td.addRule('memoryImages', {
    filter: 'img',
    replacement: (_content, node) => {
      const img = node as HTMLImageElement;
      const src = img.getAttribute('src') ?? '';
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) {
        counter.skipped += 1;
        return '';
      }
      const absolute = src.startsWith('/') ? `${window.location.origin}${src}` : src;
      const alt = (img.getAttribute('alt') ?? '').replace(/[[\]]/g, '');
      return `![${alt}](${absolute})`;
    },
  });

  return td;
};

const yamlString = (value: string): string => JSON.stringify(value);

export const memoryToMarkdown = (memory: Memory): MarkdownExportResult => {
  const counter = { skipped: 0 };
  const body = createTurndown(counter).turndown(memory.contentHtml || '').trim();

  const frontMatter = [
    '---',
    `title: ${yamlString(memory.title || 'Untitled')}`,
    `tags: [${memory.tags.map(yamlString).join(', ')}]`,
    `theme: ${resolveMemoryTheme(memory.colorTheme)}`,
    `pinned: ${memory.isPinned ? 'true' : 'false'}`,
    '---',
  ].join('\n');

  return { markdown: `${frontMatter}\n\n${body}\n`, skippedImages: counter.skipped };
};

/** Filesystem-safe filename for a memory's .md export. */
export const markdownFilename = (memory: Memory): string => {
  const base = (memory.title || 'memory')
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${base || 'memory'}.md`;
};

/** Triggers a browser download of the memory as Markdown. */
export const downloadMemoryAsMarkdown = (memory: Memory): MarkdownExportResult => {
  const result = memoryToMarkdown(memory);
  const blob = new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = markdownFilename(memory);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return result;
};

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

interface FrontMatter {
  title?: string;
  tags?: string[];
  theme?: string;
  pinned?: boolean;
}

const unquote = (value: string): string => {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
};

const parseList = (value: string): string[] => {
  const v = value.trim();
  const inner = v.startsWith('[') && v.endsWith(']') ? v.slice(1, -1) : v;
  const items: string[] = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^,]+))\s*(?:,|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const raw = m[1] !== undefined ? unquote(`"${m[1]}"`) : (m[2] ?? m[3] ?? '');
    const item = raw.trim();
    if (item) items.push(item);
  }
  return items;
};

/** Splits optional `---` front-matter (a small YAML subset) from the body. */
export const parseFrontMatter = (text: string): { data: FrontMatter; body: string } => {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalised);
  if (!match) return { data: {}, body: normalised };

  const data: FrontMatter = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let value = kv[2];

    // Block list form:  tags:\n  - a\n  - b
    if (value === '' && key === 'tags') {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        i += 1;
        block.push(unquote(lines[i].replace(/^\s*-\s+/, '')));
      }
      data.tags = block.filter(Boolean);
      continue;
    }
    value = value.trim();

    if (key === 'title') data.title = unquote(value);
    else if (key === 'tags') data.tags = parseList(value);
    else if (key === 'theme') data.theme = unquote(value);
    else if (key === 'pinned') data.pinned = /^(true|yes)$/i.test(value);
  }
  return { data, body: normalised.slice(match[0].length) };
};

const titleFromFilename = (filename: string): string =>
  filename.replace(/\.(md|markdown|txt)$/i, '').trim();

/** Strips tags to produce search text, mirroring what the editor stores. */
const htmlToText = (html: string): string => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent ?? '').replace(/\s+/g, ' ').trim();
};

/**
 * Builds an unsaved draft memory from Markdown text. The caller opens it in
 * the editor; saving it creates the memory (the API upserts by id).
 */
export const markdownToMemoryDraft = (
  text: string,
  filename: string,
  orderIndex: number,
): Memory => {
  const { data, body: rawBody } = parseFrontMatter(text);
  let body = rawBody.trim();
  let title = data.title?.trim() ?? '';

  if (!title) {
    const heading = /^#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(body);
    if (heading) {
      title = heading[1].trim();
      body = body.slice(heading[0].length).trim();
    }
  }
  if (!title) title = titleFromFilename(filename);

  const html = sanitizeHtml(marked.parse(body, { async: false, gfm: true, breaks: false }) as string);
  const now = Date.now();

  return {
    id: crypto.randomUUID(),
    title,
    contentHtml: html,
    contentText: htmlToText(html),
    tags: [...new Set((data.tags ?? []).map((t) => t.trim()).filter(Boolean))],
    colorTheme: isMemoryTheme(data.theme) ? data.theme : resolveMemoryTheme(undefined),
    isPinned: data.pinned ?? false,
    orderIndex,
    attachments: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
};
