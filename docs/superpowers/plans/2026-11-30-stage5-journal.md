# 阶段 5：日记 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增「日记」：每天最多一篇 Markdown 日记。两台设备离线各写了同一天，服务器自动把后到的接在已有正文后面（中间一条分隔线），不丢内容，仍是一天一篇。日历上有日记的日子显示小标记，可以跳到当天日记。

**Architecture:** 新表 `journal`（规格 5.4）按 `notes` 的方式接入，部分唯一索引保证每个用户每天最多一篇有效日记。**日记的 `id` 由（用户，日期）确定地算出**（同阶段 3 的单次例外，沿用 `uuidV5`，被删掉的往后顺延），所以两台设备离线写同一天通常是同一个 `id`；`push_change` 对日记的「新增」先看这一天有没有有效日记，有就把新正文接到后面，而不是覆盖。万一两边算出的 `id` 不同（一边知道旧的那篇进了回收站，另一边不知道），服务器同样合并到已有那篇，客户端丢掉自己本地那条、改认那一篇。冲突副本（阶段 4）扩展到日记的 `body`，标签用日期。

**Tech Stack:** 同阶段 4，没有新依赖。

**Spec:** `docs/superpowers/specs/2026-11-05-productivity-app-design.md` §4、§5.1（日历标记）、§5.4、§7.1、§7.2（日期被占用时跳过并列出）、§8.2（日记同日合并、冲突副本用日期）、§8.5、§10。

**项目根目录：** `C:\Users\Lenovo\Claude\productivity-app`，从 `main` 新开分支 `stage-5-journal`。**绝不在它的上一级运行 git**（当前会话的工作目录是上一级 `C:\Users\Lenovo\Claude`，git 命令一律用 `git -C <项目根目录>` 或先进入项目根目录）。之前各阶段的裁决继续有效：权限一律显式、security definer `set search_path = public, pg_temp`、已部署的 SQL 不改只加新 migration（本阶段新文件 `supabase/migrations/20261201000100_journal.sql`，部署前可以跨任务往里加）、每个内容列有 DEFAULT 且不 UNIQUE、内容 CHECK 写成 `purged_at is not null or (...)`、SQL 里的不可见空白字符一律写成转义、本机库升版时游标归零、编辑框只发改过的字段、vitest 一律 `--testTimeout=10000`。

## Global Constraints

- `journal` 字段：`date`（`YYYY-MM-DD`）、`body`（Markdown 正文）、`encrypted` / `crypto`（预留，同 5.3，第一版不使用）。（5.4、10）
- 数据库用部分唯一索引保证每天最多一篇：`UNIQUE (user_id, date) WHERE deleted_at IS NULL`（另加 `and purged_at is null`，墓碑的 `date` 被清空成默认值）。（5.4）
- 两台设备离线各写了同一天：**自动合并**，服务器把后到的正文接在已有正文后面，中间加一条分隔线，不丢内容，仍然是一天一篇。第二台设备随后收到合并后的那一篇，并丢弃自己本地那条。（5.4、8.2）
- 从回收站恢复日记时，如果该日期已经有新日记，则拒绝恢复并提示；旧内容仍可在回收站里查看和复制。（5.4）
- 冲突副本：日记的 `body` 被覆盖且新旧不同，存成一篇 `kind = note` 的笔记，标题用日期。（8.2）
- 日历：有日记的日期显示小标记，点击跳到当天日记。（5.1）
- 导出：完整 JSON 含 `journal`；Markdown 压缩包 `journal/` 下每天一个 `YYYY-MM-DD.md`，可选「只导出日记」。（7.1）
- 导入：日记的日期如果已被另一篇有效日记占用，这条跳过，并在结果里列出。（7.2）
- 回收站接入日记。（8.5）

## 本计划替你定下的事（规格没写，请重点看）

