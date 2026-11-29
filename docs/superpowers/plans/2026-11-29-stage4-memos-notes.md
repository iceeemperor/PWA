# 阶段 4：备忘 + 笔记 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增「备忘」（一句话小卡片）和「笔记」（Markdown 长文）两个页面，数据放同一张 `notes` 表；两台设备改了同一篇笔记时，服务器把被覆盖的旧内容存成「冲突副本」，不丢内容。顺带补上阶段 3 留下的两件事：被丢弃的改动要提示「已被永久清除」，以及打开「找回」选项导入时偶发的整体失败。

**Architecture:** 新表 `notes`（规格 5.3）按 `events` 的方式接入：公共字段、触发器、只给 SELECT、写入只走 `push_change` / `import_backup`。**冲突副本在 `push_change` 里做**：`sync_tables.copy_fields` 从阶段 1 起就预留了，`notes` 填 `{title,body,checklist}`；被覆盖的字段在这一列表里且新旧不同，就在同一个事务里插入一条副本笔记，结果里多一个 `copies` 计数。笔记编辑页自动保存，并把「打开时看到的 `rev`」作为 `base_rev` 交给 Repo，这样另一台设备的改动不会被悄悄盖掉。Markdown 用 `markdown-it`（关掉原始 HTML）渲染，再用 DOMPurify 净化。

**Tech Stack:** 同阶段 3。新增运行时依赖 `markdown-it`（14.x，MIT）、`dompurify`（3.x，Apache-2.0/MPL-2.0）；开发依赖 `@types/markdown-it`。

**Spec:** `docs/superpowers/specs/2026-11-05-productivity-app-design.md` §3.4、§4、§5.3、§7.1、§7.2、§8.1、§8.2、§8.4、§8.5、§10。

**项目根目录：** `C:\Users\Lenovo\Claude\productivity-app`，从 `main` 新开分支 `stage-4-notes`。**绝不在它的上一级运行 git。** 之前各阶段账本里的裁决继续有效：权限一律显式、security definer `set search_path = public, pg_temp`、已部署的 SQL 不改只加新 migration（本阶段的新文件 `supabase/migrations/20261129000100_notes.sql` 在部署前可以跨任务往里加）、每个内容列有 DEFAULT 且不 UNIQUE、内容 CHECK 写成 `purged_at is not null or (...)`、本机库升版时游标归零、编辑框只发改过的字段、vitest 一律 `--testTimeout=10000`。

## Global Constraints

- `notes` 字段：`kind`（`memo` 或 `note`）、`title`（可为空，备忘不显示标题输入）、`body`（Markdown 正文）、`checklist`（`[{id, text, done}]`，可为空）、`color`（可为空）、`pinned`、`labels`（文本数组）、`archived`、`origin`（可为空，`{source_table, source_id, source_label, overwritten_at}`）、`encrypted`（预留，默认 false，第一版不用）、`crypto`（预留，可为空，第一版不用）。（5.3、10）
- 备忘：页面顶部常驻输入框，回车保存；点卡片复制内容；可设颜色和置顶；一键升级成笔记，就是把 `kind` 改成 `note`。笔记：列表加编辑页，长篇 Markdown。（5.3）
- Markdown：CommonMark 加任务清单（勾选框可点击）。**禁止原始 HTML**，渲染前必须净化。（3.4）
- 正文就是纯 Markdown 文本，不存专用格式。（4）
- 冲突副本：修改时 `base_rev` 不等于当前 `rev`，被覆盖的字段是笔记的 `title`、`body`、`checklist` 且新旧不同，就在**同一个事务里**新建一条 `kind = note` 的笔记：标题是「冲突副本」加原标题和时间，正文是被覆盖的旧内容，`origin` 记录来源。副本是新 `id` 的普通插入，不再触发冲突判断；重复推送同一个 `op_id` 不产生第二份。（8.2、12）
- 对回收站里或已被清空的笔记的修改不应用，这次修改的内容存成冲突副本；已被清空的界面提示「已被永久清除」。（8.2）
- 同步后有冲突，界面提示「同步时发现 N 处冲突，已保存冲突副本」，并能点进去。（8.2）
- 导出：完整 JSON 含 `notes`（含回收站）；Markdown 压缩包：每篇笔记一个 `.md`（带 front matter），所有备忘合并到 `memos.md`，不含回收站。（7.1）
- 回收站界面接入备忘和笔记。（8.5）

## 本计划替你定下的事（规格没写，请重点看）

