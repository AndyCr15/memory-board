import { describe, it, expect } from 'vitest';
import {
  memoryToMarkdown,
  markdownToMemoryDraft,
  parseFrontMatter,
  markdownFilename,
} from '../src/services/markdownService';
import type { Memory } from '../src/types/memory';

const base: Memory = {
  id: 'm1',
  title: 'Trip "notes"',
  contentHtml:
    '<h2>Plan</h2><p>Hello <strong>world</strong> <a href="https://example.com">link</a></p>' +
    '<ul><li>one</li><li>two</li></ul>' +
    '<pre><code class="language-js">const a = 1;</code></pre>' +
    '<p><img src="data:image/png;base64,AAAA" alt="x"></p>',
  contentText: '',
  tags: ['travel', 'ideas'],
  colorTheme: 'blueprint',
  isPinned: true,
  orderIndex: 0,
  attachments: [],
  createdAt: 1,
  updatedAt: 1,
};

describe('memoryToMarkdown', () => {
  it('writes front-matter and converts content', () => {
    const { markdown, skippedImages } = memoryToMarkdown(base);
    expect(markdown).toContain('title: "Trip \\"notes\\""');
    expect(markdown).toContain('tags: ["travel", "ideas"]');
    expect(markdown).toContain('theme: blueprint');
    expect(markdown).toContain('pinned: true');
    expect(markdown).toContain('## Plan');
    expect(markdown).toContain('**world**');
    expect(markdown).toContain('[link](https://example.com)');
    expect(markdown).toContain('```js\nconst a = 1;\n```');
    expect(markdown).not.toContain('data:image');
    expect(skippedImages).toBe(1);
  });

  it('round-trips through import', () => {
    const draft = markdownToMemoryDraft(memoryToMarkdown(base).markdown, 'x.md', 5);
    expect(draft.title).toBe('Trip "notes"');
    expect(draft.tags).toEqual(['travel', 'ideas']);
    expect(draft.colorTheme).toBe('blueprint');
    expect(draft.isPinned).toBe(true);
    expect(draft.orderIndex).toBe(5);
    expect(draft.id).not.toBe('m1');
    expect(draft.contentHtml).toContain('<strong>world</strong>');
    expect(draft.contentHtml).toContain('<li>one</li>');
    expect(draft.contentText).toContain('Hello world');
  });
});

describe('markdownToMemoryDraft', () => {
  it('uses the first heading as title when there is no front-matter', () => {
    const draft = markdownToMemoryDraft('# Shopping\n\n- milk\n', 'list.md', 0);
    expect(draft.title).toBe('Shopping');
    expect(draft.contentHtml).not.toContain('<h1>');
    expect(draft.colorTheme).toBe('note-paper');
  });

  it('falls back to the filename', () => {
    expect(markdownToMemoryDraft('just text', 'My Note.md', 0).title).toBe('My Note');
  });

  it('strips unsafe HTML', () => {
    const draft = markdownToMemoryDraft('<script>alert(1)</script>\n\nok', 'a.md', 0);
    expect(draft.contentHtml).not.toContain('<script');
  });
});

describe('parseFrontMatter', () => {
  it('reads block-style tag lists and CRLF files', () => {
    const { data, body } = parseFrontMatter('---\r\ntags:\r\n  - a\r\n  - "b c"\r\n---\r\nBody');
    expect(data.tags).toEqual(['a', 'b c']);
    expect(body).toBe('Body');
  });
});

describe('markdownFilename', () => {
  it('removes characters Windows rejects', () => {
    expect(markdownFilename({ ...base, title: 'a/b:c?' })).toBe('abc.md');
  });
});
