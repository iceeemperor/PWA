# 阶段 7：记录表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在「待办」页加第三个子标签「记录表」：用户自己定义列（文字、数字、日期、代号、状态、勾选）的通用表，手机上卡片加表单、电脑上表格，自动上色和手动涂色，合计、圆环图和柱状图；接入同步、回收站、搜索、导出导入。

**Architecture:** 两张新表 `record_tables`（父）和 `record_rows`（子），照 `events` / `event_overrides` 的父子做法接入。行的 `cells`、`cell_colors` 在服务器、本机库和同步引擎三处都**按键合并**（不是整个替换），所以两台设备改同一行的不同格子都保留。合计和图表是纯函数，界面只负责显示。

**Tech Stack:** 同阶段 6，没有新依赖（图表用 SVG 自己画）。

**Spec:** `docs/superpowers/specs/2026-12-02-stage7-record-tables-design.md`（下称「设计」，本阶段的权威）；上位规格 `docs/superpowers/specs/2026-11-05-productivity-app-design.md` §4、§7、§8、§9 照样适用。

**项目根目录：** `C:\Users\Lenovo\Claude\productivity-app`，分支 `stage-7-records`（已建，上面有设计文档的提交）。**绝不在它的上一级运行 git。** 之前各阶段的裁决继续有效：权限一律显式、security definer `set search_path = public, pg_temp`、已部署的 SQL 不改只加新 migration（本阶段新文件 `supabase/migrations/20261205000100_records.sql`，部署前可以跨任务往里加）、每个内容列有 DEFAULT 且不 UNIQUE、内容 CHECK 写成 `purged_at is not null or (...)` 加 coalesce、SQL 里的不可见空白字符一律写成转义、本机库升版时游标归零、编辑框只发改过的字段、前端/备份/数据库三处的字段规则用同一组用例测、vitest 一律 `--testTimeout=10000`。

## Global Constraints

- 位置：「待办」页第三个子标签「记录表」，在「近期」「目标」后面。（设计 3）
- 列类型：`text`、`number`（`unit` 最多 10 字，`unit_position` 为 `before`/`after`）、`date`（`YYYY-MM-DD`，新行默认今天）、`code`（`legend: [{code ≤10 字, label ≤50 字}]`，代号在这一列里不重复）、`status`（`options: [{id, label ≤30 字, color}]`）、`check`。（设计 4.2）
- 上限：表名非空白最多 100 字；列名最多 50 字；每张表最多 30 个可见列（含已删除的列最多 60 列，见决定 9）；每个代号表最多 100 项；每个状态列最多 12 个状态。（设计 4.1、4.2）
- 颜色固定 8 种，存颜色名：`green`、`red`、`blue`、`yellow`、`orange`、`purple`、`gray`、`teal`；柔和；手动颜色优先于自动颜色。（设计 4.4、6.3）
- 格子存代号不存含义；没有的代号照样存、显示灰色并提示「添加到代号表」；值和列类型对不上时显示灰色原文，不报错不丢数据。（设计 4.3）
- 删一列只标 `hidden`；删表时行跟着隐藏、恢复时跟着回来、清空时一起清空。（设计 4.5）
- 同一行不同格子两边都保留；同一格后到者为准；不生成冲突副本；`columns`、`chart` 整个替换。（设计 5）
- 排序：第一个可见日期列从新到旧，同日或无日期按 `created_at` 新到旧；无日期列按 `created_at` 新到旧。（设计 4.6）
- 手机：卡片 + 「+」表单，代号有快捷按钮，状态是带颜色的按钮，点「保存」才保存，有未保存改动时关闭先问「放弃改动？」；电脑：表格，格子就地编辑，回车或离开时只保存这一格，「+ 新的一行」在最上面。（设计 6.1、6.2）
- 合计：选一个数字列，表最上面显示合计（带单位），空格不算。圆环：按代号或状态列分类，图例两行「名称 百分比」「金额（小字）」，按合计从大到小；**电脑上列表在圆环右边，手机上在下面**；负数分类只列不画、不算百分比；零不画不列；都不为正时只显示列表和「没有可以画的数」；「未定义：{代号}」「未分类」（灰色）。柱状：每周（周一开始）或每月，最近 12 段可往前翻，负数往零线下画、颜色浅一点，日期空的行不进。（设计 7）
- 5000 行时合计和图表 50 毫秒以内。（设计 7.4）
- 搜索：分组「记录表」排在「日记」后；表名 + 行的文字一起匹配，但所有词都只落在表名里时这一行不算命中，只出一条指向表的结果。（设计 8）
- 导出：完整 JSON 含两张表；Markdown 压缩包每张有效表一个 `records/{表名}.csv`（UTF-8 带 BOM，可见列，代号写「代号 含义」，状态写状态名，勾选写「是」「否」，数字不带单位）。导入：父先于子；行的表既不在文件也不在云端时整个文件被拒绝。（设计 9）
- 部署：先推数据库，再部署前端；本机库升版游标归零。（设计 10）