1. **颜色**只有 6 种：`red`、`orange`、`yellow`、`green`、`blue`、`purple`，`null` 是默认色。
2. **标签**：字符串数组，每个去掉首尾空白后不能为空，最多 50 个字符，同一条里不重复，最多 20 个。编辑时在一个输入框里用逗号（中英文都行）或空格分开。
3. **`checklist` 这一阶段界面不用**：列存在、会同步、会备份、会进冲突副本，但待办式清单写在正文里（`- [ ] 事项`），在预览里可以直接勾。
4. **`encrypted` 只能是 false，`crypto` 只能是 null**（数据库 CHECK）。以后做加密时用新 migration 放开。
5. **空内容**：备忘的输入框是空白时回车不保存；新建笔记在标题或正文第一次不为空时才真正建出记录，什么都没写就返回不留空笔记。这两条只是界面规则，数据库不拦（空笔记本身是合法数据）。
6. **冲突副本的标题**：`冲突副本：{原标题}（YYYY-MM-DD HH:MM）`。原标题为空时取旧正文的第一行，去掉首尾空白，截到 20 个字；还是空就写「无标题」。时间用推送那台设备的时区：推送时多带一个 `tz`（设备时区名），服务器认不出就用 UTC。副本的 `labels` 为空、不置顶、不归档、无颜色，`checklist` 是被覆盖的旧清单。
7. **哪些情况算冲突**：只看这次推送**带了**的字段。`title`、`body`、`checklist` 里有一个带了、`base_rev` 不对、旧值和新值不同，就把这三个字段的**旧值**整体存成一份副本（一次推送最多一份）。只改了置顶、颜色、标签、归档不算。
8. **笔记编辑页自动保存**：停止输入 0.8 秒后保存；按「返回」、页面切到后台、关闭编辑页时立即保存。只发改过的字段。保存用**打开时看到的 `rev`** 作为 `base_rev`（Repo 新增 `baseRev` 选项）。编辑页开着时另一台设备的改动到了：
   - 本机没有未保存的改动：直接换成新内容；
   - 本机有未保存的改动：保留本机的字，显示一行提示「这篇笔记在另一台设备上改过，保存后那边的版本会存成冲突副本」；
   - 新内容的标题和正文都和本机最后保存的一样（其实是自己的保存回来了，或者只是别的字段变了）：只更新记下的 `rev`。
9. **打开笔记**：正文不为空就先显示预览，空的直接进编辑。预览里的勾选框点一下就改正文里对应那一行的 `[ ]`/`[x]` 并立即保存。
10. **换行**：渲染时单个换行显示成换行（`breaks: true`），手机上随手写的几行不会挤成一段。数据本身仍是 CommonMark 文本。
11. **图片和链接**：第一版不存图片，Markdown 里的图片显示成一个链接（文字是图片的说明，没有就写「图片」），不去加载外部图片。链接在新窗口打开，带 `rel="noopener noreferrer"`。`javascript:`、`data:` 等危险链接不生效。
12. **排序**：备忘按置顶在前、再按新建时间从新到旧；笔记按置顶在前、再按修改时间从新到旧。归档的默认不显示，打开「显示归档」才列出。
13. **点备忘卡片复制正文**，提示「已复制」；复制失败提示「复制失败」。卡片右上角「⋯」打开操作：编辑、颜色、置顶/取消置顶、升级成笔记、归档/取消归档、删除。升级后跳到笔记页并打开它。
14. **同步提示**（补阶段 3 留下的 b）：引擎累计两种提示，直到用户点「知道了」才清零（只存在内存里，重新打开应用就没了，副本本身一直在笔记列表里）：
    - 「同步时发现 N 处冲突，已保存冲突副本」，带「查看」（打开笔记页，只列冲突副本）和「知道了」；
    - 「N 项改动没能上传：对应的记录已被永久清除」，带「知道了」。计入：推送得到 `dropped_purged` 的，和拉到墓碑时被丢掉的待上传操作。推到回收站里的记录（`dropped_trashed`）照旧不提示，笔记的那份内容已经在冲突副本里。
15. **导入撞车**（补阶段 3 留下的 a）：导入一条会成为「未删除」的单次例外时，如果云端已经有同一事项同一天、另一个 `id` 的未删除例外，这条跳过，计为 `occurrence_taken`，界面写「同一次已有较新的记录」，不再让整个导入回滚。
16. **导航**变成五项：待办、日历、备忘、笔记、设置。
17. **部署顺序**：先推数据库，再部署前端；所有设备都点「更新」。旧版本（阶段 3）不认识 `notes`，拉取时跳过这张表；新版本本机库升到 v4 时游标归零，会把笔记补下来。

## Review Focus

