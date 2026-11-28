# 阶段 3：重复事项 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 日历事项可以重复（每天、每周几、每月、每年，带间隔和结束条件），修改和删除可以「仅这一次」或「全部」，每一次单独记完成状态；重要重复事项的每一次进入「近期」但从不变成「已过期」。顺带处理前几个阶段留下的四件事。

**Architecture:** `events.rrule` 开始使用（RFC 5545 子集，字符串）。单次例外是新表 `event_overrides`（规格 5.1.1）。**展开在客户端做**：用 `rrule` 库在「事项自己的本地时间」上展开（把本地时间当成不带时区的时间交给库），再用阶段 2 的 `zonedToInstant` 换到设备时区，所以夏令时变化后每周九点仍是九点。**例外的 `id` 由（事项 id，原日期）确定地算出**：两台设备离线各给同一次建例外时 `id` 相同，`push_change` 已经把「插入一个已存在的 id」当成修改，后到者覆盖，不留副本（规格 5.1.1、8.2）。

**Tech Stack:** 同阶段 2，新增运行时依赖 `rrule`（2.8.x，BSD-3-Clause）。

**Spec:** `docs/superpowers/specs/2026-11-05-productivity-app-design.md` §4（子记录跟随父记录）、§5.1、§5.1.1、§6.1–6.3、§7.2（引用、父先于子、墓碑子记录跳过）、§8.2、§8.4、§8.5。

**项目根目录：** `C:\Users\Lenovo\Claude\productivity-app`，从 `main` 新开分支 `stage-3-recurring`。**绝不在它的上一级运行 git。** 之前各阶段账本里的裁决继续有效：权限一律显式、security definer `set search_path = public, pg_temp`、SQL 只用新 migration、每个内容列有 DEFAULT 且不 UNIQUE、本机库升版时游标归零、编辑框只发改过的字段、vitest 一律 `--testTimeout=10000`。

## Global Constraints

- 重复规则是 RFC 5545 `RRULE` 的子集：`FREQ`（`DAILY`、`WEEKLY`、`MONTHLY`、`YEARLY`）、`INTERVAL`、`BYDAY`（只用于每周，如 `MO,WE`）、`BYMONTHDAY`（只用于每月）、`UNTIL` 或 `COUNT`（最多二选一，都没有表示永不结束）。不支持「每月第二个周二」、不支持多条规则。每月 29、30、31 日在没有这一天的月份跳过。（5.1）
- 展开用成熟的 `rrule` 库，不自己实现；按可见日期范围在客户端展开。（5.1）
- 重复事项自己的 `done` 不使用，每一次的完成状态存在例外里。（5.1）
- `event_overrides`：`event_id`、`occurrence_date`（这一次**原本**的日期，按事项的 `tz` 计算）、`done`、`cancelled`、`title`、`starts_at`、`ends_at`、`note`（后四个可空，有值表示仅这一次改成这样）；`(event_id, occurrence_date)` 在未删除的记录里唯一。（5.1.1）
- 「仅这一次」修改写例外；「仅这一次」删除写 `cancelled = true`；「全部」修改改事项本身、已有例外保留；日期不再对应任何一次的例外被忽略。不支持「这次及以后」。（5.1.1）
- 两台设备给同一次建例外，后到者覆盖字段，不留副本。（5.1.1、8.2）
- 子记录的显示、删除、清理跟随父记录：父记录进回收站子记录不显示；父记录被清空，子记录一起被清空。（4、8.5）
- 「近期」：重要重复事项**只显示从今天起的每一次**，不产生「过期未完成」；14 天范围；重要重复事项算「高」；勾选某一次写入该次例外的 `done`。（6.1–6.3）
- 导入：`event_overrides.event_id` 必须指向文件里或云端已有的事项，否则整个文件被拒绝；父记录先于子记录还原；没打开找回选项时，父记录仍是墓碑的子记录跳过。（7.2）
- 「同步失败」列表要能让用户处理（8.4）。

## 本计划替你定下的事（规格没写，请重点看）

