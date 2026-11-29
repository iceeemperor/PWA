// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { firstLine, renderMarkdown, toggleTask } from '../../src/notes/markdown';

describe('markdown', () => {
  it('renders CommonMark and keeps single line breaks', () => {
    expect(renderMarkdown('# 标题\n第一行\n第二行')).toBe('<h1>标题</h1>\n<p>第一行<br>\n第二行</p>\n');
  });
  it.each([
    ['<script>alert(1)</script>', /&lt;script&gt;/],
    ['<img src=x onerror=alert(1)>', /&lt;img/],
    ['[点我](javascript:alert(1))', /^(?!.*href="javascript)/s],
    ['<a href="javascript:alert(1)">x</a>', /&lt;a href/],
  ])('raw HTML and dangerous links stay inert: %s', (src, re) => {
    const html = renderMarkdown(src);
    expect(html).toMatch(re);
    // The escaped source text legitimately still contains "onerror=" etc., so check the parsed DOM
    // (live elements and attributes) rather than the raw string.
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('script, img')).toBeNull();
    for (const el of doc.body.querySelectorAll('*')) {
      expect([...el.attributes].filter((a) => /^on/i.test(a.name) || /^\s*javascript:/i.test(a.value))).toEqual([]);
    }
    expect(html).not.toMatch(/<script|<img|<a href="javascript/i);
  });
  it('an image becomes a link and nothing is loaded', () => {
    const html = renderMarkdown('![猫](https://example.com/cat.png) ![](https://example.com/x.png)');
    expect(html).not.toMatch(/<img/);
    expect(html).toContain('<a href="https://example.com/cat.png" target="_blank" rel="noopener noreferrer">猫</a>');
    expect(html).toContain('>图片</a>');
  });
  it('task list items become numbered checkboxes', () => {
    const html = renderMarkdown('- [ ] 买菜\n- [x] 交房租\n- 普通项\n\n> - [ ] 引用里的');
    expect([...html.matchAll(/<input type="checkbox"[^>]*>/g)].map((m) => m[0])).toEqual([
      '<input type="checkbox" data-task="0">', '<input type="checkbox" checked="" data-task="1">', '<input type="checkbox" data-task="2">',
    ]);
  });
  it('toggleTask flips exactly one marker and leaves code blocks alone', () => {
    const src = '```\n- [ ] 代码里的\n```\n- [ ] a\n  - [X] b\n1. [ ] c';
    expect(toggleTask(src, 0)).toBe('```\n- [ ] 代码里的\n```\n- [x] a\n  - [X] b\n1. [ ] c');
    expect(toggleTask(src, 1)).toBe('```\n- [ ] 代码里的\n```\n- [ ] a\n  - [ ] b\n1. [ ] c');
    expect(toggleTask(src, 2)).toBe('```\n- [ ] 代码里的\n```\n- [ ] a\n  - [X] b\n1. [x] c');
    expect(toggleTask(src, 3)).toBe(src);
  });
  it('firstLine strips markers and cuts by code points', () => {
    expect(firstLine('\n\n## 周会记录  \n正文')).toBe('周会记录');
    expect(firstLine('- [x] 已完成的事')).toBe('已完成的事');
    expect(firstLine('😀'.repeat(30), 20)).toBe('😀'.repeat(20));
    expect(firstLine('   ')).toBe('');
  });
  it('a 100k-character note renders in under 300 ms', () => {
    const src = Array.from({ length: 400 }, (_, i) => `## 标题 ${i}\n\n- [ ] 事项 ${i}\n- [x] 完成 ${i}\n\n${'段落文字。'.repeat(48)}\n`).join('\n');
    expect(src.length).toBeGreaterThan(100000);
    renderMarkdown(src); // warm-up
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      renderMarkdown(src);
      times.push(performance.now() - t);
    }
    expect(Math.min(...times)).toBeLessThan(300);
  });
});