1. **分隔线**：合并时在两段之间插入 `\n\n---\n\n`（Markdown 的水平线）。已有正文去掉末尾空白后为空，就直接用新正文；新正文去掉首尾空白后为空，或和已有正文完全一样，就不改。
2. **日记的 `id`**：`journalId(userId, date, n = 0)` = UUID v5（新的固定命名空间 + `userId + '/' + date`，`n > 0` 时再加 `'/' + n`）。写某一天时：从 `n = 0` 起，本机已有这个 `id` 的有效日记就用它；在回收站里或已被清空就试下一个 `n`；都没有就用这个 `n` 新建。最多试 20 个，再多报错「这一天的日记已被删除太多次」。
3. **服务器怎么合并**（`push_change`，只对 `journal` 的 `insert`）：同一用户这一天已有一篇有效日记时——不管它的 `id` 和这次推送的一不一样——把这次的 `body` 按决定 1 接到它后面，结果里 `record` 是那一篇（合并后），并带 `merged: true`。这次推送的 `id` 已有记录但在回收站或已被清空、而这一天没有别的有效日记时，照阶段 4 的规则丢弃并存冲突副本。其他情况照常。
4. **客户端收到 `merged: true`**：
   - 本机换成合并后的那一篇；它的 `id` 和推送的不同时，删掉本机推送的那条。
   - 这条记录后面还排着的操作：改到合并后那篇的 `id` 上，`base_rev` 照常提到新的 `rev`；带 `body` 的，把正文换成「合并后的正文里属于别人的前半段 + 这次的正文」（合并后的正文以分隔线加这次推送的正文结尾时，前半段就是去掉推送正文剩下的部分，含分隔线；合并后的正文就等于推送的正文时，前半段为空；推送的正文是空白、服务器没改时，前半段是合并后的正文加分隔线；都对不上就不改正文、也不提 `base_rev`，让服务器把那一版存成冲突副本）。
   - 合并不算冲突，不计入「冲突」提示。
5. **日记页**：顶部是日期栏（前一天、后一天、「今天」、日期选择），下面是当天日记的编辑区，和笔记编辑页一样：自动保存、先编辑/先预览（跟设置里「打开笔记时」那一项走，改名为「打开笔记和日记时」）、预览里能勾清单、另一台设备改了的三种处理。没写过的日子显示空白编辑区，第一次写下非空白内容才建出日记。页面最下面列出最近 30 篇（日期 + 第一行），点一下跳过去。
6. **日记编辑区按日期认记录**，不按 `id`：每次重读都找这一天的那篇有效日记；`id` 变了（被合并到另一篇）就跟过去，当作一次「另一台设备改了」来处理。这一天的日记在别处被删掉而这边还有没保存的字：按阶段 4 的做法存起来，这里是**另起一篇同一天的新日记**（`journalId` 的下一个 `n`）。
7. **删除日记**：编辑区的「⋯」里只有「删除」，进回收站。
8. **恢复**：回收站里「恢复」前先查本机这一天有没有有效日记，有就不恢复，提示「这一天已经有日记了，不能恢复。可以展开查看旧内容并复制」。服务器也拦：恢复会撞上唯一索引时返回 `invalid`，消息 `date already has a journal entry`（另一台设备抢先写了的少见情况，进「同步失败」列表，用户可以「放弃」）。
9. **回收站里的日记**：显示日期和第一行，带「展开」（显示全文，纯文本）和「复制」（复制全文，提示「已复制」）。
10. **日历标记**：月视图里有有效日记的日子在格子里加一个小圆点（`aria-label` 加「，有日记」）。选中某天时，当天列表上方显示「日记：第一行」（没有日记时显示「写日记」），点它跳到日记页的这一天。
11. **导航**变成六项：待办、日历、日记、备忘、笔记、设置。
12. **导入**：日记行在新增或找回后会是有效的（文件里 `deleted_at` 为空），而云端这一天已有另一篇有效日记时，跳过并计为 `date_taken`，界面写「这一天已有日记」，并在结果里列出这些日期（结果多一个 `taken_dates: string[]`，按日期排序，去重）。文件里同一天有两篇有效日记时，第二篇同样跳过。
13. **部署顺序**：先推数据库，再部署前端；所有设备都点「更新」。旧版本（阶段 4）不认识 `journal`，拉取时跳过；新版本本机库升到 v5 时游标归零。