1. **规则字符串**存成不带 `RRULE:` 前缀的规范顺序：`FREQ=…;INTERVAL=…;BYDAY=…;BYMONTHDAY=…;UNTIL=…;COUNT=…`（只写用到的；`INTERVAL=1` 也写出来）。`UNTIL` 用**事项本地的日期** `YYYYMMDD`，含当天。`INTERVAL` 1–99，`COUNT` 1–999。每周不写 `BYDAY` 时取开始那天的星期；每月不写 `BYMONTHDAY` 时取开始那天的日期。
2. **重复设置界面**：「重复」选不重复/每天/每周/每月/每年；「每 N 天/周/月/年」；每周时七个星期按钮（一…日，至少选一个）；每月时显示「每月 X 日」（取开始日期，不单独设置）；「结束」选永不/到某天/共几次。
3. **例外的 id**：`overrideId(eventId, occurrenceDate)` = UUID v5（固定的命名空间 + `eventId + '/' + occurrenceDate`，用 Web Crypto 的 SHA-1）。例外**从不单独删除**：「仅这一次」删除是 `cancelled = true`，撤销就是把它改回 `false`、把四个可空字段清空。
4. **打开某一次再保存/删除**时问范围：保存时「仅这一次」/「全部」；删除时「仅删除这一次」/「删除整个重复事项」。不重复的事项不问。「仅这一次」只把和这一次原本值不同的字段写进例外。
5. **「近期」的已完成**：打开「显示已完成」时，重复事项只列出**勾过完成的那几次**（有 `done = true` 例外的），按日期倒序，不受 14 天限制。
6. **月视图**：重复事项按可见的 6 周展开；被取消的那次不显示；某次改了时间就按改后的时间显示在改后的那天。
7. **「同步失败」的「放弃」**：每条后面一个「放弃」按钮，先确认「放弃后这项改动不会上传，本机会恢复成云端的版本」。放弃就删掉这条操作；如果这条记录没有别的待上传操作，删掉本机这份，然后把游标归零做一次完整下载，云端的版本（如果有）会回来。
8. **时区在这台设备上不认识的事项**：仍可勾选完成和编辑其他字段（校验只对**这次改动的字段**做「必须是真实时区」检查，未改的 `tz` 只查形状）；编辑框里提示「这个事项的时区「X」在这台设备上不可用」，并提供「改用本机时区」按钮。
9. **部署顺序**：先推数据库，再部署前端，**所有设备都点「更新」之后再建重复事项**。旧版本（阶段 2.5）编辑一个重复事项会把它的规则清掉，这是旧代码的行为，没法从新代码修，只能靠先更新。

## Review Focus

1. **夏令时**：`America/New_York` 每周一 09:00 的事项，跨过 2027-03-14 后仍是当地 09:00；设备在 `Asia/Shanghai` 时显示的时间随之变化一小时。（Task 1、6）
2. **短月份和闰年**：每月 31 日在 2、4、6、9、11 月跳过；每年 2 月 29 日只在闰年出现。（Task 1）
3. **两台设备离线给同一次建例外**：都同步后只有一条例外，内容是后到的那份，两边一致。（Task 4、9）
4. **父事项进回收站、恢复、被清理**：进回收站时它的每一次和例外都不显示；恢复后回来；清理时例外一起变成墓碑。（Task 2、6、9）
5. **永不结束的规则和大 `COUNT`**：只展开可见范围，月视图和「近期」不会卡住；规则字符串是垃圾时这一个事项按不重复显示，页面不报错。（Task 1、6）

---

### Task 1: 规则子集与展开（纯函数）

**Files:**
- Create: `src/calendar/rrule-subset.ts`、`src/calendar/expand.ts`
- Modify: `package.json`（`npm install rrule`，锁定当时的 2.8.x）
- Test: `tests/calendar/rrule-subset.test.ts`、`tests/calendar/expand.test.ts`

**Interfaces:**
- Produces（`rrule-subset.ts`）：
  - `type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'`；`type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU'`
  - `interface Recurrence { freq: Freq; interval: number; byDay: Weekday[] | null; byMonthDay: number | null; until: string | null; count: number | null }`（`until` 为 `YYYY-MM-DD`）
  - `parseRecurrence(s: string): Recurrence | null`（不合法返回 `null`，不抛错）；`formatRecurrence(r: Recurrence): string`（规范顺序，见决定 1）
  - `recurrenceProblem(r: Recurrence, startDate: string): string | null`（英文短句；规则见 Global Constraints 和决定 1；`until` 早于 `startDate` 也是问题）
  - `const RRULE_SHAPE: RegExp`（与 Task 2 的 SQL CHECK 一字不差的形状）
- Produces（`expand.ts`）：
  - `interface Occurrence { event: EventRecord; occurrenceDate: string; starts_at: string; ends_at: string | null; title: string; note: string; done: boolean; cancelled: boolean; overridden: boolean }`（时间都是**事项本地**的值，换算设备时区由调用方做）
  - `occurrences(e: EventRecord, overrides: OverrideRecord[], from: string, to: string): Occurrence[]`（只返回原日期在 `[from, to]` 内的每一次，含被取消的，按原日期排序；不重复的事项返回一个；`rrule` 解析不了时当不重复；只看属于这个事项、未删除、未清空的例外）