## 本计划替你定下的事（设计没写到的细节）

1. **id**：表、行、列、状态选项的 id 都是小写 UUID（前端 `crypto.randomUUID()`）。
2. **清空一格**：合并时值为 `null` 表示删掉这个键；存下来的 `cells`、`cell_colors` 里不留 `null`（服务器用 `jsonb_strip_nulls`，前端同规则）。
3. **格子的值**：文字最多 2000 字；数字必须是有限数；勾选是布尔；其余类型是字符串。`cells` 的键是任意非空、最多 40 字的字符串（列可能被别的设备改掉，不按当前列校验）。
4. **默认值**：`record_tables.name = ''`（CHECK 要求未清空时非空白）、`columns = '[]'`、`chart = {"sum_column":null,"group_column":null,"date_column":null,"period":"month"}`；`record_rows.table_id` 默认全零 UUID（同 `event_overrides.event_id`）、`cells = '{}'`、`cell_colors = '{}'`、`row_color = null`。
5. **图表设置指向的列不存在、被隐藏或类型不对**：当作没选，不画那张图，设置里显示「（已失效）」。
6. **状态 id 不在选项里**：显示灰色的「未知状态」，分类时归「未分类」。
7. **列表上的「最近记录」**（设计 3 的「最近一次记录的日期」）：用的是**行排序用的同一个日期列**（第一个可见日期列），取有效行里这一列最晚的日期；没有日期列，或者有日期列但所有有效行的日期都空着，取最新一行的 `created_at`（本地日期）；没有行就不显示。表的列表按这个日期从新到旧排，相同或没有时按表的 `created_at` 新到旧。**改一条旧记录的名称或金额不会改变列表顺序；改了它的日期会。** 界面上写「最近记录 3月5日」。（审读后改；原稿用 `updated_at`）
8. **本机库**：`SCHEMA_VERSION = 6`，`oldVersion >= 1 && oldVersion < 6` 游标归零。
9. **30 列的上限只算可见列**；连同已删除（隐藏）的列，一张表最多 60 列。可见列已满 30 时，「已删除的列」里的「恢复」不可用，旁边写「已有 30 列，先删掉一列再恢复」；总数满 60 时「增加列」不可用，旁边写「列太多了（含已删除的列），先彻底移除一些已删除的列」，「已删除的列」里多一个「彻底移除」。**彻底移除只删列的定义**（列名、类型、代号表或状态），不去改任何一行：各行里这一列的旧值和手动颜色原样留着，以后不再显示、不进合计图表搜索和 CSV，但完整 JSON 备份里仍有。这样不用一次改写所有行，也不怕另一台设备离线时对这一列的修改晚到——晚到的修改只是写进一个已经没有定义的键，同样不显示。新列总是新 id，不会和旧值撞上。确认框写：「彻底移除『{列名}』？列的设置会被删除，无法恢复。各行里这一列的旧内容不会再显示，但仍保留在完整备份里。」按钮「彻底移除」。（审读后补，再按第二轮审读改清楚删除范围）
10. **合计的精度**：每个合计（总合计、分类合计、每段合计）在加完之后立即用 `roundTotal(x) = Math.round(x * 1e8) / 1e8` 取整到 8 位小数，**显示、零值判断、正负判断、百分比都用取整后的同一个数**。所以同一分类 `0.1 + 0.2 − 0.3` 是 0，不画、不列。分类按**净额**归类：一笔退款记在净额仍为正的分类里，只是让这个分类变小。**显示合计和图例金额时最多显示 8 位小数（去掉末尾的 0）**，所以取整后不为零的数显示出来也不会是「0」；比 0.000000005 更小的数取整后就是 0，按零处理（不画、不列）。（审读后补）
11. **导入时的父表检查**：前端只检查 `table_id` 的格式（小写 UUID），**不**要求它指向文件里的表；「文件里或云端有这张表」由服务器在导入的同一个事务里检查，两处都没有时整个文件零写入。（审读后改：原稿照 `event_overrides` 在前端要求父表在文件里，会挡住指向云端已有表的行）

