# 阶段 6：全局搜索 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 顶部加一个搜索框，在本机数据里搜待办、目标、日历事项、备忘、笔记、日记，结果按模块分组、高亮命中处，点一下跳到那一项。

**Architecture:** 纯前端，没有数据库改动，也没有本机库升版。匹配规则写成纯函数（`src/search/`），`repo.search` 把它接到本机的有效记录上；界面是顶栏里的搜索框加一个结果面板；Shell 负责把一条结果变成「切到哪一页、打开哪一项」。

**Tech Stack:** 同阶段 5，没有新依赖（`Intl.Segmenter` 是浏览器自带的）。

**Spec:** `docs/superpowers/specs/2026-11-05-productivity-app-design.md` §9（全局搜索）、§12（搜索的自动测试）。

**项目根目录：** `C:\Users\Lenovo\Claude\productivity-app`，从 `main` 新开分支 `stage-6-search`。**绝不在它的上一级运行 git**（git 一律 `git -C <项目根目录>` 或先进入项目根目录）。之前各阶段的裁决继续有效；vitest 一律 `--testTimeout=10000`；界面文字是中文，按本计划给的原文写。

## Global Constraints

- 在本机数据上搜，不走服务器，离线可用。（9）
- 范围：待办、目标（含小步骤）、日历事项（标题和备注）、备忘、笔记、日记。**不搜回收站。**（9）
- 匹配：搜索词和被搜内容都做 Unicode NFKC 规范化（统一全角半角）并转小写；搜索词按空白分成多个词，**每个词都必须作为子串出现**；不建索引。（9）
- 结果按模块分组，组内按 `updated_at` 从新到旧，显示命中的片段并高亮，点击跳到对应项目。（9）
- 入口是顶部的搜索框；数据层接口是 `search(query, options)`（阶段 1 已定形状，本阶段实现）。（9）
- 自动测试至少覆盖：全角半角、大小写、多个词都要出现、不搜回收站。（12）

## 本计划替你定下的事（规格没写，请重点看）

1. **搜哪些字段**：待办和目标——`title`、`note`、每个小步骤的 `text`；日历事项——`title`、`note`；备忘——`body`；笔记——`title`、`body`、清单每项的 `text`、`labels`；日记——`body` 和日期本身（搜 `2026-11-30` 能找到那天）。日历的「仅这一次」改动（`event_overrides`）**不搜**，只搜事项本身。
2. **「每个词都要出现」以一条记录为单位**：词可以分别出现在这条记录的不同字段里（比如一个词在标题、一个在正文）。
3. **已完成的待办、已完成的目标、已归档的备忘和笔记也搜**，结果上标「已完成」「已归档」；冲突副本就是普通笔记，照常搜到。回收站里的和已被清空的不搜。
4. **分组和顺序**固定为：待办、目标、日历、备忘、笔记、日记。每组最多显示 20 条，多出的显示「还有 N 条」，点它展开这一组的全部。没有结果时显示「没有找到」。
5. **每条结果的样子**：第一行是标题（待办/目标/事项/笔记的标题；备忘和没标题的笔记用正文第一行；日记用日期；事项后面加开始日期），第二行是片段：在标题以外的文字里，从第一个命中处往前留 10 个字、总长约 60 个字，前后被截掉的地方加「…」；标题以外没有命中时，片段就是正文开头。标题和片段里所有词的所有命中处都高亮（`<mark>`）。
6. **高亮的位置**：匹配在「整段规范化后」的文字上做；为了把命中位置换回原文，只对**要显示出来的那几十条**按字素（`Intl.Segmenter`，`granularity: 'grapheme'`）逐个规范化、记下对应关系。这样全角「ＡＢＣ」能被「abc」搜到并高亮原文的「ＡＢＣ」。
7. **速度**：输入停 150 毫秒后才搜；每条记录规范化后的文字按 `(id, rev)` 缓存，记录没变就不重算。目标：三年的数据（约 1000 篇日记、各几千字，加上其他记录）一次搜索 50 毫秒以内。
8. **搜索框**：在顶栏最前面，占满剩余宽度，占位文字「搜索」，右边有清空按钮「×」（`aria-label="清空搜索"`）。输入不为空时，页面内容的位置换成结果面板；清空或按 Esc 回到原来的页面。
9. **点一条结果**：结果面板关掉（搜索框里的字保留，再点搜索框会重新显示结果），然后：
   - 待办：切到「待办」页的「近期」，打开这条的编辑框并滚动到它；它已完成时先打开「显示已完成」。
   - 目标：切到「待办」页的「目标」，滚动到这张目标卡并短暂高亮（2 秒）；已完成的目标先展开「已完成的目标」。
   - 日历事项：日历切到事项开始那天，打开事项编辑框（重复事项打开整个系列）。
   - 备忘：切到「备忘」页，打开这条备忘的编辑框；已归档的先打开「显示已归档」。
   - 笔记：切到「笔记」页并打开这篇。
   - 日记：切到「日记」页的那一天。
   离开当前页时，打开着的编辑框照常立即保存（各编辑框卸载时已经会保存）。