- [ ] **Step 1: 写失败的测试**

```ts
// rrule-subset.test.ts
it.each([
  ['FREQ=DAILY;INTERVAL=1', { freq: 'DAILY', interval: 1, byDay: null, byMonthDay: null, until: null, count: null }],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', { freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'], byMonthDay: null, until: null, count: null }],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31;COUNT=12', { freq: 'MONTHLY', interval: 1, byDay: null, byMonthDay: 31, until: null, count: 12 }],
  ['FREQ=YEARLY;INTERVAL=1;UNTIL=20301231', { freq: 'YEARLY', interval: 1, byDay: null, byMonthDay: null, until: '2030-12-31', count: null }],
])('parses %s and formats it back', (s, r) => { expect(parseRecurrence(s)).toEqual(r); expect(formatRecurrence(r as Recurrence)).toBe(s); });
it.each(['', 'FREQ=HOURLY', 'FREQ=DAILY;UNTIL=20301231;COUNT=3', 'FREQ=DAILY;BYDAY=MO', 'FREQ=WEEKLY;BYMONTHDAY=3', 'FREQ=MONTHLY;BYDAY=2TU',
  'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;INTERVAL=100', 'FREQ=DAILY;COUNT=1000', 'RRULE:FREQ=DAILY', 'FREQ=DAILY;FOO=1', 'FREQ=DAILY;UNTIL=2030-12-31'])
  ('rejects %s', (s) => expect(parseRecurrence(s)).toBeNull());
it('an UNTIL before the start date is a problem', () => expect(recurrenceProblem(parseRecurrence('FREQ=DAILY;INTERVAL=1;UNTIL=20261101')!, '2026-11-30')).toMatch(/until/));
// expand.test.ts（事项本地时间；ev() 造一条事项，ov() 造一条例外）
it('weekly on Monday and Wednesday, every week', () =>
  expect(dates(occurrences(ev({ starts_at: '2026-11-30T09:00', tz: 'Asia/Shanghai', all_day: false, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE' }), [], '2026-11-30', '2026-12-09')))
    .toEqual(['2026-11-30', '2026-12-02', '2026-12-07', '2026-12-09']));
it('the 31st skips short months', () =>
  expect(dates(occurrences(ev({ starts_at: '2027-01-31', rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31' }), [], '2027-01-01', '2027-07-31')))
    .toEqual(['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']));
it('29 February only in leap years', () =>
  expect(dates(occurrences(ev({ starts_at: '2028-02-29', rrule: 'FREQ=YEARLY;INTERVAL=1' }), [], '2028-01-01', '2033-12-31'))).toEqual(['2028-02-29', '2032-02-29']));
it('local time stays 09:00 across a DST change', () =>
  expect(occurrences(ev({ starts_at: '2027-03-08T09:00', tz: 'America/New_York', all_day: false, rrule: 'FREQ=WEEKLY;INTERVAL=1' }), [], '2027-03-08', '2027-03-22').map(o => o.starts_at))
    .toEqual(['2027-03-08T09:00', '2027-03-15T09:00', '2027-03-22T09:00']));
it('UNTIL is inclusive and COUNT counts from the start', () => {
  expect(dates(occurrences(ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261202' }), [], '2026-11-01', '2026-12-31'))).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
  expect(dates(occurrences(ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=2;COUNT=3' }), [], '2026-12-02', '2026-12-31'))).toEqual(['2026-12-02', '2026-12-04']);
});
it('an override changes only this occurrence; cancelled stays in the list flagged', () => {
  const e = ev({ id: E, starts_at: '2026-11-30T09:00', tz: 'Asia/Shanghai', all_day: false, rrule: 'FREQ=DAILY;INTERVAL=1', title: '晨会' });
  const os = occurrences(e, [ov({ event_id: E, occurrence_date: '2026-12-01', starts_at: '2026-12-01T10:30', title: '晨会（改到10:30）' }), ov({ event_id: E, occurrence_date: '2026-12-02', cancelled: true })], '2026-11-30', '2026-12-02');
  expect(os.map(o => [o.occurrenceDate, o.starts_at, o.title, o.cancelled])).toEqual([
    ['2026-11-30', '2026-11-30T09:00', '晨会', false], ['2026-12-01', '2026-12-01T10:30', '晨会（改到10:30）', false], ['2026-12-02', '2026-12-02T09:00', '晨会', true]]);
});
it('an override whose date no longer matches any occurrence is ignored', () => { /* rule changed from DAILY to weekly MO; override for a Tuesday is not returned */ });
it('a non-repeating event returns itself once when its date is in range', () => { /* … */ });
it('a garbage rrule is treated as non-repeating, never throws', () => { /* rrule 'nonsense' → one occurrence */ });
it('an open-ended rule over a 6-week window stays fast', () => { /* DAILY forever, 42-day range → 42 items, under 50 ms */ });
it('an occurrence keeps the event length when only starts_at is overridden', () => { /* event 09:00–10:00, override starts 11:00 → ends_at 12:00 */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/calendar --testTimeout=10000`。
- [ ] **Step 3: 实现。** 展开：把事项本地的开始时间当作 UTC 数值（`Date.UTC(y, m-1, d, hh, mm)`）作为 `dtstart` 交给 `rrule` 的 `RRule`（`freq`、`interval`、`byweekday`、`bymonthday`、`count`、`until` = `UNTIL` 那天 23:59 的同样表示），用 `between(from 00:00, to 23:59, true)` 取范围内的每一次，再把结果按 UTC 读回 `YYYY-MM-DD[THH:mm]`。不要用库的时区功能。每一次的 `ends_at` = 原开始 + 事项原长度（全天按天数，非全天按分钟）。例外合并：四个可空字段有值就覆盖，`done`、`cancelled` 取例外的。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(calendar): recurrence subset and expansion"`