1. **两台设备离线改同一篇笔记的正文**：都同步后，一份是最后到达的内容，另一份在冲突副本里，`origin` 指向原笔记；只有一台改了就不产生副本。（Task 3、6）
2. **编辑页开着时另一台设备的改动到了**：没改过就换成新内容；改过就保留本机的字并提示，保存后对方的版本进冲突副本。（Task 6）
3. **恶意或古怪的 Markdown**：`<script>`、`<img src=x onerror=…>`、`[x](javascript:alert(1))`、来自导入文件或冲突副本的这些内容都显示成无害的文字或链接。（Task 1）
4. **很长的笔记**（10 万字）：打字时不卡，因为编辑时不渲染；预览渲染一次在 300 ms 以内。（Task 1、6）
5. **刚打完字马上离开**：按返回、切到后台（iPhone 上划走）、切换底部标签，刚打的字都已经保存。（Task 6）

---

### Task 1: Markdown 渲染与任务清单（纯函数）

**Files:**
- Create: `src/notes/markdown.ts`
- Modify: `package.json`（`npm install markdown-it dompurify`、`npm install -D @types/markdown-it`，锁定当时的 14.x / 3.x）
- Test: `tests/notes/markdown.test.ts`

**Interfaces:**
- Produces:
  - `renderMarkdown(src: string): string`：净化后的 HTML 字符串。`markdown-it` 选项 `{ html: false, breaks: true, linkify: false }`；任务清单项渲染成 `<input type="checkbox" data-task="N">`（N 从 0 起，按出现顺序），勾过的带 `checked`；图片渲染成链接（决定 11）；链接加 `target="_blank" rel="noopener noreferrer"`；最后过一遍 DOMPurify（只额外允许 `input` 的 `type`、`checked`、`data-task`，以及 `a` 的 `target`、`rel`）。
  - `toggleTask(src: string, index: number): string`：把第 `index` 个任务清单项的 `[ ]` 换成 `[x]`，或反过来，其他字符一个不动；`index` 不存在时原样返回。
  - `firstLine(body: string, max = 20): string`：第一行非空文字，去掉开头的 Markdown 标记（`#`、`>`、`-`、`*`、`+`、`1.`、`[ ]`、`[x]`），截到 `max` 个字符（按 code point 数）。列表页和冲突副本的标签都用它（服务器那份是 SQL 版，见 Task 3）。

- [ ] **Step 1: 写失败的测试**

```ts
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
  expect(html).not.toMatch(/<script|onerror=|href="javascript/i);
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
it('a 100k-character note renders in under 300 ms', () => { /* '段落文字。'.repeat(20000) 加若干标题和清单，取三次里最快的一次 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/notes --testTimeout=10000`。
- [ ] **Step 3: 实现。** 任务清单用一个 core rule：遍历 `inline` token，父级是 `list_item` 且内容以 `[ ] `、`[x] `、`[X] ` 开头的，把这三个字符换成一个 `html_inline` 的勾选框并记下序号（`html: false` 只挡来自源文本的 HTML，规则自己插入的 token 照常输出）。`toggleTask` 用同一个解析器：取第 `index` 个任务项所在的 `list_item` token 的 `map[0]`（源文件行号），在那一行上用 `/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/` 替换。图片用 `md.renderer.rules.image` 改成链接；链接的 `target`/`rel` 用 `link_open` 规则加。DOMPurify 用 `ALLOWED_ATTR` 加 `target`、`rel`、`checked`、`data-task`、`type`。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(notes): markdown rendering with task lists"`

---

### Task 2: `notes` 表、字段规则（云端 + 本机 + 备份三处一致）

**Files:**
- Create: `supabase/migrations/20261129000100_notes.sql`、`src/data/validate-note-fields.ts`
- Modify: `src/domain/types.ts`（`TableName` 加 `'notes'`，`TABLES` 加在 `todos` 后面、`events` 前面；`NoteFields`、`NoteRecord`、`NoteOrigin`、`NoteColor`）、`src/domain/tables.ts`（`TABLE_DEFAULTS.notes`）、`src/data/repo.ts`（`SPECS.notes`）、`src/backup/validate.ts`（`SUPPORTED_TABLES` 加 `notes`，`noteSchema`）
- Test: `tests/db/notes.test.ts`（新）、`tests/db/field-rules.test.ts`、`tests/data/validate-note-fields.test.ts`（新）、`tests/backup/validate.test.ts`、`tests/domain/tables.test.ts`