## Review Focus

1. **两台设备离线写同一天**（同一个 `id`）：都同步后只有一篇，两段正文都在，中间一条分隔线；后到的那台设备如果在同步前又改了几个字，改动落在自己那一段，别人那段还在。（Task 2、3）
2. **两台设备算出的 `id` 不同**（一台知道旧日记进了回收站）：合并到同一篇，后到那台设备本机只剩一篇，编辑区跟着换过去，没有冲突提示。（Task 2、3、4）
3. **跨过零点**：23:59 打开今天的日记，过了零点继续写，内容仍存在打开时那一天（日期栏决定日期，不是保存时的时钟）。（Task 4）
4. **恢复被拒**：这一天已有新日记时，回收站里的旧日记恢复不了，但能展开、复制；恢复按钮不会让旧的那篇覆盖新的。（Task 2、5）
5. **很长的日记和很多日记**：一万字的日记打字不卡；三年 1000 多篇日记时，月视图、日记页最近列表、回收站都不卡（只读日期和第一行）。（Task 4、5）

---

### Task 1: `journal` 表、字段规则、本机库 v5、确定的 `id`

**Files:**
- Create: `supabase/migrations/20261201000100_journal.sql`、`src/data/validate-journal-fields.ts`、`src/journal/journal-id.ts`
- Modify: `src/domain/types.ts`（`TableName` / `TABLES` 加 `'journal'`，放在 `notes` 后面；`JournalFields`、`JournalRecord`）、`src/domain/tables.ts`、`src/data/repo.ts`（`SPECS.journal`；`GIVEN_ID_TABLES` 加 `journal`）、`src/data/local-db.ts`（`SCHEMA_VERSION = 5`，`oldVersion >= 1 && oldVersion < 5` 游标归零）、`src/backup/validate.ts`（`SUPPORTED_TABLES` 加 `journal`）、`src/ui/Settings.tsx`（`TABLE_TEXT.journal = '日记'`）
- Test: `tests/db/journal.test.ts`（新）、`tests/db/field-rules.test.ts`、`tests/data/validate-journal-fields.test.ts`（新）、`tests/journal/journal-id.test.ts`（新）、`tests/data/local-db-upgrade.test.ts`、`tests/backup/validate.test.ts`、`tests/domain/tables.test.ts`