---

### Task 2: 云端 `event_overrides` 表、规则约束、级联清理、导入顺序

**Files:**
- Create: `supabase/migrations/20261128000100_recurrence.sql`
- Test: `tests/db/event-overrides.test.ts`；扩展 `tests/db/pull-purge.test.ts`、`tests/db/import-backup.test.ts`、`tests/db/sync-tables-rls.test.ts`

**Interfaces:**
- Consumes: 阶段 1–2 的 `rev_seq`、`set_rev_and_updated_at()`、`sync_tables`、`push_change`、`pull_changes`、`purge_expired`、`import_backup`；harness 的 `createTestDb`、`asUser`、`rowOf(..., table)`、`trashAt(..., table)`。
- Produces: 表 `event_overrides`；`events` 上的规则形状约束；新的 `purge_expired`、`import_backup` 定义。

- [ ] **Step 1: 写失败的测试**

```ts
it('an override can be pushed, pulled, and a second insert with the same id overwrites its fields', async () => {
  await push(A, insertEvent({ id: E, rrule: 'FREQ=DAILY;INTERVAL=1' }));
  await push(A, insertOverride({ id: O, event_id: E, occurrence_date: '2026-12-01', done: true }));
  const r = await push(A, insertOverride({ id: O, event_id: E, occurrence_date: '2026-12-01', title: '改了' }, { op_id: newId() }));
  expect(r.status).toBe('applied'); expect(await rowOf(O, 'event_overrides')).toMatchObject({ done: true, title: '改了' });
});
it('(event_id, occurrence_date) is unique among live rows', async () => { /* second id for the same pair → invalid */ });
it.each([['rrule shape', { rrule: 'FREQ=HOURLY' }], ['UNTIL and COUNT', { rrule: 'FREQ=DAILY;UNTIL=20301231;COUNT=3' }]])('events reject %s', async (_n, f) => expect((await push(A, insertEvent(f))).status).toBe('invalid'));
it('events accept every rule the client formats', async () => { /* the four strings from Task 1's parse table */ });
it('purging an event purges its overrides in the same run, and an override of an already purged event is purged too', async () => { /* … rev bumped, content == TABLE_DEFAULTS.event_overrides */ });
it('import restores parents before children and rejects an override whose event is in neither the file nor the cloud', async () => { /* … raises, nothing written */ });
it('import skips an override whose parent is still a tombstone when restore is off', async () => { /* skipped.purged_parent: 1 */ });
it('authenticated can only select event_overrides; anon gets nothing; pull_changes never returns another user\'s overrides', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/db --testTimeout=10000`。
- [ ] **Step 3: 写 migration。**
  - `event_overrides`：公共列照抄 `events`（含 `created_at` 范围 CHECK）；`event_id uuid not null default '00000000-0000-0000-0000-000000000000'`（为了让墓碑有默认值；不加外键，父子关系由函数维护）；`occurrence_date text not null default ''`；`done boolean not null default false`；`cancelled boolean not null default false`；`title text`、`starts_at text`、`ends_at text`、`note text`（可空，默认 null）。CHECK 一律 `purged_at is not null or (...)`：`occurrence_date` 是 `YYYY-MM-DD`；`starts_at`/`ends_at` 为空或是日期/本地时间形状；`title` 为空或不是空白。部分唯一索引 `(user_id, event_id, occurrence_date) where deleted_at is null and purged_at is null`。`(user_id, rev)` 索引、触发器、RLS 四条策略（DELETE `using (false)`）、只授 `select`、`sync_tables` 加一行（`copy_fields = '{}'`）。
  - `events`：`drop constraint events_no_rrule_yet`，加 `events_rrule_shape check (purged_at is not null or rrule is null or rrule ~ '<RRULE_SHAPE>')`，形状与 Task 1 的 `RRULE_SHAPE` 一字不差。
  - `purge_expired`（create or replace，照抄 000300 的最新定义再加）：清理事项后，把 `event_id` 指向已是墓碑的事项、自己还不是墓碑的例外也清空。
  - `import_backup`（create or replace，照抄 000600 的定义再改）：按 `events` 先、`event_overrides` 后的固定顺序处理（不要再按表名字母序）；例外的 `event_id` 在文件和云端（本用户）都找不到时抛错（整个导入回滚）；没开找回选项而父事项是墓碑时跳过，计入 `skipped.purged_parent`。
  - 所有新建或重写的函数都重新写 `revoke … from public, anon, authenticated` 和 `grant … to authenticated`。