**Interfaces:**
- Produces:
  - `type NoteColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'`；`interface NoteOrigin { source_table: string; source_id: string; source_label: string; overwritten_at: string }`
  - `interface NoteFields { kind: 'memo' | 'note'; title: string; body: string; checklist: Step[]; color: NoteColor | null; pinned: boolean; labels: string[]; archived: boolean; origin: NoteOrigin | null; encrypted: boolean; crypto: null }`；`NewFields<'notes'>` = `Pick<NoteFields, 'kind'> & Partial<Omit<NoteFields, 'kind'>>`
  - `TABLE_DEFAULTS.notes = { kind: 'note', title: '', body: '', checklist: [], color: null, pinned: false, labels: [], archived: false, origin: null, encrypted: false, crypto: null }`（与 SQL 的 DEFAULT 一致）
  - `validateNoteFields(f: NoteFields): void`（不合格抛 `InvalidRecordError`，英文短句，不回显内容）；`NOTE_COLORS: readonly NoteColor[]`；`normaliseLabels(input: string): string[]`（按 `[,，\s]+` 切开、去空白、去重、保持顺序，供界面用）
  - SQL：表 `notes`；`sync_tables` 行 `('notes', '{title,body,checklist}')`；函数 `notes_labels_ok(jsonb) returns boolean`、`notes_origin_ok(jsonb) returns boolean`（`immutable`，供 CHECK 用）；`push_fields_problem` 重写，加 `notes` 的 JSON 形状检查（`checklist` 同 `todos.steps`，`labels`、`origin` 用上面两个函数）

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db/notes.test.ts（PGlite，沿用 tests/db 的 helper）
it('a signed-in user can only SELECT notes; writes go through push_change', async () => { /* direct insert/update as authenticated → permission denied */ });
it('an insert through push_change gets the defaults and a rev', async () => {
  const r = await push('notes', { kind: 'insert', id: N1, fields: { kind: 'memo', body: '买牛奶' } });
  expect(r.record).toMatchObject({ kind: 'memo', title: '', body: '买牛奶', checklist: [], color: null, pinned: false, labels: [], archived: false, origin: null, encrypted: false, crypto: null });
});
it('purge_expired resets a note to the defaults and keeps the tombstone', async () => { /* 同 events 的清理测试 */ });
it('pull_changes returns notes rows', async () => { /* … */ });
// tests/db/field-rules.test.ts：在已有的表驱动用例里加 notes，同一组值喂给 validateNoteFields、backup noteSchema、push_change 和表 CHECK，四处结论一致
const NOTE_CASES: [string, Record<string, unknown>, boolean][] = [
  ['memo with empty title', { kind: 'memo', title: '' }, true],
  ['unknown kind', { kind: 'todo' }, false],
  ['colour outside the six', { color: 'pink' }, false],
  ['labels with a blank one', { labels: ['工作', '  '] }, false],
  ['labels with a duplicate', { labels: ['工作', '工作'] }, false],
  ['a 51-character label', { labels: ['字'.repeat(51)] }, false],
  ['21 labels', { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }, false],
  ['checklist item without done', { checklist: [{ id: 'a', text: 'x' }] }, false],
  ['origin with an extra key', { origin: { source_table: 'notes', source_id: N1, source_label: 'a', overwritten_at: '2026-11-29T00:00:00Z', x: 1 } }, false],
  ['encrypted true', { encrypted: true }, false],
  ['crypto set', { crypto: {} }, false],
  ['body with U+0000', { body: 'a\u0000b' }, false],
];
// tests/data/validate-note-fields.test.ts
it('normaliseLabels splits on commas of both widths and spaces, trims and dedupes', () =>
  expect(normaliseLabels(' 工作，生活, 工作  读书 ')).toEqual(['工作', '生活', '读书']));
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db/notes.test.ts tests/db/field-rules.test.ts tests/data tests/backup tests/domain --testTimeout=10000`。
- [ ] **Step 3: 实现。** 表按 `events` 的写法（公共列、`_user_id_rev_idx`、同一个触发器函数、四条 RLS 策略、只 `grant select`）。内容列：`kind text not null default 'note'`、`title text not null default ''`、`body text not null default ''`、`checklist jsonb not null default '[]'`、`color text`、`pinned boolean not null default false`、`labels jsonb not null default '[]'`、`archived boolean not null default false`、`origin jsonb`、`encrypted boolean not null default false`、`crypto jsonb`。CHECK 一律 `purged_at is not null or (...)`，规则就是决定 1–4 和上面的用例；文本列沿用 000600 的「不含 U+0000」规则（PG 的 text 本身存不了，JSON 里的字符串要查）。`push_fields_problem` 是 `create or replace`，原有的 `todos.steps` 检查原样保留，权限照 000600 再写一遍。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(db): notes table with shared field rules"`

---

### Task 3: `push_change` 写冲突副本；导入撞车不再回滚

**Files:**
- Modify: `supabase/migrations/20261129000100_notes.sql`（追加两节：`push_change`、`import_backup`，都是 `create or replace`，并重新写权限）、`src/domain/types.ts`（`PushResult` 加 `copies?: number`）、`src/sync/supabase-cloud.ts`（`p_op` 多带 `tz: deviceTimeZone()`）、`src/ui/Settings.tsx`（`SKIP_TEXT` 加 `occurrence_taken: '同一次已有较新的记录'`）
- Test: `tests/db/notes-conflict.test.ts`（新）、`tests/db/import-backup.test.ts`、`tests/sync/supabase-cloud.test.ts`（如无则加到现有 cloud 测试文件）

