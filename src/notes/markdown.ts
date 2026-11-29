import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';

const TASK_RE = /^\[( |x|X)\] /;

/** Container markers (quotes, bullets, numbers) followed by a task marker, at the start of a source line. */
const LINE_MARKER_RE = /^((?:\s*(?:>|[-*+]|\d+[.)]))*\s*)\[( |x|X)\]/;

interface TaskItem {
  inline: Token;
  line: number;
  checked: boolean;
}

/**
 * The single definition of "task item", shared by rendering and toggling so their numbering
 * agrees by construction. An item counts only if the parser saw plain leading text "[ ] " and
 * the marker can be located on its source line.
 */
function collectTasks(tokens: Token[], lines?: string[]): TaskItem[] {
  const out: TaskItem[] = [];
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const first = t.children?.[0];
    if (!first || first.type !== 'text' || !TASK_RE.test(first.content) || !t.map) continue;
    const line = t.map[0];
    if (lines) {
      if (!LINE_MARKER_RE.test(lines[line] ?? '')) continue;
    }
    out.push({ inline: t, line, checked: first.content[1] !== ' ' });
  }
  return out;
}

/** markdown-it's own line splitting (CRLF, CR, LF), keeping the separators: even indexes are lines. */
function splitKeep(src: string): string[] {
  return src.split(/(\r\n|\r|\n)/);
}

function sourceLines(src: string): string[] {
  const parts = splitKeep(src);
  return parts.filter((_, i) => i % 2 === 0);
}

const md = new MarkdownIt({ html: false, breaks: true, linkify: false });

// Core rule: replace the leading "[ ] " / "[x] " of a list item with a numbered checkbox.
md.core.ruler.push('task_list', (state) => {
  if (state.env?.rawTasks) return;
  const lines = sourceLines(state.src);
  collectTasks(state.tokens, lines).forEach(({ inline, checked }, n) => {
    const first = inline.children![0];
    first.content = first.content.slice(4);
    const box = new state.Token('html_inline', '', 0);
    box.content = `<input type="checkbox"${checked ? ' checked' : ''} data-task="${n}">`;
    inline.children!.unshift(box);
  });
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

export function toggleTask(src: string, index: number): string {
  const parts = splitKeep(src);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const task = collectTasks(md.parse(src, { rawTasks: true }), lines)[index];
  if (!task) return src;
  const at = task.line * 2;
  parts[at] = parts[at].replace(LINE_MARKER_RE, (_m, prefix: string, mark: string) => `${prefix}[${mark === ' ' ? 'x' : ' '}]`);
  return parts.join('');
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