**Interfaces:**
- Produces:
  - `interface JournalFields { date: string; body: string; encrypted: boolean; crypto: null }`；`NewFields<'journal'>` = `Pick<JournalFields, 'date'> & Partial<Omit<JournalFields, 'date'>>`
  - `TABLE_DEFAULTS.journal = { date: '', body: '', encrypted: false, crypto: null }`
  - `validateJournalFields(f: JournalFields): void`（`date` 是真实日期 `YYYY-MM-DD`，用 `isCalendarDate`；`body` 可存的字符串；`encrypted` 只能 false；`crypto` 只能 null）
  - `journalId(userId: string, date: string, n?: number): Promise<string>`；`findJournalSlot(repo: Pick<Repo, 'get'>, userId: string, date: string): Promise<{ id: string; live: JournalRecord | null }>`（决定 2：有效的就返回它；否则返回第一个空着的 `id`；20 个都被占用抛 `Error('这一天的日记已被删除太多次')`）
  - SQL：表 `journal`（`date text not null default ''`、`body text not null default ''`、`encrypted boolean not null default false`、`crypto jsonb`）；索引 `journal_user_id_rev_idx`、`journal_live_date_idx on journal (user_id, date) where deleted_at is null and purged_at is null`（unique）；`sync_tables` 行 `('journal', '{body}')`；`push_fields_problem` 不需要改（没有 JSON 形状），只靠 CHECK

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db/journal.test.ts（PGlite，沿用 tests/db 的 helper）
it('a signed-in user can only SELECT journal; writes go through push_change', async () => { /* … */ });
it('an insert through push_change gets the defaults and a rev', async () => {
  expect((await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '今天' } })).record)
    .toMatchObject({ date: '2026-11-30', body: '今天', encrypted: false, crypto: null });
});
it('two live entries of one user on one date are refused by the index; trashed ones and other users are not', async () => { /* raw insert as owner */ });
it('purge_expired resets an entry to the defaults and frees its date', async () => { /* … */ });
// tests/db/field-rules.test.ts：JOURNAL_CASES，同一组值喂给 validateJournalFields、backup journalSchema、push_change、表 CHECK
const JOURNAL_CASES: [string, Record<string, unknown>, boolean][] = [
  ['a normal entry', { date: '2026-11-30', body: '# 今天' }, true],
  ['an empty body', { date: '2026-11-30', body: '' }, true],
  ['30 February', { date: '2026-02-30' }, false],
  ['a date with time', { date: '2026-11-30T08:00' }, false],
  ['encrypted true', { date: '2026-11-30', encrypted: true }, false],
  ['crypto set', { date: '2026-11-30', crypto: {} }, false],
  ['body with U+0000', { date: '2026-11-30', body: 'a\u0000b' }, false],
];
// tests/journal/journal-id.test.ts
it('journalId is stable, lowercase, and differs by user, date and n', async () => { /* … */ });
it('findJournalSlot returns the live entry, skips trashed and purged ids, and gives up after 20', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db/journal.test.ts tests/db/field-rules.test.ts tests/data tests/journal tests/backup tests/domain --testTimeout=10000`。
- [ ] **Step 3: 实现。** 表照 `notes` 的写法（公共列、触发器、四条 RLS、只 `grant select`）。CHECK：`date` 用 `coalesce(date ~ '^\d{4}-\d{2}-\d{2}$' and date::date is not null ..., false)` 的方式保证是真实日期（与 `isCalendarDate` 一致，测试里的 2 月 30 日必须被拒），`encrypted = false`、`crypto is null`。`journalId` 用 `src/calendar/occurrence-writes.ts` 的 `uuidV5`，命名空间取一个新的固定 UUID 写在 `journal-id.ts` 里。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(db): journal table with shared field rules"`

---

### Task 2: 服务器：同日合并、日记的冲突副本、恢复和导入撞日期

**Files:**
- Modify: `supabase/migrations/20261201000100_journal.sql`（追加 `push_change`、`conflict_copy`、`import_backup`，都是 `create or replace`，权限重新写一遍）、`src/domain/types.ts`（`PushResult` 加 `merged?: boolean`；`ImportSummary` 加 `taken_dates?: string[]`）、`src/ui/Settings.tsx`（`SKIP_TEXT.date_taken = '这一天已有日记'`，结果里列出 `taken_dates`）
- Test: `tests/db/journal-merge.test.ts`（新）、`tests/db/notes-conflict.test.ts`（日记的冲突副本）、`tests/db/import-backup.test.ts`、`tests/ui/settings.test.tsx`

**Interfaces:**
- Consumes: Task 1 的表。
- Produces: `push_change` 对 `journal` 的 `insert` 按决定 3 合并，结果带 `merged: true`（其他结果 `merged` 为 false）；恢复撞日期返回 `status: 'invalid'`、`message: 'date already has a journal entry'`；`conflict_copy` 认识 `journal`（标签是日期，标题 `冲突副本：{date}（YYYY-MM-DD HH:MM）`，正文是被覆盖的旧正文，`labels` 为空）；`import_backup` 的 `skipped` 可能有 `date_taken`，结果可能有 `taken_dates`。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db/journal-merge.test.ts
it('the same id inserted twice for one day: the second body is appended under a rule, no conflict', async () => {
  await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '手机写的' } });
  const r = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '电脑写的' } });
  expect(r).toMatchObject({ status: 'applied', conflict: false, copies: 0, merged: true,
    record: { id: J1, body: '手机写的\n\n---\n\n电脑写的' } });
});
it('another id for a taken day merges into the live entry and leaves no row for the pushed id', async () => {
  // record.id is the live one; no journal row with the pushed id exists afterwards
});
it.each([
  ['the incoming body is blank', '已有', '   ', '已有'],
  ['the bodies are the same', '一样', '一样', '一样'],
  ['the stored body is blank', '\n ', '新的', '新的'],
])('merge edge: %s', async (_, stored, incoming, expected) => { /* … */ });
it('replaying the merging op_id returns the same result and does not append twice', async () => { /* … */ });
it('an insert for a day with only a trashed entry of that id is dropped_trashed and saved as a copy titled by the date', async () => { /* … */ });
it('a stale body update makes a copy titled 冲突副本：2026-11-30（…） with source_label 2026-11-30', async () => { /* … */ });
it('restoring an entry whose day is taken is invalid with "date already has a journal entry"; nothing changes', async () => { /* … */ });
it('todos, events and notes inserts are never merged', async () => { /* merged false / absent */ });
// tests/db/import-backup.test.ts
it('a journal row whose day is taken by another live entry is skipped as date_taken and listed in taken_dates', async () => {
  // also: two live rows for one day in the file → the second skipped; a trashed row for a taken day is imported
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db --testTimeout=10000`。
- [ ] **Step 3: 实现 `push_change`。** 以 `20261129000100_notes.sql` 里的版本为底，只加：`p_table = 'journal'` 且 `v_kind = 'insert'` 时，在锁住目标行之后，用 `select … for update` 找这个用户这一天（`v_fields ->> 'date'`）的有效日记；找到就按决定 1 更新它的 `body`（`v_fields` 里没有 `body` 就不改），`v_new` 是它，`v_merged := true`，跳过后面的插入/修改分支。恢复（`restore`）一篇日记前，这一天已有另一篇有效日记就返回上面那条 `invalid`。结果加 `'merged', v_merged`（默认 false，提前返回的 `invalid` 也带）。
- [ ] **Step 4: 实现 `conflict_copy` 和 `import_backup`。** `conflict_copy`：以 `20261130000100_conflict_copy_labels.sql` 为底，`p_table = 'journal'` 时标签取 `p_old ->> 'date'`（空就「无标题」），`checklist` 和 `labels` 为空，其余不变。`import_backup`：以 notes 版本为底，`journal` 的行在新增或找回、且导入后有效时，这一天已有另一篇有效日记（另一个 `id`）就跳过，计入 `date_taken`，日期加进 `taken_dates`。
- [ ] **Step 5: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 6: 提交**：`git commit -m "feat(db): journal same-day merge, copies and import date check"`

---

### Task 3: 同步引擎认识合并；本机恢复检查

**Files:**
- Create: `src/journal/journal-writes.ts`
- Modify: `src/sync/engine.ts`（`settleApplied` 处理 `merged`）
- Test: `tests/sync/journal-convergence.test.ts`（新，PGlite 两台设备）、`tests/sync/engine.test.ts`（或现有同步测试文件）、`tests/journal/journal-writes.test.ts`（新）

**Interfaces:**
- Consumes: Task 1 的 `journalId`、`findJournalSlot`；Task 2 的 `merged`。
- Produces:
  - `writeJournal(repo: Repo, userId: string, date: string, body: string, o?: { baseRev?: number }): Promise<JournalRecord>`：这一天有有效日记就 `update` 它的 `body`（带 `baseRev`），没有就用 `findJournalSlot` 给的 `id` `create`。
  - `class JournalDateTakenError extends Error`；`restoreJournal(repo: Repo, id: string): Promise<void>`：这一天本机已有另一篇有效日记就抛 `JournalDateTakenError`，否则 `repo.restore('journal', id)`。
  - 引擎：结果 `merged: true` 时按决定 4 处理；合并不计入 `notices.copies`。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/sync/journal-convergence.test.ts（真的 PGlite 云端，两台设备 A、B）
it('both devices write the same day offline: one entry with both bodies on both devices', async () => {
  // A writeJournal('2026-11-30','A 的') sync; B (offline before) writeJournal('2026-11-30','B 的') sync; A sync
  // → both: one live entry, body 'A 的\n\n---\n\nB 的', no copies, notices.copies 0
});
it('B edits again before syncing: the later edit lands in B\'s own part', async () => {
  // B writeJournal 'B 的' then writeJournal 'B 的，又加了一句' (both queued); sync → body 'A 的\n\n---\n\nB 的，又加了一句'; no copy
});
it('different ids for one day (A trashed the old entry and wrote a new one): B\'s local entry is dropped, B ends with the merged one', async () => {
  // B's queued later ops are retargeted to the merged id
});
it('a later op that cannot be rebased onto the merge (body no longer ends with B\'s part) becomes a conflict copy, not a silent overwrite', async () => { /* … */ });
// tests/journal/journal-writes.test.ts
it('writeJournal creates on the first write and updates after, sending only body and baseRev', async () => { /* … */ });
it('restoreJournal refuses when the day already has a live entry', async () => { /* JournalDateTakenError, nothing queued */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/sync tests/journal --testTimeout=10000`。
- [ ] **Step 3: 实现。** `settleApplied` 里：`res.merged` 且表是 `journal` 时，在同一个事务里删掉本机 `op.id`（与 `res.record.id` 不同时），放入 `res.record`（有排队的操作时照现有的覆盖规则），然后按决定 4 改写后面排着的同一记录的操作（改 `id`、`base_rev`、`body`）。前半段的计算放在 `src/journal/journal-writes.ts` 里一个纯函数 `mergedPrefix(mergedBody: string, pushedBody: string): string | null`，单独测。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(sync): journal merges settle onto the merged entry"`

---

### Task 4: 日记页

**Files:**
- Create: `src/ui/JournalPage.tsx`、`src/ui/JournalEditor.tsx`
- Modify: `src/ui/Shell.tsx`（六项导航；`journalDate` 状态，默认今天；日历跳过来时设置它）、`src/notes/open-mode.ts` 和 `src/ui/NoteOpenSettings.tsx`（标签改成「打开笔记和日记时」，键名不变）、`src/ui/styles.css`
- Test: `tests/ui/journal-page.test.tsx`、`tests/ui/journal-editor.test.tsx`（新）、`tests/ui/app.test.tsx`

**Interfaces:**
- Consumes: Task 1 的类型、Task 3 的 `writeJournal`；`renderMarkdown`、`toggleTask`、`firstLine`；`useAutosave`；`readOpenMode` / `initialMode`。
- Produces:
  - `JournalPage({ services, date, onDateChange }: { services: Services; date: string; onDateChange: (d: string) => void })`
  - `JournalEditor({ repo, engine, userId, date, openMode }: …)`（`key` 用日期，换一天就是新的编辑区，离开前那一天的内容立即保存）

- [ ] **Step 1: 写失败的测试**

```tsx
it('an empty day shows an empty editor and creates nothing until something is typed', async () => { /* … */ });
it('typing saves after 0.8 s through writeJournal; 返回/切换日期/切到后台都立即保存', async () => { /* … */ });
it('前一天 / 后一天 / 今天 move the date; the date picker jumps', async () => { /* … */ });
it('the editor keeps the date it was opened on, even after midnight', async () => {
  // fake clock 23:59 on 2026-11-30, open today, advance past midnight, type → saved with date 2026-11-30
});
it('opens in preview when the day has text (auto), and follows the 打开笔记和日记时 setting', async () => { /* … */ });
it('a remote change while clean replaces the text; while dirty keeps it and shows the notice', async () => { /* 同笔记的三种情况 */ });
it('the entry is merged into another id: the editor follows it without a notice', async () => { /* … */ });
it('the entry deleted elsewhere while there is unsaved text: the text is saved as a new entry for the same day', async () => { /* … */ });
it('⋯ → 删除 moves the entry to the trash', async () => { /* … */ });
it('the recent list shows the last 30 entries newest first with their first line, and opens one', async () => { /* … */ });
it('the bottom navigation has 待办 日历 日记 备忘 笔记 设置', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 编辑区的保存、远端改动、离开时保存都照 `NoteEditor` 的做法（读引用不读闭包、保存一个接一个、`seen` 先记后回滚），不同在于每次重读都按日期找这一天的有效日记（决定 6）。能抽出来共用的逻辑抽到 `src/ui/useAutosave.ts` 旁边，但不要改 `NoteEditor` 的行为。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): journal page"`

---

### Task 5: 日历标记、回收站、导出

**Files:**
- Modify: `src/ui/CalendarPage.tsx`（小圆点和当天的「日记」入口）、`src/calendar/month.ts`（如需要，一个 `journalDays(entries): Set<string>`）、`src/ui/TrashSection.tsx`（「日记」一组：日期、第一行、展开、复制、恢复被拒的提示）、`src/ui/Settings.tsx`（Markdown 压缩包用真实的有效日记）、`src/ui/Shell.tsx`（日历跳日记）
- Test: `tests/ui/calendar-page.test.tsx`、`tests/ui/trash.test.tsx`、`tests/ui/settings.test.tsx`、`tests/backup/export-json.test.ts`、`tests/backup/import.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `restoreJournal`、`JournalDateTakenError`；Task 4 的 Shell 状态。
- Produces: `CalendarPage` 多一个 `onOpenJournal: (date: string) => void`。

- [ ] **Step 1: 写失败的测试**

```tsx
it('days with a live journal entry show a dot and say so in their label; trashed entries do not count', async () => { /* … */ });
it('the selected day shows 日记：<第一行> or 写日记, and tapping it opens that day in 日记', async () => { /* … */ });
it('the trash lists journal entries by date with their first line; 展开 shows the text and 复制 copies it', async () => { /* … */ });
it('恢复 is refused with the message when the day already has an entry, and works when it does not', async () => {
  expect(await screen.findByText('这一天已经有日记了，不能恢复。可以展开查看旧内容并复制')).toBeInTheDocument();
});
it('the Markdown zip has journal/YYYY-MM-DD.md for live entries; 只导出日记 has only those', async () => { /* … */ });
it('a full backup carries journal (trashed included) and imports back as all skipped', async () => { /* … */ });
it('the import result shows 这一天已有日记 and lists the taken dates', async () => { /* … */ });
it('a month view with 1000 journal entries renders in under 100 ms', async () => { /* best of 3 after a warm-up */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui tests/backup --testTimeout=10000`。
- [ ] **Step 3: 实现。** 日历只需要有日记的日期集合（`useLiveRecords` 读出后只取 `date`）。回收站的「展开」显示纯文本，不渲染 Markdown。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): journal in calendar, trash and exports"`

---

### Task 6: 部署与真机检查（需要用户本人）

**Files:**
- Modify: `docs/superpowers/plans/verification.md`（加「阶段 5」一节）

> **部署顺序（重要）：**① `npx supabase db push --remote`（只有 `20261201000100_journal.sql`）；② 把 `stage-5-journal` 快进合并到 `main` 并推送；③ 每台设备都点「更新」（Windows 先关掉其他标签页），等它重新下载完。不要把前端回滚到旧版本。

- [ ] **Step 1: iPhone（主屏幕打开）和 Windows 浏览器各过一遍，结果记进 `verification.md`：**
  1. 更新后原有的待办、事项、备忘、笔记都在；底部导航六项，窄屏不挤。
  2. 写今天的日记，另一台设备打开日记页能看到；前一天、后一天、「今天」、日期选择都能用。
  3. 日历上今天有小圆点；点当天的「日记」入口跳到日记页的今天。
  4. 两台设备都断网，各写今天的日记（内容不同）；都联网同步后，两边都只有一篇，两段都在，中间一条横线。
  5. 再来一次，其中一台断网时写完又改了几个字再联网：改动落在它自己那一段。
  6. 删除今天的日记，再写一篇新的；回收站里旧的那篇「恢复」被拒并提示，能展开看全文、能复制。
  7. 两台设备同时改同一篇日记（都联网后各改一次、其中一台先断网）：出现冲突提示，副本标题是日期。
  8. 设置里「打开笔记和日记时」选「总是先编辑」后，打开有内容的日记直接是编辑。
  9. 导出 Markdown 压缩包和「只导出日记」，里面有 `journal/日期.md`；导出完整备份再导入，全部「跳过」。
- [ ] **Step 2: 提交**：`git add docs/superpowers/plans/verification.md && git commit -m "docs: stage 5 verification results"`