10. **结果跟着数据变**：面板开着时，本机数据变了（同步拉下来、别的标签页写入）就重新搜一次（同样受 150 毫秒合并）。

## Review Focus

1. **全角、大小写、组合字符混在一起**：「ＡＢＣ」「Ａbc」「abc」互相能搜到；全角空格（U+3000）也算分隔；「é」的两种写法互相能搜到；高亮落在原文正确的字上，不会错位或切断一个汉字或表情。（Task 1）
2. **很长、很多**：一万字的日记命中在中间时片段取在命中处而不是开头；1000 篇日记一次搜索 50 毫秒以内（测试里用最好的一次，先预热）。（Task 1、2）
3. **特殊输入**：只输入空格时什么都不搜也不显示面板；正则特殊字符（`.*+?()[]\`）按普通字符匹配；很长的搜索词（超过 200 字）不卡。（Task 1、2）
4. **删除和清空**：回收站里的、已被清空的（墓碑）都不出现；面板开着时把一条结果删掉，它从结果里消失。（Task 1、2）
5. **跳转时不丢字**：正在写笔记或日记时去搜索并点一条结果，原来那篇的内容已保存。（Task 3）

---

### Task 1: 匹配规则（纯函数）和 `repo.search`

**Files:**
- Create: `src/search/normalize.ts`、`src/search/search.ts`
- Modify: `src/data/repo.ts`（`SearchHit`、`SearchOptions` 扩展；`search` 实现）
- Test: `tests/search/normalize.test.ts`、`tests/search/search.test.ts`、`tests/data/repo-search.test.ts`（新）；`tests/data/repo.test.ts:511` 的「returns nothing yet」那条删掉（返回形状改了，见下）

**Interfaces:**
- Produces:
  - `normalize(s: string): string`（`s.normalize('NFKC').toLowerCase()`）；`queryTerms(q: string): string[]`（规范化后按 `/\s+/` 分，去空串，去重）
  - `highlightRanges(text: string, terms: string[]): [number, number][]`（原文里的半开区间，按开始位置排序、重叠的合并；按字素映射，决定 6）
  - `type SearchGroup = 'todo' | 'goal' | 'event' | 'memo' | 'note' | 'journal'`；`SEARCH_GROUPS: readonly SearchGroup[]`（决定 4 的顺序）
  - `interface SearchHit { table: TableName; id: string; group: SearchGroup; title: string; titleRanges: [number, number][]; snippet: string; snippetRanges: [number, number][]; updated_at: string; date: string | null; status: 'done' | 'archived' | null }`（`date`：事项的开始日期 `YYYY-MM-DD`、日记的日期，其他为 null）
  - `interface SearchOptions { limit?: number }`（每组最多返回几条，默认不限）
  - `searchRecords(data: SearchData, q: string, o?: SearchOptions): { hits: SearchHit[]; totals: Record<SearchGroup, number> }`，`SearchData = { todos; events; notes; journal }`（各为有效记录数组）；结果先按 `SEARCH_GROUPS` 顺序、组内按 `updated_at` 新到旧
  - `Repo.search(q: string, o?: SearchOptions): Promise<{ hits: SearchHit[]; totals: Record<SearchGroup, number> }>`（读四张表的有效记录，交给 `searchRecords`；缓存见决定 7）

- [ ] **Step 1: 写失败的测试**

```ts
// tests/search/normalize.test.ts
it('NFKC and lower case make full-width, half-width and case the same', () => {
  expect(normalize('ＡＢＣ　１２３')).toBe('abc 123');
});
it('queryTerms splits on any white space, the ideographic space too, and drops empties', () => {
  expect(queryTerms('  买　牛奶  Milk ')).toEqual(['买', '牛奶', 'milk']);
  expect(queryTerms(' \u3000 ')).toEqual([]);
});
it('highlightRanges maps matches back onto the original text', () => {
  expect(highlightRanges('买ＡＢＣ牛奶', ['abc'])).toEqual([[1, 4]]);
  expect(highlightRanges('cafe\u0301 café', ['café'])).toEqual([[0, 5], [6, 10]]);
  expect(highlightRanges('a.b a*b', ['.'])).toEqual([[1, 2]]);
  expect(highlightRanges('😀abc😀', ['abc'])).toEqual([[2, 5]]);
});
// tests/search/search.test.ts
it('every term must appear, in any field of the record', () => { /* title 有「周报」、note 有「周五」→ 「周报 周五」命中；「周报 周六」不命中 */ });
it('full-width, half-width and case all match', () => { /* 记录「ＰＷＡ 部署」被「pwa」「Pwa」「ｐｗａ」都搜到 */ });
it('does not search the trash or purged tombstones', () => { /* deleted_at 有值、purged_at 有值的都不在结果里 */ });
it('searches the fields of decision 1 and nothing else', () => {
  // goal step text, event note, memo body, note title/body/checklist/labels, journal body and date: hit
  // event_overrides are not in SearchData; a todo's priority word 'high' does not match
});
it('groups in the fixed order, newest first inside a group, with totals and the per-group limit', () => { /* … */ });
it('done todos and goals say done; archived memos and notes say archived', () => { /* status */ });
it('the snippet sits around the first hit outside the title, with … where text was cut', () => {
  // 一万字的正文，命中在第 5000 字附近 → snippet 以 '…' 开头、含命中词、长约 60；snippetRanges 指向它
});
it('a blank query or one of only spaces returns nothing', () => { /* … */ });
it('regex characters are plain text', () => { /* 'a.b' 不匹配 'axb' */ });
it('1000 journal entries of a few thousand characters are searched in under 50 ms', () => { /* 预热一次，取 3 次里最快的 */ });
// tests/data/repo-search.test.ts（真的 IndexedDB 假实现，同现有 repo 测试）
it('repo.search reads the live records of todos, events, notes and journal', () => { /* 删掉一条后不再出现 */ });
it('repo.search reuses the normalized text of a record until its rev changes', () => { /* 改一条后能搜到新内容 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/search tests/data/repo-search.test.ts --testTimeout=10000`。
- [ ] **Step 3: 实现。** `normalize.ts` 放 `normalize`、`queryTerms`、`highlightRanges`；`search.ts` 放 `searchRecords`、分组、片段（决定 5）。每条记录的可搜文字是决定 1 的字段用 `'\n'` 连起来；「每个词都要出现」在规范化后的整段上用 `includes` 判断。`highlightRanges` 只用于要显示的标题和片段。缓存（决定 7）放在 `repo.ts` 的 `search` 里一个以 `id` 为键、记着 `rev` 的 `Map`。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(search): local search with NFKC matching"`

---

### Task 2: 搜索框和结果面板

**Files:**
- Create: `src/ui/SearchBox.tsx`、`src/ui/SearchResults.tsx`
- Modify: `src/ui/Shell.tsx`（顶栏放搜索框；查询不为空且面板打开时，`main.content` 里显示结果面板代替当前页）、`src/ui/styles.css`（顶栏搜索框、结果分组、`mark`、窄屏）
- Test: `tests/ui/search.test.tsx`（新）、`tests/ui/app.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `Repo.search`、`SearchHit`、`SEARCH_GROUPS`。
- Produces:
  - `SearchBox({ value, onChange, onFocus, onClear }: { value: string; onChange: (q: string) => void; onFocus: () => void; onClear: () => void })`
  - `SearchResults({ services, query, onOpen }: { services: Services; query: string; onOpen: (hit: SearchHit) => void })`
  - 分组标题：待办、目标、日历、备忘、笔记、日记；「还有 N 条」；「没有找到」；状态标签「已完成」「已归档」

- [ ] **Step 1: 写失败的测试**

```tsx
it('typing shows grouped results after 150 ms; clearing or Esc goes back to the page', async () => { /* fake timers */ });
it('a query of only spaces shows no panel', async () => { /* … */ });
it('groups appear in the order 待办 目标 日历 备忘 笔记 日记, each with at most 20 and 还有 N 条 that expands', async () => { /* … */ });
it('hits are highlighted with mark in the title and the snippet', async () => {
  // 记录「ＰＷＡ 部署」，搜「pwa」→ <mark>ＰＷＡ</mark>
});
it('shows 没有找到 when nothing matches', async () => { /* … */ });
it('the results follow the data: a hit deleted while the panel is open disappears', async () => { /* … */ });
it('done and archived hits are labelled 已完成 and 已归档', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui/search.test.tsx --testTimeout=10000`。
- [ ] **Step 3: 实现。** 搜索在 `SearchResults` 里做：查询变了等 150 毫秒；`repo.onChange` 和同步状态变化也触发一次重新搜索（同样合并）；用序号丢掉过期的结果。高亮按 `titleRanges` / `snippetRanges` 切成文字和 `<mark>`，不用 `innerHTML`。窄屏上搜索框占满顶栏第一行，「退出登录」等挤到右边或换行，不出现横向滚动。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): search box and grouped results"`

---

### Task 3: 点结果跳到那一项

**Files:**
- Modify: `src/ui/Shell.tsx`（`openHit(hit: SearchHit)`）、`src/ui/TodosPage.tsx`（`focus?: { id: string; seq: number }` 打开并滚到某条待办或目标）、`src/ui/GoalCard.tsx`（高亮）、`src/ui/MemosPage.tsx`（`openMemo?: { id: string; seq: number }`）、`src/ui/styles.css`
- Test: `tests/ui/search-open.test.tsx`（新）、`tests/ui/todos-page.test.tsx`、`tests/ui/memos-page.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `onOpen(hit)`；Shell 现有的 `setDay`、`setEditing`、`setOpenNoteId`、`setJournalDate`、`openTab`。
- Produces: `TodosPage` 多一个 `focus?: { id: string; seq: number }`；`MemosPage` 多一个 `openMemo?: { id: string; seq: number }`（`seq` 每次点结果加一，同一条点两次也会再跳一次）。

- [ ] **Step 1: 写失败的测试**

```tsx
it('a todo hit opens 待办 → 近期 with that todo in its editor, turning on 显示已完成 for a done one', async () => { /* … */ });
it('a goal hit opens 目标 and marks that card for 2 s, opening 已完成的目标 for a done goal', async () => { /* … */ });
it('an event hit opens the calendar on its start day with the event editor; a repeating one opens the series', async () => { /* … */ });
it('a memo hit opens 备忘 with that memo in its editor, showing archived ones when needed', async () => { /* … */ });
it('a note hit opens the note; a journal hit opens 日记 on that day', async () => { /* … */ });
it('opening a hit while a note has unsaved text saves that text first', async () => { /* 打字后不等 0.8 秒就点结果 → 原笔记已保存 */ });
it('after opening a hit the query stays; focusing the box shows the results again', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 按决定 9。滚动用 `scrollIntoView({ block: 'center' })`（jsdom 里打桩）。跳过去时如果那条已经不在了（刚被另一台设备删掉），停在那一页，不报错。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): open a search hit where it lives"`

---

### Task 4: 部署与真机检查（需要用户本人）

**Files:**
- Modify: `docs/superpowers/plans/verification.md`（加「阶段 6」一节）

> **部署：** 这一阶段没有数据库改动，不需要 `db push`。把 `stage-6-search` 快进合并到 `main` 并推送，Cloudflare 自动部署；每台设备点「更新」。

- [ ] **Step 1: iPhone（主屏幕打开）和 Windows 浏览器各过一遍，结果记进 `verification.md`：**
  1. 顶栏有搜索框，窄屏上不挤、不出现横向滚动。
  2. 搜一个待办、一个目标的小步骤、一个事项的备注、一条备忘、一篇笔记的正文、一篇日记，都能找到，按模块分组，命中处高亮。
  3. 全角「ＡＢＣ」和半角「abc」、大小写互相能搜到；两个词用空格隔开时，两个都出现才算。
  4. 回收站里的东西搜不到。
  5. 点每一类结果都能跳到对应的地方（待办打开编辑框、目标卡高亮、事项打开编辑框、备忘打开、笔记打开、日记到那一天）。
  6. 正在写笔记时去搜索并点一条结果，回到那篇笔记，刚才写的字都在。
  7. 断网时也能搜。
- [ ] **Step 2: 提交**：`git add docs/superpowers/plans/verification.md && git commit -m "docs: stage 6 verification results"`