- [ ] **Step 4: 运行确认通过**：`npx vitest run tests/db --testTimeout=10000`。
- [ ] **Step 5: 提交**：`git commit -m "feat(db): event overrides, recurrence rule shape, cascade purge and import order"`

---

### Task 3: 类型、本机库第 3 版与三方一致的字段规则

**Files:**
- Modify: `src/domain/types.ts`（`TableName` 加 `'event_overrides'`，`OverrideFields`、`OverrideRecord`）、`src/domain/tables.ts`（`TABLE_DEFAULTS.event_overrides`，必须等于 SQL 默认值）、`src/data/local-db.ts`（`SCHEMA_VERSION = 3`，v2→3 游标归零，建库只在缺失时）、`src/data/validate-event-fields.ts`（规则改用 Task 1 的子集；时区严格检查只对改动的字段，见决定 8）、`src/data/repo.ts`（`SPECS.event_overrides`；`create` 允许调用方给定 `id`，只给例外用）
- Create: `src/data/validate-override-fields.ts`
- Test: 扩展 `tests/data/local-db-upgrade.test.ts`、`tests/db/field-rules.test.ts`（例外和规则字符串的三方一致）、`tests/data/repo.test.ts`、`tests/domain/tables.test.ts`

**Interfaces:**
- Produces: `interface OverrideFields { event_id: string; occurrence_date: string; done: boolean; cancelled: boolean; title: string | null; starts_at: string | null; ends_at: string | null; note: string | null }`；`validateOverrideFields(f: OverrideFields): void`；`validateEventFields(f: EventFields, o?: { changed?: ReadonlySet<string> }): void`（`changed` 不含 `tz` 时对 `tz` 只查形状）；`Repo.create('event_overrides', fields, { id })`。

- [ ] **Step 1: 写失败的测试**

```ts
it('upgrading version 2 keeps todos, events and the queue, adds event_overrides and resets the cursor', async () => { /* seedVersion2 helper next to seedVersion1 */ });
it('the event editor can tick done on an event whose tz this device does not know', async () => {
  /* stored tz 'Mars/Base' written via db.raw; repo.update('events', id, { done: true }) resolves; repo.update(..., { tz: 'Mars/Base2' }) rejects */
});
it('repo.create accepts a given id for event_overrides only', async () => { /* todos with { id } → throws */ });
it('validateEventFields accepts every Task 1 rule and rejects every Task 1 bad rule; an UNTIL before the start is refused', () => { /* … */ });
// field-rules.test.ts: event_overrides rows and rrule strings through validateOverrideFields / validateEventFields, the backup validator (Task 4 adds that column) and push_change agree
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/data tests/domain tests/db/field-rules.test.ts --testTimeout=10000`。
- [ ] **Step 3: 实现。** `Repo.update` 把补丁的键集合传给 `validateEventFields({ changed })`。例外的规则：`occurrence_date` 真实日期；`starts_at`/`ends_at` 为空或真实日期/本地时间；两者都有时结束不早于开始；`title` 为空或非空白且可存储；`note` 为空或可存储。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(data): override records, local database version 3, recurrence rules"`

---