## Review Focus

1. **两台设备离线改同一行**：A 改「金额」、B 改「类型」，都同步后两格都在；两边都改「金额」时后同步的为准；两边各加一行，两行都在。本机在推送前和推送后看到的都是合并后的样子（本机库和引擎的叠加也按键合并）。（Task 1、2）
2. **列被改坏了**：另一台设备把列改了类型、删了列、删了代号或状态，这边的卡片、表格、表单、合计、图表、CSV 都不崩、不丢格子里的值，显示灰色原文或「未知状态」。（Task 3、4、5、6）
3. **奇怪的数**：合计里有负数、零、空格、非常大的数、小数（0.1 + 0.2 显示成 0.3）；分类超过 8 个循环用色；没有日期的行。（Task 3、5）
4. **删表再恢复**：删表前单独删过的行恢复后仍在回收站里（不会跟着被恢复）；表在回收站里时它的行不出现在搜索、合计、图表、CSV 里。（Task 2、6）
5. **手机表单跨过零点**：23:59 打开「+」表单、零点后保存，日期是打开时的那天；关闭有未保存改动的表单会先问。（Task 4）

---

### Task 1: 类型、字段规则、本机库 v6、按键合并

**Files:**
- Create: `src/data/validate-record-fields.ts`
- Modify: `src/domain/types.ts`（`TableName` / `TABLES` 末尾加 `'record_tables'`、`'record_rows'`，父在前；新类型见下）、`src/domain/tables.ts`（`TABLE_DEFAULTS`；`MERGED_FIELDS`）、`src/data/repo.ts`（`SPECS`；`update` 对 `MERGED_FIELDS` 按键合并）、`src/sync/engine.ts`（`overlay` 对 `MERGED_FIELDS` 按键合并）、`src/data/local-db.ts`（v6）、`src/backup/validate.ts`（两张表的 schema、`SUPPORTED_TABLES`；**不**给 `record_rows` 加 `REFERENCES`，见决定 11）、`src/ui/Settings.tsx`（`TABLE_TEXT.record_tables = '记录表'`、`TABLE_TEXT.record_rows = '记录行'`）
- Test: `tests/data/validate-record-fields.test.ts`（新）、`tests/data/repo-merge-fields.test.ts`（新）、`tests/sync/engine.test.ts`（或现有引擎测试文件）、`tests/data/local-db-upgrade.test.ts`、`tests/backup/validate.test.ts`、`tests/domain/tables.test.ts`

**Interfaces:**
- Produces:
  - `type RecordColor = 'green' | 'red' | 'blue' | 'yellow' | 'orange' | 'purple' | 'gray' | 'teal'`；`RECORD_COLORS: readonly RecordColor[]`（这个顺序）
  - `type ColumnType = 'text' | 'number' | 'date' | 'code' | 'status' | 'check'`
  - `interface RecordColumn { id: string; name: string; type: ColumnType; hidden: boolean; unit?: string; unit_position?: 'before' | 'after'; legend?: { code: string; label: string }[]; options?: { id: string; label: string; color: RecordColor }[] }`
  - `interface RecordChart { sum_column: string | null; group_column: string | null; date_column: string | null; period: 'week' | 'month' }`
  - `type CellValue = string | number | boolean`
  - `interface RecordTableFields { name: string; columns: RecordColumn[]; chart: RecordChart }`；`interface RecordRowFields { table_id: string; cells: Record<string, CellValue>; cell_colors: Record<string, RecordColor>; row_color: RecordColor | null }`；`RecordTableRecord`、`RecordRowRecord`（加公共字段）
  - `NewFields<'record_tables'>` = `Pick<RecordTableFields, 'name'> & Partial<…>`；`NewFields<'record_rows'>` = `Pick<RecordRowFields, 'table_id'> & Partial<…>`
  - `MERGED_FIELDS: Partial<Record<TableName, readonly string[]>> = { record_rows: ['cells', 'cell_colors'] }`
  - `mergeKeys(base: Record<string, unknown>, patch: Record<string, unknown | null>): Record<string, unknown>`（决定 2：patch 的键覆盖，值为 null 删键）——放在 `src/domain/tables.ts`
  - `validateRecordTableFields(f: RecordTableFields): void`；`validateRecordRowFields(f: RecordRowFields): void`（决定 1–3 和 Global Constraints 的上限）
  - `Repo.update('record_rows', id, { cells: { [colId]: value | null } })`：本机存的是合并后的 `cells`，排队的操作只带这次的键（含 `null`）

