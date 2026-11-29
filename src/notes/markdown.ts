import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';

const TASK_RE = /^\[( |x|X)\] /;

/** A task-list item's inline token (always `list_item_open`, `paragraph_open`, `inline`) plus its list item. */
function isTaskInline(tokens: Token[], i: number): boolean {
  const t = tokens[i];
  return (
    t.type === 'inline' &&
    i >= 2 &&
    tokens[i - 1].type === 'paragraph_open' &&
    tokens[i - 2].type === 'list_item_open' &&
    TASK_RE.test(t.content)
  );
}

const md = new MarkdownIt({ html: false, breaks: true, linkify: false });

// Core rule: replace the leading "[ ] " / "[x] " of a list item with a numbered checkbox.
md.core.ruler.push('task_list', (state) => {
  let n = 0;
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (!isTaskInline(tokens, i)) continue;
    const inline = tokens[i];
    const first = inline.children?.[0];
    if (!first || first.type !== 'text' || !TASK_RE.test(first.content)) continue;
    const checked = first.content[1] !== ' ';
    first.content = first.content.slice(4);
    const box = new state.Token('html_inline', '', 0);
    box.content = `<input type="checkbox"${checked ? ' checked' : ''} data-task="${n++}">`;
    inline.children!.unshift(box);
  }
});

// Images never load: render them as links.
md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const text = md.utils.escapeHtml(token.content || '图片');
  const src = token.attrGet('src') ?? '';
  if (!md.validateLink(src)) return text;
  return `<a href="${md.utils.escapeHtml(md.normalizeLink(src))}" target="_blank" rel="noopener noreferrer">${text}</a>`;
};

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet('target', '_blank');
  tokens[idx].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, idx, options);
};

export function renderMarkdown(src: string): string {
  const html = md.render(src);
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'rel', 'checked', 'data-task', 'type'] });
}

const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/;

export function toggleTask(src: string, index: number): string {
  const tokens = md.parse(src, {});
  let n = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (!isTaskInline(tokens, i)) continue;
    if (n++ !== index) continue;
    const line = tokens[i - 2].map?.[0];
    if (line === undefined) return src;
    const lines = src.split('\n');
    const replaced = lines[line].replace(TASK_LINE_RE, (_m, prefix: string, mark: string) => `${prefix}[${mark === ' ' ? 'x' : ' '}]`);
    if (replaced === lines[line]) return src;
    lines[line] = replaced;
    return lines.join('\n');
  }
  return src;
}

export function firstLine(body: string, max = 20): string {
  const line = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '');
  if (!line) return '';
  let s = line;
  for (;;) {
    const next = s.replace(/^(?:#{1,6}|>|[-*+]|\d+[.)]|\[[ xX]\])(?:\s+|$)/, '');
    if (next === s) break;
    s = next;
  }
  return [...s.trim()].slice(0, max).join('');
}