### Task 4: 每一次的写入（确定的例外 id）与备份

**Files:**
- Create: `src/calendar/occurrence-writes.ts`
- Modify: `src/backup/validate.ts`（`SUPPORTED_TABLES` 加 `event_overrides`；`REFERENCES = { event_overrides: { event_id: 'events' } }`，只检查文件内；云端那一半由 Task 2 的服务器函数检查）、`src/ui/Settings.tsx`（导入结果的跳过原因加 `purged_parent` →「所属事项已被永久清除」）
- Test: `tests/calendar/occurrence-writes.test.ts`、扩展 `tests/backup/*.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `Occurrence`；Task 3 的 `Repo.create(..., { id })`。
- Produces:
  - `overrideId(eventId: string, occurrenceDate: string): Promise<string>`（UUID v5，命名空间常量写在文件里）
  - `setOccurrence(repo: Repo, o: Occurrence, patch: Partial<Pick<OverrideFields, 'done' | 'cancelled' | 'title' | 'starts_at' | 'ends_at' | 'note'>>): Promise<void>`（例外不存在就带确定 id 创建，存在就只更新补丁里的字段；补丁里与这一次原本值相同的可空字段写成 `null`）
  - `restoreOccurrence(repo: Repo, o: Occurrence): Promise<void>`（`cancelled = false`，四个可空字段清空）

- [ ] **Step 1: 写失败的测试**

```ts
it('overrideId is a stable UUID v5', async () => { expect(await overrideId(E, '2026-12-01')).toBe(await overrideId(E, '2026-12-01')); expect(isUuid(await overrideId(E, '2026-12-01'))).toBe(true); expect(await overrideId(E, '2026-12-02')).not.toBe(await overrideId(E, '2026-12-01')); });
it('ticking an occurrence creates its override, ticking again updates it', async () => { /* … one override row */ });
it('a value equal to the occurrence default is stored as null', async () => { /* title same as event → null */ });
it('two devices offline each change the same occurrence: one override after sync, the later one wins, both devices equal', async () => { /* createDevice ×2 via pglite cloud */ });
it('backup: overrides export and import; an override whose event is not in the file and not in the cloud rejects the file', async () => { /* … */ });
it('validator rejects an override pointing at an event missing from the file when the file has events', async () => { /* errors name event_overrides[0].event_id */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/calendar tests/backup --testTimeout=10000`。
- [ ] **Step 3: 实现。** UUID v5：`crypto.subtle.digest('SHA-1', namespaceBytes ++ utf8(name))`，取前 16 字节，设版本位 5 和变体位。文件内引用检查只在被引用的事项不在文件里时报错；服务器那一半（云端已有）照 Task 2。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(calendar): occurrence writes with stable override ids; overrides in backups"`

---

### Task 5: 「近期」与月视图接上重复事项

**Files:**
- Modify: `src/agenda/agenda.ts`（`buildAgenda` 多收 `overrides`）、`src/calendar/month.ts`（`eventsByDay` 改为按每一次）、`src/ui/TodosPage.tsx`、`src/ui/CalendarPage.tsx`
- Test: 扩展 `tests/agenda/agenda.test.ts`、`tests/calendar/month.test.ts`、`tests/ui/todos-page.test.tsx`、`tests/ui/calendar-page.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `occurrences`；Task 4 的 `setOccurrence`；`useLiveRecords(repo, engine, 'event_overrides')`。
- Produces:
  - `buildAgenda(todos, events, overrides: OverrideRecord[], o)`；`AgendaItem` 多 `occurrenceDate: string | null`
  - `eventsByDay(events, overrides, days, tz): Map<string, DayEntry[]>`，`DayEntry = { occurrence: Occurrence; time: string | null }`（替换原来的 `EventRecord[]` 值；`eventsOnDay` 跟着改）

- [ ] **Step 1: 写失败的测试**（`now` = `2026-11-30T01:00:00Z`，`tz` = `Asia/Shanghai`）

```ts
it('an important daily event shows each occurrence from today to today+14, never overdue', () => {
  const e = ev({ important: true, starts_at: '2026-11-01', rrule: 'FREQ=DAILY;INTERVAL=1' });
  const items = all(buildAgenda([], [e], [], o()));
  expect(items.map(i => i.date)).toEqual(Array.from({ length: 15 }, (_, k) => addDays('2026-11-30', k))); expect(items.every(i => !i.overdue && i.priority === 'high')).toBe(true);
});
it('a ticked occurrence leaves the list and shows under done; a cancelled one is never shown', () => { /* … */ });
it('a trashed parent hides its occurrences and overrides everywhere', () => { /* agenda and eventsByDay both empty */ });
it('a weekly 09:00 New York event moves by an hour on a Shanghai device after the DST change', () => {
  /* eventsByDay over 2027-03-08..2027-03-22 → times 22:00 then 21:00 (Shanghai) */
});
it('the month grid shows a moved occurrence on its new day and time', () => { /* override starts_at another day */ });
it('ticking a recurring item in 近期 writes that occurrence\'s override done', async () => { /* UI test */ });
it('a garbage rrule shows the event once and nothing throws', () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/agenda tests/calendar tests/ui --testTimeout=10000`。
- [ ] **Step 3: 实现。** 「近期」只对重要的重复事项展开 `[today, today+14]`（设备时区的今天），被取消的跳过、`done` 的进已完成段（决定 5：已完成段里的重复事项只来自 `done = true` 的例外，与范围无关）。月视图展开可见的 42 天；非全天的每一次按 `zonedToInstant(本地时间, e.tz)` 换到设备时区决定落在哪天、几点（保留阶段 2 的回退规则）。仍要保持阶段 2 的一次遍历、预先算好排序键。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): recurring occurrences in the upcoming list and the month view"`

---

### Task 6: 编辑框：重复设置、修改与删除的范围

**Files:**
- Create: `src/ui/RepeatFields.tsx`、`src/ui/ScopeDialog.tsx`
- Modify: `src/ui/EventEditor.tsx`、`src/ui/Shell.tsx`（打开某一次时把 `Occurrence` 传给编辑框）、`src/ui/styles.css`
- Test: `tests/ui/event-editor.test.tsx`、`tests/ui/repeat-fields.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `Recurrence`、`parseRecurrence`、`formatRecurrence`、`recurrenceProblem`；Task 4 的 `setOccurrence`；阶段 2 的 `changedFields`。
- Produces: `EventEditor({ repo, initial, occurrence?, onClose })`（`occurrence` 有值时是在编辑重复事项的某一次）；`RepeatFields({ value, startDate, onChange })`（`value: Recurrence | null`）。

- [ ] **Step 1: 写失败的测试**

```tsx
it('sets a weekly rule on Monday and Wednesday, every 2 weeks, ending after 10 times', async () => {
  /* 重复 → 每周; 每 2 周; tick 一 and 三; 结束 → 共几次 10 → saved rrule 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10' */
});
it('a weekly rule needs at least one weekday', async () => { /* untick all → 请至少选一天, nothing saved */ });
it('editing an event that already repeats keeps its rule when only the title changes', async () => { /* patch has no rrule key — the stage 2 carry note */ });
it('saving an occurrence asks 仅这一次 / 全部; 仅这一次 writes only the changed fields to the override', async () => { /* … */ });
it('全部 changes the event itself and keeps existing overrides', async () => { /* … */ });
it('deleting an occurrence asks 仅删除这一次 / 删除整个重复事项', async () => { /* 仅删除这一次 → cancelled true; 删除整个 → event trashed */ });
it('a non-repeating event is saved and deleted without the scope question', async () => { /* … */ });
it('an event whose tz is unknown on this device shows the notice and offers 改用本机时区', async () => { /* … */ });
it('the scope dialog is keyboard-usable and traps focus like the editor', async () => { /* … */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/ui/event-editor.test.tsx tests/ui/repeat-fields.test.tsx --testTimeout=10000`。
- [ ] **Step 3: 实现。** 文案：「重复」（不重复/每天/每周/每月/每年）、「每 N 天」「每 N 周」「每 N 月」「每 N 年」、星期按钮「一 二 三 四 五 六 日」、「每月 X 日」、「结束」（永不/到某天/共几次）。范围对话框：保存时「只改这一次」「修改全部」「取消」；删除时「仅删除这一次」「删除整个重复事项」「取消」。错误映射沿用阶段 2，新加：规则问题→「重复设置有误」、没选星期→「请至少选一天」。编辑框里事项的 `rrule` 只有用户改了重复设置才进补丁。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): repeat settings and this-occurrence / all scopes in the event editor"`

---

### Task 7: 「同步失败」的「放弃」与更新提示的层级

**Files:**
- Modify: `src/data/repo.ts`（`discardFailed(seq: number): Promise<void>`）、`src/ui/Settings.tsx`、`src/ui/styles.css`（更新提示的 `z-index` 高于编辑框）
- Test: `tests/data/repo.test.ts`、`tests/ui/settings.test.tsx`、`tests/ui/styles.test.ts`

**Interfaces:**
- Consumes: `SyncEngine.sync`、`LocalDb.setMeta('cursor', 0)`。
- Produces: `Repo.discardFailed(seq)`（只删失败的那一条；同一个事务里，如果这条记录没有别的待上传或失败的操作，删掉本机这份记录；随后由调用方把游标归零并同步）

- [ ] **Step 1: 写失败的测试**

```ts
it('discardFailed removes only that failed op and, when nothing else is queued for the record, the local copy', async () => { /* … */ });
it('discardFailed refuses a pending (not failed) op', async () => { /* throws */ });
it('放弃 asks first, then resets the cursor and syncs, and the server version comes back', async () => { /* UI test with a cloud that has the record */ });
it('cancelling the question keeps the failed op', async () => { /* … */ });
it('the update prompt sits above an open editor', () => { /* .update-prompt z-index > .modal-backdrop z-index in styles.css */ });
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run tests/data/repo.test.ts tests/ui/settings.test.tsx tests/ui/styles.test.ts --testTimeout=10000`。
- [ ] **Step 3: 实现。** 确认文案见决定 7。放弃后显示「已放弃，正在从云端恢复…」，同步结束后列表自动刷新。
- [ ] **Step 4: 运行确认通过**：同上命令，再跑全部测试。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): discard a failed change; update prompt above dialogs"`

---

### Task 8: 多设备与离线测试（重复事项）

**Files:**
- Test: `tests/sync/recurring-convergence.test.ts`

**Interfaces:**
- Consumes: 阶段 1–2 的测试替身；`seedVersion2`（Task 3）；Task 4 的 `setOccurrence`；Task 5 的 `buildAgenda`。

- [ ] **Step 1: 写测试**（引擎对表是通用的，预期直接通过；失败说明有遗漏，按 systematic-debugging 修根因，不改弱测试）

```ts
it('a repeating event made on one device expands identically on the other', async () => { /* … */ });
it('two devices tick the same occurrence offline: one override, both done', async () => { /* … */ });
it('one device cancels an occurrence, the other renames it offline: one override with both fields', async () => { /* field-level merge */ });
it('trashing the parent hides its overrides on both devices; restoring brings them back', async () => { /* … */ });
it('a purged parent turns its overrides into tombstones on every device', async () => { /* purge_expired as cron */ });
it('a stage-2.5 device that upgrades pulls the overrides it skipped before', async () => { /* seedVersion2 with a high cursor */ });
```

- [ ] **Step 2: 运行**：`npx vitest run tests/sync --testTimeout=10000`，全部通过。
- [ ] **Step 3: 提交**：`git commit -m "test(sync): recurring events and overrides converge"`

---

### Task 9: 部署与真机检查（需要用户本人）

**Files:**
- Modify: `docs/superpowers/plans/verification.md`（加「阶段 3」一节）

> **部署顺序（重要）：**① `npx supabase db push --remote`（只有 `20261128000100_recurrence.sql`）；② 把 `stage-3-recurring` 快进合并到 `main` 并推送；③ **每台设备都点「更新」**（Windows 先关掉其他标签页）；④ 之后才建重复事项。旧版本编辑重复事项会清掉它的规则（决定 9）。不要把前端回滚到旧版本。

- [ ] **Step 1: iPhone（主屏幕打开）和 Windows 浏览器各过一遍，结果记进 `verification.md`：**
  1. 更新后原有待办、事项、天气都在，没有「同步失败」。
  2. 建一个每周一、三 09:00 的重要事项：月视图每周一、三都有；「近期」里只出现从今天起的几次，没有「已过期」。
  3. 勾选其中一次：只那一次划线，下一次仍未完成；另一台设备一致。
  4. 打开某一次改时间，选「只改这一次」：只那一天变；选「修改全部」：所有次都变，改过的那一次保持它自己的时间。
  5. 删除某一次选「仅删除这一次」：只那一天消失；删除整个：全部进回收站，恢复后都回来。
  6. 建一个每月 31 日的事项：2 月、4 月等没有。
  7. 两台设备断网，各自改同一次（一台勾完成，一台改标题），恢复后两边一致且两处改动都在。
  8. 「同步失败」里如有条目，「放弃」后本机恢复成云端版本。
  9. 编辑框打开时出现新版本，更新提示在编辑框上面。
  10. 导出完整备份，文件里 `event_overrides` 有数据；导入后全部「跳过」。
- [ ] **Step 2: 提交**：`git add docs/superpowers/plans/verification.md && git commit -m "docs: stage 3 verification results"`