- [ ] **Step 1: 写失败的测试**

```ts
// tests/data/validate-record-fields.test.ts —— 用例表导出为 RECORD_TABLE_CASES / RECORD_ROW_CASES，Task 2 原样喂给 SQL
it.each(RECORD_TABLE_CASES)('table: %s', (_, fields, ok) => { /* validateRecordTableFields 不抛 ⇔ ok */ });
// 至少：正常的六种列；空白表名 ✗；101 字表名 ✗；31 个可见列 ✗；30 个可见列加 30 个隐藏列 ✓；61 列 ✗；列 id 重复 ✗；代号重复 ✗；101 项代号 ✗；13 个状态 ✗；
// 颜色 'pink' ✗；unit 11 字 ✗；chart.period 'day' ✗；chart.sum_column 指向不存在的列 ✓（决定 5：失效不是错）
it.each(RECORD_ROW_CASES)('row: %s', (_, fields, ok) => { /* … */ });
// 至少：cells 里数字/字符串/布尔 ✓；NaN、Infinity ✗；2001 字文字 ✗；键 41 字 ✗；cells 是数组 ✗；cell_colors 值 'pink' ✗；row_color null ✓
// tests/data/repo-merge-fields.test.ts
it('updating one cell keeps the other cells, locally and in the queued op', async () => {
  // create row { cells: { a: 1, b: 'x' } }; update { cells: { a: 2 } } → local cells { a: 2, b: 'x' }; queued op fields { cells: { a: 2 } }
});
it('a null clears that key and is not stored', async () => { /* update { cells: { b: null } } → local { a: 2 } */ });
it('other tables still replace whole fields', async () => { /* notes.labels 照旧整个替换 */ });
// 引擎
it('overlay merges queued cell edits onto the server row instead of replacing cells', () => {
  // server { cells: { a: 1, b: 'server' } } + queued { cells: { a: 9 } } → { a: 9, b: 'server' }
});
// tests/data/local-db-upgrade.test.ts
it('upgrading v5 to v6 adds record_tables and record_rows and resets the cursor', async () => { /* … */ });
// tests/backup/validate.test.ts
it('a record row pointing at a table that is not in the file passes the file check (the cloud may hold it); a bad table_id format does not', () => { /* 决定 11 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/data tests/sync tests/backup tests/domain --testTimeout=10000`。
- [ ] **Step 3: 实现。** 照 `notes` / `journal` 的写法加类型、默认值、`SPECS`、schema。`repo.update` 在 `MERGED_FIELDS[t]` 里的字段上用 `mergeKeys(current[field], patch[field])` 得到存进本机的值，校验也用合并后的整条记录；`overlay` 里同样对这些字段用 `mergeKeys`。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(records): types, field rules, local db v6, merged cell fields"`

---

### Task 2: 数据库：两张表、按键合并、清理和导入

**Files:**
- Create: `supabase/migrations/20261205000100_records.sql`
- Test: `tests/db/records.test.ts`（新）、`tests/db/field-rules.test.ts`、`tests/db/import-backup.test.ts`、`tests/sync/records-convergence.test.ts`（新，PGlite 两台设备）