**Interfaces:**
- Consumes: Task 2 的表和 `copy_fields`。
- Produces:
  - `push_change` 的结果多一个键 `copies`（0 或 1）；`p_op` 可带 `tz`（字符串，可缺）。其他行为与 000600 版完全一致。
  - 内部函数 `conflict_copy(p_uid uuid, p_table text, p_id uuid, p_old jsonb, p_tz text) returns void`（security definer，只给 `push_change` 用，`revoke` 掉所有人的执行权）：按决定 6 拼标题，插入副本。
  - `import_backup` 的 `skipped` 可能多一个 `occurrence_taken`。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db/notes-conflict.test.ts（PGlite；push() 帮手带 tz: 'Asia/Shanghai'）
it('a stale body edit keeps the old body as a conflict copy', async () => {
  const a = await push('notes', { kind: 'insert', id: N1, fields: { kind: 'note', title: '周报', body: 'v1' } });
  await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from phone' } });
  const r = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from pc' } });
  expect(r).toMatchObject({ status: 'applied', conflict: true, copies: 1 });
  const copies = await rows('notes', `origin is not null`);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toMatchObject({ kind: 'note', body: 'v2 from phone', labels: [], pinned: false,
    origin: { source_table: 'notes', source_id: N1, source_label: '周报' } });
  expect(copies[0].title).toMatch(/^冲突副本：周报（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/);
});
it('no copy when the overwritten value is the same, or only pinned/labels changed', async () => { /* copies 0 */ });
it('the title falls back to the first body line, then 无标题; the time is in the pushed tz, UTC when unknown', async () => { /* … */ });
it('replaying the same op_id returns the same result and makes no second copy', async () => { /* … */ });
it('a copy is a plain insert: editing the copy later never makes a copy of a copy', async () => { /* … */ });
it('an edit to a trashed note is dropped and its new content saved as a copy', async () => {
  // status dropped_trashed, copies 1, copy body = the dropped body, the trashed note unchanged
});
it('an edit to a purged note is dropped_purged and its content saved as a copy', async () => { /* label from the op's title, or the op body's first line */ });
it('an invalid field in a dropped edit makes no copy and still drops', async () => { /* … */ });
it('todos and events never get copies, even on a conflict', async () => { /* conflict true, copies 0 */ });
// tests/db/import-backup.test.ts
it('restore-purged: an override that would collide with a newer live one is skipped, not rolled back', async () => {
  // cloud: event E live, override n=0 tombstone, override n=1 live for the same date
  // file: E and the n=0 override (deleted_at null); import with restore on
  // → resolves; summary.skipped.occurrence_taken === 1; n=1 unchanged; other rows of the file imported
});
it('a trashed override in the file is restored even when the date is taken (it is not live)', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db --testTimeout=10000`。
- [ ] **Step 3: 实现 `push_change`。** 以 000600 版为底，只加：
  - 读 `p_op ->> 'tz'`，在 `pg_timezone_names` 里有才用，否则 `'UTC'`；
  - 在活记录的 update 分支里，`v_conflict` 为真、表的 `copy_fields` 与 `v_cols` 有交集、交集里有字段 `v_row -> f is distinct from v_fields -> f` 时，调用 `conflict_copy(..., v_row, ...)`，`v_copies := 1`；
  - 在 `dropped_trashed`、`dropped_purged` 两个分支里，`v_kind` 是 insert 或 update、`copy_fields` 与这次带的键有交集、`push_fields_problem` 对这些键没意见、且至少一个和 `v_row` 里的值不同时，用 `v_row || (只取 copy_fields 的 v_fields)` 调用 `conflict_copy`；
  - 结果加 `'copies', v_copies`（默认 0）。
  `conflict_copy` 里副本的 `id` 用 `gen_random_uuid()`，`created_at` 用 `now()`，原标题按决定 6 取（第一行的规则和 Task 1 的 `firstLine` 一致：去掉同样的开头标记，按字符截 20）。
- [ ] **Step 4: 实现 `import_backup`。** 以 000100_recurrence 版为底，只加：`event_overrides` 的行在「新增」或「找回」前，如果这条导入后不在回收站（文件里 `deleted_at` 为空），而云端已有同一用户、同一 `event_id`、同一 `occurrence_date`、未删除未清空、`id` 不同的例外，就跳过并计入 `occurrence_taken`。
- [ ] **Step 5: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 6: 提交**：`git commit -m "feat(db): conflict copies for notes; import skips taken occurrences"`

---

### Task 4: 本机库 v4、Repo 的 `baseRev`、同步提示的计数

**Files:**
- Modify: `src/data/local-db.ts`（`SCHEMA_VERSION = 4`，升级时 `oldVersion >= 1 && oldVersion < 4` 游标归零）、`src/data/repo.ts`（`update` 的第四个参数）、`src/sync/engine.ts`（提示计数）
- Test: `tests/data/local-db-upgrade.test.ts`、`tests/data/repo.test.ts`、`tests/sync/engine.test.ts`（或现有的同步测试文件）、`tests/sync/notes-convergence.test.ts`（新，PGlite 里两台设备）

**Interfaces:**
- Consumes: Task 2 的类型和 `TABLES`、Task 3 的 `copies`。
- Produces:
  - `Repo.update<T>(t, id, changes, o?: { baseRev?: number })`：排队的 `base_rev` = `Math.min(o.baseRev, 当前 rev)`；没给时同以前。
  - `SyncReport` 加 `copies: number`、`lost: number`；`SyncStatus` 加 `notices: { copies: number; lost: number }`（跨多次同步累加）；`SyncEngine.dismissNotices(kind: 'copies' | 'lost'): void`（清零那一种并通知订阅者）。
  - `lost` 计入：`dropped_purged` 的推送，加上拉到墓碑时被删掉的待上传操作。`dropped_trashed` 不计。

- [ ] **Step 1: 写失败的测试**

```ts
it('upgrading a v3 database adds the notes store and resets the cursor, keeping everything else', async () => { /* 用 tests/helpers 造一个 v3 库 */ });
it('update with baseRev queues that rev, never a higher one than stored', async () => {
  // stored rev 7; update(..., { baseRev: 5 }) → queued base_rev 5; update(..., { baseRev: 9 }) → 7
});
it('a stale-base note edit from one device leaves a copy that reaches both devices', async () => {
  // devices A and B both pull note N (rev r); A updates body and syncs; B updates body with baseRev r and syncs;
  // both sync again → both have N with B's body and one copy with A's body
});
it('notices add up across runs until dismissed', async () => {
  // run 1: one conflict copy; run 2: one more → notices.copies 2; dismissNotices('copies') → 0, lost untouched
});
it('a dropped_purged push and a pulled tombstone that discards two queued ops count 3 lost; dropped_trashed counts none', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/data tests/sync --testTimeout=10000`。
- [ ] **Step 3: 实现。** 引擎把每次运行的 `report.copies`、`report.lost` 加进 `notices`，在运行结束的那次 `setStatus` 里一起发出；`applyPage` 现在返回的 `dropped` 就是拉取时的 `lost`。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(sync): notes store, baseRev on update, conflict and lost notices"`

---

### Task 5: 备忘页

**Files:**
- Create: `src/ui/MemosPage.tsx`、`src/ui/NoteActions.tsx`（「⋯」操作面板，笔记编辑页也用）
- Modify: `src/ui/Shell.tsx`（五项导航；`openNote(id: string | 'new')` 和笔记页的筛选状态放在 Shell）、`src/ui/styles.css`（卡片、六种颜色的浅色和深色值）
- Test: `tests/ui/memos-page.test.tsx`（新）、`tests/ui/app.test.tsx`（导航五项）

**Interfaces:**
- Consumes: Task 2 的 `NoteRecord`、`NOTE_COLORS`；`useLiveRecords`。
- Produces:
  - `MemosPage({ services, onOpenNote }: { services: Services; onOpenNote: (id: string) => void })`
  - `NoteActions({ note, repo, onEdit?, onUpgrade?, onClose })`：按钮依次为 编辑（有 `onEdit` 才显示）、颜色（六色加「默认」）、置顶/取消置顶、升级成笔记（仅备忘，有 `onUpgrade` 才显示）、归档/取消归档、删除。每项都只发改动的那一个字段。

- [ ] **Step 1: 写失败的测试**

```tsx
it('typing and pressing Enter saves a memo; a blank one is not saved', async () => {
  await userEvent.type(screen.getByLabelText('记一句'), '  {Enter}');
  expect(await repo.list('notes')).toEqual([]);
  await userEvent.type(screen.getByLabelText('记一句'), '买牛奶{Enter}');
  expect(await repo.list('notes')).toMatchObject([{ kind: 'memo', body: '买牛奶', title: '' }]);
  expect(screen.getByLabelText('记一句')).toHaveValue('');
});
it('pinned memos come first, then newest first; archived ones only with 显示归档', async () => { /* … */ });
it('tapping a card copies its body and says 已复制', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  await userEvent.click(screen.getByText('买牛奶'));
  expect(writeText).toHaveBeenCalledWith('买牛奶');
  expect(await screen.findByRole('status')).toHaveTextContent('已复制');
});
it('a failed copy says 复制失败', async () => { /* writeText rejects */ });
it('⋯ → 置顶 sends only pinned; 颜色 → 蓝 sends only color', async () => { /* spy repo.update, check the patch */ });
it('⋯ → 编辑 changes the body with baseRev of the opened version; an empty body is refused', async () => { /* … */ });
it('⋯ → 升级成笔记 sets kind to note and opens it', async () => { /* onOpenNote called with the id */ });
it('⋯ → 删除 moves it to the trash', async () => { /* … */ });
it('the bottom navigation has 待办 日历 备忘 笔记 设置 and fits 360px', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 卡片显示纯文本（保留换行，最多 6 行，多的用省略号），不渲染 Markdown。输入框 `aria-label="记一句"`，单行，`enterKeyHint="done"`。提示用一个 `role="status"` 的小条，2 秒后消失。编辑用一个小弹窗（`textarea` + 保存/取消），Escape 关闭。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): memos page"`

---

### Task 6: 笔记列表和编辑页

**Files:**
- Create: `src/ui/NotesPage.tsx`（列表）、`src/ui/NoteEditor.tsx`（编辑页）、`src/ui/useAutosave.ts`
- Modify: `src/ui/Shell.tsx`（接上 Task 5 留的 `openNote` 和筛选）、`src/ui/styles.css`（Markdown 预览的排版、勾选框的点击区域至少 44px 高）
- Test: `tests/ui/notes-page.test.tsx`、`tests/ui/note-editor.test.tsx`（新）

**Interfaces:**
- Consumes: Task 1 的 `renderMarkdown`、`toggleTask`、`firstLine`；Task 2 的 `normaliseLabels`；Task 4 的 `update(..., { baseRev })`；Task 5 的 `NoteActions`。
- Produces:
  - `NotesPage({ services, filter, onFilterChange, openId, onOpen })`：`filter` 是 `{ label: string | null; conflicts: boolean; archived: boolean }`；`openId` 为某篇的 id 或 `'new'` 时显示编辑页，否则显示列表。
  - `NoteEditor({ repo, noteId, onClose })`：`noteId` 为 `null` 表示新建。
  - `useAutosave(save: () => Promise<void>, deps, delayMs = 800): { flush(): Promise<void>; state: 'idle' | 'saving' | 'saved' | 'failed' }`：`visibilitychange` 变成 hidden、`pagehide`、卸载时自动 `flush`。

- [ ] **Step 1: 写失败的测试**

```tsx
// notes-page.test.tsx
it('lists notes pinned first then by updated_at; a note without title shows its first line; memos are not listed', async () => { /* … */ });
it('label chips filter the list; 冲突副本 shows only notes with origin, each marked 冲突副本', async () => { /* … */ });
it('新建笔记 then 返回 without typing leaves no note behind', async () => { /* … */ });
// note-editor.test.tsx（fake timers 控制 0.8 秒）
it('typing saves after 0.8 s; the first save creates the note, later ones send only what changed', async () => {
  // type title → create with { kind:'note', title }; type body → update with { body } only
});
it('返回 right after typing saves at once', async () => { /* no timer advance; onClose after the write */ });
it('the page going hidden saves at once', async () => { /* dispatch visibilitychange with document.visibilityState 'hidden' */ });
it('saves pass the rev the editor last saw as baseRev', async () => { /* spy update → { baseRev: 3 } */ });
it('a remote change while clean replaces the text', async () => {
  // open N (rev 3); repo record changes to body 'remote' with rev 5 (simulate pull) → textarea shows 'remote'; next save baseRev 5
});
it('a remote change while dirty keeps the typed text, shows the notice, and the next save still uses the old rev', async () => {
  expect(await screen.findByText('这篇笔记在另一台设备上改过，保存后那边的版本会存成冲突副本')).toBeInTheDocument();
});
it('the own save coming back (same title and body, higher rev) only moves the rev', async () => { /* no notice, text unchanged */ });
it('opens in preview when the body is not empty, in edit mode when it is', async () => { /* … */ });
it('clicking a preview checkbox toggles that line in the body and saves at once', async () => {
  // body '- [ ] a\n- [ ] b'; click data-task=1 → update { body: '- [ ] a\n- [x] b' }
});
it('标签 input stores normalised labels', async () => { /* '工作，生活 工作' → ['工作','生活'] */ });
it('a local write failure shows 保存失败 and keeps the text', async () => { /* … */ });
it('typing into a 100k-character body does not render markdown', async () => { /* spy renderMarkdown not called in edit mode */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 编辑页顶部：「返回」、标题输入（`aria-label="标题"`）、「编辑/预览」切换、「⋯」（`NoteActions`，不显示「编辑」和「升级」）。下面是正文 `textarea`（`aria-label="正文"`）或预览，再下面是「标签」输入和保存状态（「保存中…」/「已保存」/「保存失败」）。远端改动按决定 8 的三种情况处理，判断依据是「记下的最后保存值」和「记下的 `rev`」，不是界面上的当前文字。预览用 `dangerouslySetInnerHTML={{ __html: renderMarkdown(body) }}`，在容器上用一个 `click` 监听找 `data-task`。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): notes list and editor with autosave and preview"`

---

### Task 7: 同步提示、回收站、导出

**Files:**
- Modify: `src/ui/SyncBanner.tsx`（两条可关闭的提示）、`src/ui/Shell.tsx`（「查看」→ 笔记页，`conflicts: true`）、`src/ui/TrashSection.tsx`（「备忘」「笔记」两组）、`src/ui/Settings.tsx`（Markdown 压缩包用真实的 `notes`）
- Test: `tests/ui/sync-banner.test.tsx`、`tests/ui/trash.test.tsx`、`tests/ui/settings.test.tsx`、`tests/backup/export-json.test.ts`、`tests/backup/import.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `notices` 和 `dismissNotices`；Task 2 的类型。
- Produces: `SyncBanner({ status, onShowConflicts, onDismiss })`。

- [ ] **Step 1: 写失败的测试**

```tsx
it('shows 同步时发现 2 处冲突，已保存冲突副本 with 查看 and 知道了', async () => {
  // 查看 → onShowConflicts; 知道了 → onDismiss('copies')
});
it('shows 3 项改动没能上传：对应的记录已被永久清除 with 知道了', async () => { /* onDismiss('lost') */ });
it('the trash lists 备忘 and 笔记 with their text, and restores them', async () => { /* memo shows body first line, note its title or first line */ });
it('the Markdown zip contains the live notes and memos, not the trashed ones', async () => { /* unzip, check notes/…md and memos.md */ });
it('a full backup carries notes (trashed included) and imports back as all skipped', async () => { /* … */ });
it('the import result shows 同一次已有较新的记录 for occurrence_taken', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui tests/backup --testTimeout=10000`。
- [ ] **Step 3: 实现。** 提示放在同步状态那一行下面，各占一行，按钮至少 44px 高。回收站里的笔记标题按 `title` → `firstLine(body)` → 「无标题」取。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): sync notices, notes in trash and exports"`

---

### Task 8: 部署与真机检查（需要用户本人）

**Files:**
- Modify: `docs/superpowers/plans/verification.md`（加「阶段 4」一节）

> **部署顺序（重要）：**① `npx supabase db push --remote`（只有 `20261129000100_notes.sql`）；② 把 `stage-4-notes` 快进合并到 `main` 并推送；③ 每台设备都点「更新」（Windows 先关掉其他标签页），等它重新下载完。不要把前端回滚到旧版本。

- [ ] **Step 1: iPhone（主屏幕打开）和 Windows 浏览器各过一遍，结果记进 `verification.md`：**
  1. 更新后原有待办、事项、天气都在，没有「同步失败」；底部导航五项，360px 宽不挤。
  2. 备忘：输入一句回车保存；点卡片能复制（粘贴到别处确认）；改颜色、置顶，另一台设备一致。
  3. 备忘升级成笔记后，出现在笔记页并打开。
  4. 笔记：写一篇带标题、列表、`- [ ]` 清单和链接的笔记；预览里勾选清单，回到编辑看到 `[x]`；链接在新窗口打开。
  5. 刚打完字马上点「返回」，或在 iPhone 上直接划回主屏幕，再打开内容都在。
  6. 两台设备都断网，改同一篇笔记的正文；恢复后出现「同步时发现 1 处冲突，已保存冲突副本」，点「查看」能看到副本，两边内容都在。
  7. 电脑上开着一篇笔记不动，手机改它并同步：电脑上点「立即同步」后文字跟着变。再来一次：电脑断网后打几个字，手机改同一篇并同步，电脑联网同步 → 电脑上保留自己打的字，同步后出现冲突提示，副本里是手机的版本。
  8. 标签：给两篇笔记加标签，点标签只列出那几篇；归档后默认看不到，「显示归档」能看到。
  9. 删除备忘和笔记进回收站，恢复后回来。
  10. 导出 Markdown 压缩包，里面有笔记的 `.md` 和 `memos.md`；导出完整备份再导入，全部「跳过」。
  11. 手机断网，给一篇笔记加一个标签，等两秒再改正文；电脑同时改同一篇的正文并同步；手机联网同步 → 出现冲突副本，两边的正文都在。
- [ ] **Step 2: 提交**：`git add docs/superpowers/plans/verification.md && git commit -m "docs: stage 4 verification results"`