**Interfaces:**
- Consumes: Task 1 的类型、`RECORD_TABLE_CASES` / `RECORD_ROW_CASES`、`TABLE_DEFAULTS`。
- Produces: 表 `record_tables`、`record_rows`（公共列、触发器、四条 RLS、只 `grant select`、`(user_id, rev)` 索引、`record_rows (user_id, table_id)` 索引）；`sync_tables` 两行（`copy_fields` 都是 `'{}'`）；`push_change` 对 `record_rows` 的 `update`（以及 `insert` 撞上已有行时走的更新路径）把 `cells`、`cell_colors` 按键合并后 `jsonb_strip_nulls`；`push_fields_problem` 检查 `columns`、`chart`、`cells`、`cell_colors`、`row_color` 的 JSON 形状（同 Task 1 的规则）；`purge_expired` 清空表时清空它的行；`import_backup` 先表后行，行的 `table_id` 不在文件也不在云端时 `invalid_reference` 整体回滚（同 `event_overrides`）。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db/field-rules.test.ts：RECORD_TABLE_CASES / RECORD_ROW_CASES 原样喂给 push_change（insert、update）和表 CHECK
// tests/db/records.test.ts
it('a signed-in user can only SELECT both tables; writes go through push_change', async () => { /* … */ });
it('an update of one cell keeps the other cells; null clears a cell; nothing stores null', async () => {
  // insert { cells: { a: 1, b: 'x' } } → update { cells: { a: 2 } } → { a: 2, b: 'x' } → update { cells: { b: null } } → { a: 2 }
});
it('two stale updates of different cells both survive; of the same cell the later wins; no copy is made', async () => { /* copies 0 */ });
it('cell_colors merge the same way; row_color replaces', async () => { /* … */ });
it('purge_expired purges the rows of a purged table, and only those', async () => { /* … */ });
it('restoring a table leaves its individually trashed rows in the trash', async () => { /* Review Focus 4 */ });
// tests/db/import-backup.test.ts
it('record tables import before their rows; a row whose table is neither in the file nor in the cloud rejects the whole file', async () => { /* invalid_reference, nothing written */ });
// tests/sync/records-convergence.test.ts（真的 PGlite 云端，两台设备）
it('two devices edit different cells of one row offline: both edits survive on both devices', async () => { /* Review Focus 1 */ });
it('two devices add a row each offline: both rows on both devices', async () => { /* … */ });
it('pending edits survive a pull: A offline clears 金额 and edits 名称, B edits 类型 and syncs; A pulls before pushing', async () => {
  // A 待推送期间（拉取后、推送前）本机这一行：金额已清空、名称是 A 的、类型是 B 的；
  // A 推送后两台设备都是：金额空、名称 A 的、类型 B 的。（审读后补）
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db tests/sync --testTimeout=10000`。
- [ ] **Step 3: 实现。** 以 `20261201000100_journal.sql` 里最新的 `push_change`、`import_backup` 和最新的 `purge_expired` 为底 `create or replace`，权限重写一遍；子表清理和导入顺序照 `20261128000100_recurrence.sql` 里 `event_overrides` 的做法（「父先于子」的固定顺序里把 `record_tables`、`record_rows` 加进去）。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(db): record tables with per-cell merge"`

---

### Task 3: 记录表的纯逻辑（显示、排序、合计、图表数据）

**Files:**
- Create: `src/records/cells.ts`、`src/records/totals.ts`
- Test: `tests/records/cells.test.ts`、`tests/records/totals.test.ts`（新）

**Interfaces:**
- Consumes: Task 1 的类型。
- Produces:
  - `visibleColumns(t: RecordTableFields): RecordColumn[]`
  - `type CellView = { text: string; color: RecordColor | null; raw: boolean; missingCode?: string }`（`raw: true` 表示类型对不上或未知状态，显示灰色原文；`missingCode` 表示代号表里没有，界面提示「添加到代号表」）
  - `cellView(col: RecordColumn, row: RecordRowFields): CellView`（颜色：手动 `cell_colors[col.id]` 优先，否则状态选项的颜色；代号显示「代号 含义」；数字带单位、用 `Intl.NumberFormat` 去掉 0.30000000000000004 这类尾巴；勾选显示「是」「否」）
  - `rowSummary(t: RecordTableFields, row: RecordRowFields): string`（各可见列非空的显示文字用 ` · ` 连起来；日期显示成「3月5日」）
  - `sortRows<R extends RecordRowRecord>(t: RecordTableFields, rows: R[]): R[]`（Global Constraints 的排序）
  - `chartColumns(t: RecordTableFields): { sum: RecordColumn | null; group: RecordColumn | null; date: RecordColumn | null }`（决定 5：失效的当作 null）
  - `roundTotal(x: number): number`（决定 10）
  - `sumOf(t, rows): number | null`（没选合计列为 null；结果已经 `roundTotal`）
  - `groupTotals(t, rows): { key: string; label: string; color: RecordColor; total: number; share: number | null }[]`（按合计从大到小；`share` 只对正数分类有值，按正数分类总和算；零不出现；「未定义：{代号}」「未分类」用 `gray`；代号列按代号表顺序循环取 `RECORD_COLORS`）
  - `periodTotals(t, rows, o: { end: string; count: number }): { key: string; label: string; total: number }[]`（`end` 是包含今天的那一段的键；周的键是那周周一 `YYYY-MM-DD`、月的键 `YYYY-MM`；从旧到新 `count` 段；没有记录的段合计 0）

- [ ] **Step 1: 写失败的测试**

```ts
it('a code cell shows "2 食物"; an unknown code shows the code grey with missingCode', () => { /* … */ });
it('a value that does not fit the column type shows raw and grey, and is kept', () => { /* number 列里是 '12元' */ });
it('a manual cell colour wins over the status colour', () => { /* … */ });
it('an unknown status id shows 未知状态 raw', () => { /* … */ });
it('numbers show with their unit before or after, and 0.1 + 0.2 shows as 0.3', () => { /* … */ });
it('rowSummary joins the visible non-empty cells with " · "', () => { expect(rowSummary(t, row)).toBe('3月5日 · 1 乐高 · $300'); });
it('rows sort by the first visible date column, newest first, then by created_at; without a date column by created_at', () => { /* … */ });
it('a group of 0.00000001 is drawn and its amount shows 0.00000001, not 0; a group of 0.000000001 rounds to 0 and is dropped', () => { /* 决定 10 */ });
it('groupTotals: 0.1 + 0.2 − 0.3 in one group is 0 and is dropped; a refund in a group whose net is still positive only makes it smaller', () => { /* 决定 10 */ });
it('groupTotals: biggest first, shares over positive groups only, negatives listed without share, zero groups dropped', () => {
  // 食物 450, 乐高 300, 退款 -30, 空 0 → [食物 share 0.6, 乐高 0.4, 退款 share null]
});
it('groupTotals: 未定义：9 and 未分类 are grey; colours cycle after 8 codes', () => { /* … */ });
it('periodTotals: weeks start on Monday, months by YYYY-MM, empty periods are 0, rows without a date are left out', () => { /* … */ });
it('a chart setting that points at a hidden or wrong-type column counts as unset', () => { /* … */ });
it('5000 rows: sum, group and period totals together in under 50 ms', () => { /* 预热后取 3 次最快 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/records --testTimeout=10000`。
- [ ] **Step 3: 实现。** 加法照数相加，显示时再格式化（不做定点运算）。周一的计算用日期字符串和 UTC 日期运算，不碰时区。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(records): cell display, sorting and totals"`

---

### Task 4: 记录表页面（列表、手机卡片和表单、电脑表格、涂色）

**Files:**
- Create: `src/ui/RecordsTab.tsx`（表的列表、新建记录表）、`src/ui/RecordTablePage.tsx`（一张表：合计、卡片或表格、「+」）、`src/ui/RecordRowForm.tsx`（手机表单）、`src/ui/RecordGrid.tsx`（电脑表格）、`src/ui/ColorPicker.tsx`
- Modify: `src/ui/TodosPage.tsx`（第三个子标签「记录表」）、`src/ui/styles.css`（8 种柔和颜色的变量、卡片、表单、表格）
- Test: `tests/ui/records-tab.test.tsx`、`tests/ui/record-row-form.test.tsx`、`tests/ui/record-grid.test.tsx`（新）、`tests/ui/todos-page.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 Repo 和类型；Task 3 的 `cellView`、`rowSummary`、`sortRows`、`sumOf`、`visibleColumns`；`useLiveRecords`；`deviceToday`（`src/domain/time.ts`）。
- Produces:
  - `RecordsTab({ services, open, onOpen }: { services: Services; open: { tableId: string; rowId: string | null; seq: number } | null; onOpen: (o: { tableId: string; rowId: string | null } | null) => void })`（Task 6 的搜索跳转用 `open`）
  - `RecordTablePage({ services, tableId, focusRowId, onBack })`
  - 宽屏判断沿用现有页面的断点（找现有的 `matchMedia` 或 CSS 断点，同一个值）

- [ ] **Step 1: 写失败的测试**

```tsx
it('待办 has a third tab 记录表 listing tables with row count and 最近记录 (latest date-column value, else latest created_at), newest first, and editing an old row does not reorder; 新建记录表 creates one', async () => { /* … */ });
it('a table shows its rows as cards on a narrow screen, with the row summary and coloured status tags', async () => { /* … */ });
it('+ opens the form in column order: code chips fill the code, status buttons pick a status, the date defaults to today', async () => { /* … */ });
it('the form saves only on 保存; closing with changes asks 放弃改动？', async () => { /* … */ });
it('the date default is the day the form was opened, even after midnight', async () => { /* Review Focus 5，假时钟 */ });
it('an unknown code is saved and shown grey with 添加到代号表, which adds it', async () => { /* … */ });
it('tapping a card opens the form for that row; 删除 moves it to the trash; 涂色 paints the row', async () => { /* … */ });
it('editing a row sends only the changed cells', async () => { /* 排队操作的 fields.cells 只有改的那格 */ });
it('a cell changed by a sync while the form was open is not overwritten by the form\'s old value on 保存', async () => { /* 审读后补 */ });
it('on a wide screen the table is a grid; a cell edits in place and saves that cell on Enter or blur', async () => { /* … */ });
it('+ 新的一行 adds a row at the top of the grid; right-click or ⋯ paints a cell or a row, or deletes the row', async () => { /* … */ });
it('the sum shows at the top with its unit when a sum column is set', async () => { /* … */ });
it('cards and grid survive a column changed to another type, a hidden column, and an unknown status', async () => { /* Review Focus 2 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 行只读 `deleted_at` 为空且表也有效的；改一格用 `repo.update('record_rows', id, { cells: { [colId]: v } })`（清空传 `null`）。颜色用 CSS 变量 `--rec-green` 等，文字对比度足够；手动颜色优先。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): record tables with cards, form and grid"`

---

### Task 5: 表的设置和图表

**Files:**
- Create: `src/ui/RecordTableSettings.tsx`、`src/ui/DonutChart.tsx`、`src/ui/BarChart.tsx`
- Modify: `src/ui/RecordTablePage.tsx`（「⋯」→ 设置；合计下面放两张图）、`src/ui/styles.css`
- Test: `tests/ui/record-settings.test.tsx`、`tests/ui/record-charts.test.tsx`（新）

**Interfaces:**
- Consumes: Task 3 的 `chartColumns`、`groupTotals`、`periodTotals`；Task 4 的页面。
- Produces: `DonutChart({ groups }: { groups: ReturnType<typeof groupTotals> })`；`BarChart({ periods }: { periods: ReturnType<typeof periodTotals> })`。

- [ ] **Step 1: 写失败的测试**

```tsx
it('settings: rename, add a column of each type, rename, move up and down, change type without touching data', async () => { /* … */ });
it('settings: deleting a column hides it; 已删除的列 restores it with its data', async () => { /* … */ });
it('settings: with 30 visible columns 恢复 is disabled with 已有 30 列，先删掉一列再恢复; with 60 in all 增加列 is disabled; 彻底移除 asks with the exact text of decision 9, removes only the column definition and writes no row', async () => { /* 决定 9：没有任何 record_rows 的排队操作 */ });
it('最近记录 uses the sort date column; with all its dates empty it falls back to the newest row\'s created_at; changing a row\'s date reorders the list', async () => { /* 决定 7 */ });
it('settings: edit a code list (add, rename, reorder, remove) and status options with a colour from the 8', async () => { /* … */ });
it('settings: pick 合计哪一列 / 按哪一列分类 / 按哪一列看时间 and 每周/每月; a broken choice shows （已失效）', async () => { /* … */ });
it('settings: 删除这张表 moves it to the trash', async () => { /* … */ });
it('donut: one slice per positive group; the list has 名称 百分比 and the amount in smaller text, biggest first', async () => { /* … */ });
it('donut: a negative group is listed as −$30 without a percentage and without a slice', async () => { /* … */ });
it('donut: nothing positive shows the list and 没有可以画的数', async () => { /* … */ });
it('donut: the list is to the right on a wide screen and below on a narrow one', async () => { /* 类名或 DOM 顺序 */ });
it('bars: 12 periods with paging back; a negative period draws below the zero line in a lighter colour', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 图用 `<svg>` 画，带 `role="img"` 和 `aria-label`（合计的文字描述）。设置里的修改整个替换 `columns` / `chart`，点「保存」才写。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): record table settings and charts"`

---

### Task 6: 搜索、回收站、导出导入

**Files:**
- Modify: `src/search/search.ts`（`SEARCH_GROUPS` 末尾加 `'record'`；`SearchData` 加 `record_tables`、`record_rows`；`SearchHit` 加 `parent_id: string | null`）、`src/data/repo.ts`（`search` 读两张新表）、`src/ui/SearchResults.tsx`（组名「记录表」）、`src/ui/Shell.tsx`（`openHit` 的 `'record'`）、`src/ui/TodosPage.tsx`（转交 `open`）、`src/ui/TrashSection.tsx`（「记录表」组）、`src/backup/export-markdown.ts`（`records/{表名}.csv`）、`src/ui/Settings.tsx`（传数据给压缩包）
- Test: `tests/search/search.test.ts`、`tests/ui/search-open.test.tsx`、`tests/ui/trash.test.tsx`、`tests/backup/export-markdown.test.ts`（或现有压缩包测试）、`tests/backup/export-json.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `rowSummary`、`cellView`、`visibleColumns`；Task 4 的 `RecordsTab` 的 `open`。

- [ ] **Step 1: 写失败的测试**

```ts
it('record rows are searched by table name plus their own text, codes by code and meaning, statuses by name', () => {
  // 「购物 乐高」命中购物表里填了 1 的行；「食物」命中填了 2 的行
});
it('a query matched only by the table name gives one hit for the table, not one per row', () => { /* … */ });
it('rows of a trashed table and trashed rows are not found; hidden columns are not searched', () => { /* … */ });
it('a record hit opens 待办 → 记录表 → that table, with the row form (narrow) or the row marked (wide)', async () => { /* … */ });
it('the trash lists a trashed table as 含 N 行 without its rows; restoring brings rows back but not individually trashed ones', async () => { /* … */ });
it('the trash lists individually trashed rows of a live table as 表名 · 概括, restorable', async () => { /* … */ });
it('the Markdown zip has records/{name}.csv with a BOM, visible columns, 代号 含义, 状态名, 是/否, plain numbers; bad file name characters become _ and duplicates get -2', () => { /* … */ });
it('the full JSON backup carries record_tables and record_rows, trashed ones too, and imports back as all skipped', async () => { /* … */ });
it('the CSV survives a hidden column, a changed type and an unknown status', () => { /* Review Focus 2 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests --testTimeout=10000`。
- [ ] **Step 3: 实现。** CSV 字段含逗号、引号、换行时按 RFC 4180 加引号。
- [ ] **Step 4: 运行确认通过**：同上，再跑全部测试，再 `npm run build`。
- [ ] **Step 5: 提交**：`git commit -m "feat(records): search, trash and exports"`

---

### Task 7: 部署与真机检查（需要用户本人）

**Files:**
- Modify: `docs/superpowers/plans/verification.md`（加「阶段 7」一节）

> **部署顺序：**① `npx supabase db push --remote`（只应有 `20261205000100_records.sql`）；② 用户说「推好了，合并推送」后把 `stage-7-records` 快进合并到 `main` 并推送；③ 每台设备点「更新」；不要把前端回滚。

- [ ] **Step 1: iPhone（主屏幕打开）和 Windows 浏览器各过一遍，结果记进 `verification.md`：**
  1. 更新后原有数据都在；「待办」页有「记录表」子标签。
  2. 新建一张「购物」表：日期、名称（文字）、类型（代号：1 乐高、2 食物）、金额（数字，单位 `$`）、状态（成功 绿、失败 红）。
  3. 手机上点「+」记几笔：代号点快捷按钮、状态点按钮、日期默认今天；卡片一行概括、颜色正确。
  4. 电脑上看到表格，点格子改、回车保存；给一格和一行涂色，手动颜色盖过状态颜色。
  5. 选「合计金额」「按类型分类」「按日期看、每月」：合计正确；圆环图电脑上百分比在右边、手机上在下面；某个分类的**净额**为负时只列在图例里、不画进圆环；一笔退款记在净额仍为正的分类里，这个分类的占比变小；柱状图正确。
  6. 两台设备断网，同一行一台改金额一台改类型，联网后两格都在。
  7. 删一列再从「已删除的列」恢复，数据还在；删表进回收站再恢复，行都回来。
  8. 搜「食物」找到填了 2 的行并跳过去；导出 Markdown 压缩包里有 `records/购物.csv`，Excel 打开中文正常。
  9. **新旧版本混用**（部署时先做）：数据库推好后，一台设备先别更新（停在阶段 6），另一台更新后新建一张记录表并记一笔，再改一条待办、写一段日记。通过条件：① 旧版那台能上传自己新改的待办和日记（新版那台拉得到）；② 旧版那台能拉到新版那台对待办和日记的修改；③ 旧版那台更新后，能拉到那张记录表和那一笔。
- [ ] **Step 2: 提交**：`git add docs/superpowers/plans/verification.md && git commit -m "docs: stage 7 verification results"`
