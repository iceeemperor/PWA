-- Stage 7: record tables. The record_tables and record_rows tables and their field rules, then the record parts of
-- push_fields_problem, push_change (cells and cell colours merged by key), purge_expired (rows purged with their
-- table) and import_backup (tables before rows, the parent check).
--
-- Sections of this file:
--   1. helper functions for the CHECKs (columns, chart, cells, cell colours)
--   2. the two tables, their triggers, row-level security and privileges, their indexes and their sync_tables rows
--   3. push_fields_problem with the record JSON shapes
--   4. push_change: cells and cell_colors merged by key (plan decision 2)
--   5. purge_expired: a purged table's rows are purged with it
--   6. import_backup: tables before rows; a row's table must be in the file or the cloud (plan decision 11)
--
-- Both tables follow journal exactly for the common columns, the trigger, row-level security and privileges:
-- signed-in users may only SELECT their rows; every write goes through the security definer functions push_change and
-- import_backup, which are table-generic and pick the tables up from sync_tables. anon gets nothing.
--
-- Content columns. Every one has a DEFAULT and none is UNIQUE, because purge_expired resets them to their DEFAULT,
-- and the defaults equal TABLE_DEFAULTS.record_tables and TABLE_DEFAULTS.record_rows in src/domain/tables.ts (plan
-- decision 4). Every content CHECK lets a tombstone (purged_at set) pass. The rules for a live row are those of
-- src/data/validate-record-fields.ts, rule for rule (tests/helpers/record-cases.ts runs the same cases on both sides);
-- "characters" are code points (char_length), "blank" trims the characters JavaScript's String.prototype.trim removes,
-- and an id is a lowercase UUID:
--   record_tables.name     not blank, at most 100 characters
--   record_tables.columns  a JSON array of at most 60 columns, at most 30 of them with hidden false (decision 9). A
--                          column has id, name, type and hidden, and may have unit, unit_position, legend and options;
--                          no other key. id: an id, no two equal. name: a string of at most 50 characters (may be
--                          blank). type: text, number, date, code, status or check. hidden: a boolean. A type's
--                          settings are checked whatever the type (they may stay on a column whose type changed):
--                          unit a string of at most 10 characters; unit_position before or after; legend an array of
--                          at most 100 { code, label } (exactly these keys), code not blank, at most 10 characters, no
--                          two equal in the column, label a string of at most 50 characters; options an array of at
--                          most 12 { id, label, color } (exactly these keys), id an id, no two equal in the column,
--                          label a string of at most 30 characters, color one of the eight colours.
--   record_tables.chart    exactly { sum_column, group_column, date_column, period }: the first three null or an id
--                          (not checked against the columns: a stale one counts as not chosen, decision 5), period
--                          week or month
--   record_rows.table_id   an id (no foreign key, as event_overrides.event_id: a tombstone's is reset to the zero
--                          uuid, and the parent link is kept by purge_expired and import_backup). Stored as text so
--                          an uppercase id is refused rather than folded to lowercase, as on the client.
--   record_rows.cells      a JSON object; each key a non-empty string of at most 40 characters (not checked against
--                          the columns, decision 3); each value a string of at most 2000 characters, a number or a
--                          boolean. Never null: a null in an edit clears the key (decision 2) and is not stored.
--   record_rows.cell_colors  a JSON object with the same keys rule; each value one of the eight colours
--   record_rows.row_color  null or one of the eight colours
-- The eight colours: green, red, blue, yellow, orange, purple, gray, teal. Strings cannot hold U+0000 or a lone
-- surrogate: Postgres text and jsonb refuse them before any CHECK runs. A JSON number is always finite.

-- 1. Helpers. immutable, so a CHECK may call them. They return false (never null, never an error) for a value of the
-- wrong shape. The tests that would raise on another shape (jsonb_array_length, jsonb_object_keys, jsonb_each) run
-- only after a separate plpgsql IF has checked the shape (an SQL AND or OR does not promise an order); once that check
-- has passed, nothing in the OR-chained tests that follow can raise. Used by CHECKs and push_fields_problem only;
-- nobody calls them through the API.

create function record_id_ok(p jsonb) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_typeof(p) = 'string'
                  and (p #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)
$$;

create function record_text_ok(p jsonb, p_max int) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_typeof(p) = 'string' and char_length(p #>> '{}') <= p_max, false)
$$;

create function record_color_ok(p jsonb) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_typeof(p) = 'string'
                  and (p #>> '{}') in ('green', 'red', 'blue', 'yellow', 'orange', 'purple', 'gray', 'teal'), false)
$$;

create function record_legend_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
declare
  -- The characters JavaScript's String.prototype.trim removes, as in todos_title_not_blank.
  v_ws    constant text := E' \t\n\f\r\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
  v_item  jsonb;
  v_codes text[] := '{}';
begin
  if jsonb_typeof(p) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p) > 100 then
    return false;
  end if;
  for v_item in select e from jsonb_array_elements(p) e loop
    if jsonb_typeof(v_item) <> 'object' then
      return false;
    end if;
    if (select count(*) from jsonb_object_keys(v_item)) <> 2 or not (v_item ?& array['code', 'label'])
       or not record_text_ok(v_item -> 'code', 10) or btrim(v_item ->> 'code', v_ws) = ''
       or not record_text_ok(v_item -> 'label', 50)
       or (v_item ->> 'code') = any (v_codes) then
      return false;
    end if;
    v_codes := v_codes || (v_item ->> 'code');
  end loop;
  return true;
end
$$;

create function record_options_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_ids  text[] := '{}';
begin
  if jsonb_typeof(p) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p) > 12 then
    return false;
  end if;
  for v_item in select e from jsonb_array_elements(p) e loop
    if jsonb_typeof(v_item) <> 'object' then
      return false;
    end if;
    if (select count(*) from jsonb_object_keys(v_item)) <> 3 or not (v_item ?& array['id', 'label', 'color'])
       or not record_id_ok(v_item -> 'id')
       or not record_text_ok(v_item -> 'label', 30)
       or not record_color_ok(v_item -> 'color')
       or (v_item ->> 'id') = any (v_ids) then
      return false;
    end if;
    v_ids := v_ids || (v_item ->> 'id');
  end loop;
  return true;
end
$$;

create function record_columns_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
declare
  v_col     jsonb;
  v_ids     text[] := '{}';
  v_visible int := 0;
begin
  if jsonb_typeof(p) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(p) > 60 then
    return false;
  end if;
  for v_col in select e from jsonb_array_elements(p) e loop
    if jsonb_typeof(v_col) <> 'object' then
      return false;
    end if;
    if exists (select 1 from jsonb_object_keys(v_col) k
                   where k not in ('id', 'name', 'type', 'hidden', 'unit', 'unit_position', 'legend', 'options'))
       or not (v_col ?& array['id', 'name', 'type', 'hidden'])
       or not record_id_ok(v_col -> 'id') or (v_col ->> 'id') = any (v_ids)
       or not record_text_ok(v_col -> 'name', 50)
       or jsonb_typeof(v_col -> 'type') <> 'string'
       or (v_col ->> 'type') not in ('text', 'number', 'date', 'code', 'status', 'check')
       or jsonb_typeof(v_col -> 'hidden') <> 'boolean'
       -- A type's settings are checked whatever the type.
       or (v_col ? 'unit' and not record_text_ok(v_col -> 'unit', 10))
       or (v_col ? 'unit_position' and v_col -> 'unit_position' not in ('"before"'::jsonb, '"after"'::jsonb))
       or (v_col ? 'legend' and not record_legend_ok(v_col -> 'legend'))
       or (v_col ? 'options' and not record_options_ok(v_col -> 'options')) then
      return false;
    end if;
    v_ids := v_ids || (v_col ->> 'id');
    if v_col -> 'hidden' = 'false'::jsonb then
      v_visible := v_visible + 1;
    end if;
  end loop;
  return v_visible <= 30;
end
$$;

create function record_chart_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then
    return false;
  end if;
  if (select count(*) from jsonb_object_keys(p)) <> 4
     or not (p ?& array['sum_column', 'group_column', 'date_column', 'period']) then
    return false;
  end if;
  return (jsonb_typeof(p -> 'sum_column') = 'null' or record_id_ok(p -> 'sum_column'))
     and (jsonb_typeof(p -> 'group_column') = 'null' or record_id_ok(p -> 'group_column'))
     and (jsonb_typeof(p -> 'date_column') = 'null' or record_id_ok(p -> 'date_column'))
     and p -> 'period' in ('"week"'::jsonb, '"month"'::jsonb);
end
$$;

create function record_cells_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then
    return false;
  end if;
  return not exists (
    select 1 from jsonb_each(p) e
     where e.key = '' or char_length(e.key) > 40
        or case jsonb_typeof(e.value)
             when 'boolean' then false
             -- jsonb holds any decimal; JavaScript reads one beyond the double range as Infinity, which the client
             -- refuses. The cast runs only for a number.
             when 'number' then abs((e.value #>> '{}')::numeric) > 1.7976931348623157e308
             when 'string' then char_length(e.value #>> '{}') > 2000
             else true
           end);
end
$$;

create function record_cell_colors_ok(p jsonb) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then
    return false;
  end if;
  return not exists (
    select 1 from jsonb_each(p) e
     where e.key = '' or char_length(e.key) > 40 or not record_color_ok(e.value));
end
$$;

revoke execute on function record_id_ok(jsonb), record_text_ok(jsonb, int), record_color_ok(jsonb),
  record_legend_ok(jsonb), record_options_ok(jsonb), record_columns_ok(jsonb), record_chart_ok(jsonb),
  record_cells_ok(jsonb), record_cell_colors_ok(jsonb)
  from public, anon, authenticated;

-- 2. The tables.

create table record_tables (
  id         uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rev        bigint not null default 0,
  deleted_at timestamptz,
  purged_at  timestamptz,
  -- Content columns.
  name       text not null default '',
  columns    jsonb not null default '[]',
  chart      jsonb not null default '{"sum_column": null, "group_column": null, "date_column": null, "period": "month"}',

  constraint record_tables_created_at_range
    check (created_at >= '2000-01-01 00:00:00+00' and created_at < '10000-01-01 00:00:00+00'),
  -- coalesce(..., false) wherever a NULL could appear: a CHECK that evaluates to NULL passes, so a NULL must fail here.
  constraint record_tables_name_valid check (purged_at is not null or coalesce(char_length(name) <= 100
    and btrim(name, E' \t\n\f\r\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF') <> '', false)),
  constraint record_tables_columns_shape check (purged_at is not null or record_columns_ok(columns)),
  constraint record_tables_chart_shape check (purged_at is not null or record_chart_ok(chart))
);

create table record_rows (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  rev         bigint not null default 0,
  deleted_at  timestamptz,
  purged_at   timestamptz,
  -- Content columns.
  table_id    text not null default '00000000-0000-0000-0000-000000000000',
  cells       jsonb not null default '{}',
  cell_colors jsonb not null default '{}',
  row_color   text,

  constraint record_rows_created_at_range
    check (created_at >= '2000-01-01 00:00:00+00' and created_at < '10000-01-01 00:00:00+00'),
  constraint record_rows_table_id_form check (purged_at is not null or coalesce(
    table_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)),
  constraint record_rows_cells_shape check (purged_at is not null or record_cells_ok(cells)),
  constraint record_rows_cell_colors_shape check (purged_at is not null or record_cell_colors_ok(cell_colors)),
  constraint record_rows_row_color_valid check (purged_at is not null or row_color is null
    or coalesce(row_color in ('green', 'red', 'blue', 'yellow', 'orange', 'purple', 'gray', 'teal'), false))
);

create index record_tables_user_id_rev_idx on record_tables (user_id, rev);
create index record_rows_user_id_rev_idx on record_rows (user_id, rev);
-- A table's rows: the purge cascade and the client's per-table reads.
create index record_rows_user_id_table_id_idx on record_rows (user_id, table_id);

-- rev, updated_at and created_at are kept by the same trigger function as the other tables.
create trigger record_tables_set_rev_and_updated_at
  before insert or update on record_tables
  for each row execute function set_rev_and_updated_at();
create trigger record_rows_set_rev_and_updated_at
  before insert or update on record_rows
  for each row execute function set_rev_and_updated_at();

-- Row-level security: one policy per command, each user sees only their own rows. The delete policy matches nothing:
-- tombstones stay forever. The insert and update policies back up the missing grants.
alter table record_tables enable row level security;

create policy record_tables_select on record_tables for select to authenticated
  using (user_id = auth.uid());
create policy record_tables_insert on record_tables for insert to authenticated
  with check (user_id = auth.uid());
create policy record_tables_update on record_tables for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy record_tables_delete on record_tables for delete to authenticated
  using (false);

alter table record_rows enable row level security;

create policy record_rows_select on record_rows for select to authenticated
  using (user_id = auth.uid());
create policy record_rows_insert on record_rows for insert to authenticated
  with check (user_id = auth.uid());
create policy record_rows_update on record_rows for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy record_rows_delete on record_rows for delete to authenticated
  using (false);

-- SELECT only, for pull_changes (security invoker). Whatever a project hands out by default is revoked first.
revoke all on record_tables from anon, authenticated;
grant select on record_tables to authenticated;
revoke all on record_rows from anon, authenticated;
grant select on record_rows to authenticated;

-- No conflict copies (design 5): a row merges by cell, and columns and chart are replaced whole.
insert into sync_tables (name, copy_fields) values ('record_tables', '{}');
insert into sync_tables (name, copy_fields) values ('record_rows', '{}');

-- 3. push_fields_problem, as in 20261129000100_notes.sql (the todos and notes checks are unchanged), plus the JSON
-- shapes of record tables and rows, with the helpers the CHECKs use. name, table_id and row_color are plain text: the
-- generic loop checks their JSON type and the CHECKs their content. A null row_color is fine (the column is nullable);
-- a null cells, cell_colors, columns or chart is not.
create or replace function public.push_fields_problem(p_table text, p_fields jsonb, p_cols text[]) returns text
language plpgsql stable
set search_path = public, pg_temp
as $$
declare
  v_col      text;
  v_type     text;
  v_nullable boolean;
  v_jt       text;
  v_str      text;
  v_ok       boolean;
begin
  for v_col, v_type, v_nullable in
    select c.column_name::text, c.data_type::text, c.is_nullable = 'YES'
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_table and c.column_name::text = any (p_cols)
     order by c.ordinal_position
  loop
    v_jt := jsonb_typeof(p_fields -> v_col);
    if v_jt = 'null' then
      if not v_nullable then
        return format('%s must not be null', v_col);
      end if;
      continue;
    end if;
    v_str := case when v_jt = 'string' then p_fields ->> v_col end;
    v_ok := case v_type
      when 'text' then v_jt = 'string'
      when 'uuid' then v_jt = 'string'
      when 'boolean' then v_jt = 'boolean'
      when 'date' then v_jt = 'string' and v_str ~ '^\d{4}-\d{2}-\d{2}$'
      when 'timestamp with time zone' then v_jt = 'string'
        and v_str ~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$'
      when 'smallint' then v_jt = 'number'
      when 'integer' then v_jt = 'number'
      when 'bigint' then v_jt = 'number'
      when 'numeric' then v_jt = 'number'
      else true
    end;
    if not v_ok then
      return format('%s has the wrong type or form', v_col);
    end if;
  end loop;

  -- Shapes inside JSON columns.
  if p_table = 'todos' and 'steps' = any (p_cols) then
    if jsonb_typeof(p_fields -> 'steps') <> 'array' then
      return 'steps must be an array';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_fields -> 'steps') e
       where case
               when jsonb_typeof(e) <> 'object' then true
               else (select count(*) from jsonb_object_keys(e)) <> 3
                 or jsonb_typeof(e -> 'id') is distinct from 'string' or e ->> 'id' = ''
                 or jsonb_typeof(e -> 'text') is distinct from 'string'
                 or jsonb_typeof(e -> 'done') is distinct from 'boolean'
             end) then
      return 'every step must be { id: non-empty string, text: string, done: boolean }';
    end if;
  end if;
  if p_table = 'notes' then
    if 'checklist' = any (p_cols) and not notes_checklist_ok(p_fields -> 'checklist') then
      return 'every checklist item must be { id: non-empty string, text: string, done: boolean }';
    end if;
    if 'labels' = any (p_cols) and not notes_labels_ok(p_fields -> 'labels') then
      return 'labels must be at most 20 different non-blank strings of at most 50 characters';
    end if;
    if 'origin' = any (p_cols) and jsonb_typeof(p_fields -> 'origin') <> 'null' and not notes_origin_ok(p_fields -> 'origin') then
      return 'origin must be { source_table, source_id, source_label, overwritten_at }';
    end if;
  end if;
  if p_table = 'record_tables' then
    if 'columns' = any (p_cols) and not record_columns_ok(p_fields -> 'columns') then
      return 'columns must be a list of at most 60 columns (30 visible) of { id, name, type, hidden } with only their own settings';
    end if;
    if 'chart' = any (p_cols) and not record_chart_ok(p_fields -> 'chart') then
      return 'chart must be { sum_column, group_column, date_column, period }';
    end if;
  end if;
  if p_table = 'record_rows' then
    if 'cells' = any (p_cols) and not record_cells_ok(p_fields -> 'cells') then
      return 'cells must be an object of text of at most 2000 characters, numbers or true or false, under keys of 1 to 40 characters';
    end if;
    if 'cell_colors' = any (p_cols) and not record_cell_colors_ok(p_fields -> 'cell_colors') then
      return 'cell_colors must be an object of colours under keys of 1 to 40 characters';
    end if;
  end if;
  return null;
end
$$;
revoke execute on function public.push_fields_problem(text, jsonb, text[]) from public, anon, authenticated;

-- 4. push_change, as in 20261201000100_journal.sql, with one addition (plan decision 2); everything else is unchanged:
--   * an insert or update of a live record_rows row (an update, or an insert whose id is already live, which push_change
--     applies as an update) merges cells and cell_colors by key into the stored ones, then strips the nulls with
--     jsonb_strip_nulls: the edit's keys replace the stored ones, a null clears its key, the other keys stay. The merged
--     row is what push_fields_problem and the CHECKs see. row_color and table_id are replaced as usual. The result is
--     kept in applied_ops like any other, so a replayed op_id returns it and merges nothing again. A stale edit (base_rev
--     not the stored rev) of a row is not a conflict (conflict false): a merge by cell loses nothing (design 5). A
--     stale edit of a record table still reports conflict true (columns and chart are replaced whole, the last
--     writer wins). Neither makes a copy (copy_fields is empty for both tables).
--   * an insert of a new id is not merged: its cells are stored as they come, so a null cell there is invalid.
create or replace function push_change(p_table text, p_op jsonb) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The characters JavaScript's String.prototype.trim removes, as in todos_title_not_blank.
  v_ws       constant text := E' \t\n\f\r\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
  v_uid      uuid := auth.uid();
  v_op_id    uuid;
  v_id       uuid;
  v_kind     text;
  v_base_rev bigint;
  v_fields   jsonb;
  v_cols     text[];
  v_ins_cols text[];
  v_row      jsonb;
  v_new      jsonb;
  v_conflict boolean := false;
  v_dropped  text;
  v_result   jsonb;
  v_problem  text;
  v_copies   int := 0;
  v_ck       text[];
  v_merged   boolean := false;
  v_live     jsonb;
  v_body     text;
  v_date     text;
  v_mf       text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not exists (select 1 from public.sync_tables where name = p_table) then
    raise exception 'unknown_table' using errcode = '42P01';
  end if;

  begin
    if jsonb_typeof(p_op) is distinct from 'object' then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                'message', 'operation must be a JSON object');
    end if;
    if (p_op ->> 'op_id') is null or (p_op ->> 'id') is null then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                'message', 'op_id and id are required');
    end if;
    v_op_id    := (p_op ->> 'op_id')::uuid;
    v_id       := (p_op ->> 'id')::uuid;
    v_kind     := p_op ->> 'kind';
    v_base_rev := (p_op ->> 'base_rev')::bigint;
    v_fields   := coalesce(p_op -> 'fields', '{}'::jsonb);

    if v_kind is null or v_kind not in ('insert', 'update', 'delete', 'restore') then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                'message', 'unknown kind');
    end if;
    if jsonb_typeof(v_fields) <> 'object' then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                'message', 'fields must be a JSON object');
    end if;

    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || v_op_id::text, 0));

    select a.result into v_result from public.applied_ops a where a.user_id = v_uid and a.op_id = v_op_id;
    if found then
      return v_result;
    end if;

    -- A journal insert takes its day lock BEFORE the row lock below. Lock order is always day lock, then row: otherwise
    -- an insert of the day's live id (row lock held, waiting for the day) and an insert of a new id for that day (day
    -- lock held, waiting for the live row) deadlock. Inserts for one user and day wait for each other, so two new ids
    -- for a free day never both insert.
    if p_table = 'journal' and v_kind = 'insert' and jsonb_typeof(v_fields -> 'date') = 'string' then
      perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':journal:' || (v_fields ->> 'date'), 0));
    end if;
    -- A journal restore takes the same day lock, for the entry's date read without a row lock (the row lock comes
    -- next, so the order stays day lock, then row). Otherwise an insert for that day could see no live entry while
    -- the restore is uncommitted, and both would race into the unique index. The date check below runs again under
    -- both locks. Clients never change an entry's date; if one did meanwhile, the unique index still refuses (invalid).
    if p_table = 'journal' and v_kind = 'restore' then
      select j.date into v_date from public.journal j where j.id = v_id and j.user_id = v_uid;
      if v_date is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':journal:' || v_date, 0));
      end if;
    end if;

    execute format('select to_jsonb(t) from public.%I t where t.id = $1 and t.user_id = $2 for update', p_table)
      into v_row using v_id, v_uid;

    select coalesce(array_agg(c.column_name::text order by c.ordinal_position)
                    filter (where v_fields ? c.column_name::text), '{}')
      into v_ins_cols
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_table
       and c.column_name not in ('user_id', 'updated_at', 'rev', 'deleted_at', 'purged_at', 'id');
    select coalesce(array_agg(x), '{}') into v_cols from unnest(v_ins_cols) x where x <> 'created_at';

    -- The journal: one live entry per day. An insert for a day that already has one (whatever its id) is merged into
    -- that entry (plan decisions 1 and 3), before the pushed id's own row is looked at (it may be new, trashed or gone).
    -- The day lock is already held (taken above, before the row lock).
    -- An insert whose own id is live on day D1 but whose date is D2 merges into D2's entry; clients never change a date.
    if p_table = 'journal' and v_kind = 'insert' and jsonb_typeof(v_fields -> 'date') = 'string' then
      select to_jsonb(j) into v_live from public.journal j
       where j.user_id = v_uid and j.date = v_fields ->> 'date' and j.deleted_at is null and j.purged_at is null
       for update;
      if v_live is not null then
        v_problem := public.push_fields_problem(p_table, v_fields, v_ins_cols);
        if v_problem is not null then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                    'merged', false, 'message', v_problem);
        end if;
        -- Only the body is merged, but an encrypted entry is refused here as journal_not_encrypted refuses a plain
        -- insert, with the same message, instead of being merged as plain text.
        if (v_fields ? 'encrypted' and v_fields -> 'encrypted' is distinct from 'false'::jsonb)
           or (v_fields ? 'crypto' and v_fields -> 'crypto' is distinct from 'null'::jsonb) then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                    'merged', false, 'message',
                                    'new row for relation "journal" violates check constraint "journal_not_encrypted"');
        end if;
        v_merged := true;
        v_new := v_live;
        if jsonb_typeof(v_fields -> 'body') = 'string' then
          -- Decision 1, with the whitespace set of v_ws: a blank incoming body, or the same body, changes nothing; a
          -- stored body that is empty after trimming its end is replaced; otherwise the body is appended under a rule.
          v_body := v_live ->> 'body';
          if btrim(v_fields ->> 'body', v_ws) <> '' and v_fields ->> 'body' <> v_body then
            if rtrim(v_body, v_ws) = '' then
              v_body := v_fields ->> 'body';
            else
              v_body := v_body || E'\n\n---\n\n' || (v_fields ->> 'body');
            end if;
            update public.journal as t set body = v_body
             where t.id = (v_live ->> 'id')::uuid and t.user_id = v_uid
            returning to_jsonb(t) into v_new;
          end if;
        end if;
      end if;
    end if;

    if v_merged then
      null;  -- v_new is the merged entry; the pushed id's own row is left as it is.
    elsif v_row is null then
      if v_kind <> 'insert' then
        return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                  'message', 'record not found');
      end if;
      v_problem := public.push_fields_problem(p_table, v_fields, v_ins_cols);
      if v_problem is not null then
        return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                  'message', v_problem);
      end if;
      select coalesce(jsonb_object_agg(x, v_fields -> x), '{}') into v_fields from unnest(v_ins_cols) x;
      execute format(
        'insert into public.%1$I as t (id, user_id%2$s) '
        'select $1, $2%3$s from jsonb_populate_record(null::public.%1$I, $3) r returning to_jsonb(t)',
        p_table,
        coalesce((select string_agg(format(', %I', x), '') from unnest(v_ins_cols) x), ''),
        coalesce((select string_agg(format(', r.%I', x), '') from unnest(v_ins_cols) x), ''))
        into v_new using v_id, v_uid, v_fields;
    elsif v_row ->> 'purged_at' is not null then
      v_dropped := 'dropped_purged';
    elsif v_kind in ('insert', 'update') and v_row ->> 'deleted_at' is not null then
      v_dropped := 'dropped_trashed';
    else
      if v_kind in ('insert', 'update') then
        -- record_rows: cells and cell_colors are merged by key into the stored ones (plan decision 2, mergeKeys in
        -- src/domain/tables.ts): a key of the edit replaces the stored one, a null removes it, the other keys stay,
        -- and a stored value that is not an object counts as {}. An edit value that is not an object is not merged
        -- (it fails the checks below, as on the client). The merged value is what is checked and stored.
        if p_table = 'record_rows' then
          foreach v_mf in array array['cells', 'cell_colors'] loop
            if jsonb_typeof(v_fields -> v_mf) = 'object' then
              v_fields := jsonb_set(v_fields, array[v_mf], jsonb_strip_nulls(
                case when jsonb_typeof(v_row -> v_mf) = 'object' then v_row -> v_mf else '{}'::jsonb end
                || (v_fields -> v_mf)));
            end if;
          end loop;
        end if;
        v_problem := public.push_fields_problem(p_table, v_fields, v_cols);
        if v_problem is not null then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                    'message', v_problem);
        end if;
        select coalesce(jsonb_object_agg(x, v_fields -> x), '{}') into v_fields from unnest(v_cols) x;
        -- A record row's cells were merged above, so a stale edit of one loses nothing: not a conflict.
        v_conflict := v_kind = 'update' and v_base_rev is distinct from (v_row ->> 'rev')::bigint
                      and p_table <> 'record_rows';
        -- A copy keeps the whole old content when this edit overwrites a copy_fields value it did not see.
        if v_conflict and exists (
          select 1 from public.sync_tables s, unnest(s.copy_fields) f
           where s.name = p_table and f = any (v_cols) and v_row -> f is distinct from v_fields -> f) then
          perform public.conflict_copy(v_uid, p_table, v_id, v_row, p_op ->> 'tz');
          v_copies := 1;
        end if;
        if cardinality(v_cols) > 0 then
          execute format(
            'update public.%1$I as t set %2$s from jsonb_populate_record(null::public.%1$I, $3) r '
            'where t.id = $1 and t.user_id = $2 returning to_jsonb(t)',
            p_table,
            (select string_agg(format('%1$I = r.%1$I', x), ', ') from unnest(v_cols) x))
            into v_new using v_id, v_uid, v_fields;
        end if;
      elsif v_kind = 'delete' then
        if v_row ->> 'deleted_at' is null then
          execute format('update public.%I as t set deleted_at = now() where t.id = $1 and t.user_id = $2 returning to_jsonb(t)', p_table)
            into v_new using v_id, v_uid;
        end if;
      else -- restore
        -- The journal: an entry cannot come back to a day that has another live entry (plan decision 8).
        if p_table = 'journal' and v_row ->> 'deleted_at' is not null and exists (
          select 1 from public.journal j
           where j.user_id = v_uid and j.date = v_row ->> 'date' and j.id <> v_id
             and j.deleted_at is null and j.purged_at is null) then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                    'merged', false, 'message', 'date already has a journal entry');
        end if;
        if v_row ->> 'deleted_at' is not null then
          execute format('update public.%I as t set deleted_at = null where t.id = $1 and t.user_id = $2 returning to_jsonb(t)', p_table)
            into v_new using v_id, v_uid;
        end if;
      end if;
    end if;

    -- An edit dropped because the record is in the trash or gone: its content is not lost, it becomes a copy (only an
    -- insert or update, only copy_fields values that are valid and differ from the stored ones).
    if v_dropped is not null and v_kind in ('insert', 'update') then
      select coalesce(array_agg(f), '{}') into v_ck
        from public.sync_tables s, unnest(s.copy_fields) f where s.name = p_table and v_fields ? f;
      if cardinality(v_ck) > 0 and public.push_fields_problem(p_table, v_fields, v_ck) is null
         and exists (select 1 from unnest(v_ck) f where v_row -> f is distinct from v_fields -> f) then
        perform public.conflict_copy(v_uid, p_table, v_id,
          v_row || (select jsonb_object_agg(f, v_fields -> f) from unnest(v_ck) f), p_op ->> 'tz');
        v_copies := 1;
      end if;
    end if;

    v_new := coalesce(v_new, v_row);
    v_result := jsonb_build_object(
      'status', coalesce(v_dropped, 'applied'),
      'conflict', v_conflict,
      'rev', (v_new ->> 'rev')::bigint,
      'record', v_new,
      'message', null,
      'copies', v_copies,
      'merged', v_merged);

    insert into public.applied_ops (user_id, op_id, result) values (v_uid, v_op_id, v_result);
    return v_result;
  exception
    when check_violation or not_null_violation or unique_violation or invalid_text_representation
      or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range
      or string_data_right_truncation then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
                                'message', sqlerrm);
  end;
end
$$;

revoke execute on function push_change(text, jsonb) from public, anon, authenticated;
grant execute on function push_change(text, jsonb) to authenticated;

-- 5. purge_expired, as in 20261128000100_recurrence.sql, with one addition (design 4.5: a purged table takes its rows
-- with it): after the overrides, every record row that is not yet a tombstone and whose table (same user) is a tombstone
-- becomes one too, in the same run, as overrides follow their event. That covers rows of a table purged in this run
-- (trashed or not: a row trashed on its own keeps its deleted_at) and rows that arrived after their table was purged.
-- A row whose table never existed (or is live, or only trashed) is left alone. Everything else is unchanged.
create or replace function purge_expired() returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_table text;
  v_reset text;
begin
  if v_uid is null and coalesce(current_setting('role', true), '') in ('authenticated', 'anon') then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  for v_table in select s.name from public.sync_tables s order by s.name loop
    select coalesce(string_agg(format(', %I = default', a.attname), '' order by a.attnum), '')
      into v_reset
      from pg_catalog.pg_attribute a
     where a.attrelid = format('public.%I', v_table)::regclass
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and a.attname not in ('id', 'user_id', 'created_at', 'updated_at', 'rev', 'deleted_at', 'purged_at');

    execute format(
      'update public.%I as t set purged_at = now()%s '
      'where t.deleted_at < now() - interval ''30 days'' and t.purged_at is null and ($1 is null or t.user_id = $1)',
      v_table, v_reset)
      using v_uid;
  end loop;

  -- Children follow their parent: overrides of an event that is now a tombstone.
  select coalesce(string_agg(format(', %I = default', a.attname), '' order by a.attnum), '')
    into v_reset
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.event_overrides'::regclass
     and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     and a.attname not in ('id', 'user_id', 'created_at', 'updated_at', 'rev', 'deleted_at', 'purged_at');
  execute format(
    'update public.event_overrides as t set purged_at = now()%s '
    'where t.purged_at is null and ($1 is null or t.user_id = $1) '
    '  and exists (select 1 from public.events e '
    '               where e.id = t.event_id and e.user_id = t.user_id and e.purged_at is not null)',
    v_reset)
    using v_uid;

  -- And rows of a record table that is now a tombstone. table_id is text: the table's id is compared as text (both
  -- lowercase), so a tombstone row's table_id is never cast.
  select coalesce(string_agg(format(', %I = default', a.attname), '' order by a.attnum), '')
    into v_reset
    from pg_catalog.pg_attribute a
   where a.attrelid = 'public.record_rows'::regclass
     and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     and a.attname not in ('id', 'user_id', 'created_at', 'updated_at', 'rev', 'deleted_at', 'purged_at');
  execute format(
    'update public.record_rows as t set purged_at = now()%s '
    'where t.purged_at is null and ($1 is null or t.user_id = $1) '
    '  and exists (select 1 from public.record_tables p '
    '               where p.id::text = t.table_id and p.user_id = t.user_id and p.purged_at is not null)',
    v_reset)
    using v_uid;

  delete from public.applied_ops a
   where a.created_at < now() - interval '30 days' and (v_uid is null or a.user_id = v_uid);
end
$$;

revoke execute on function purge_expired() from public, anon, authenticated;
grant execute on function purge_expired() to authenticated;

-- 6. import_backup, as in 20261201000100_journal.sql, with these changes (design 9, plan decision 11), as for
-- event_overrides in 20261128000100_recurrence.sql:
--   * the fixed order of tables is events, event_overrides, record_tables, record_rows, then every other table by name;
--   * a record row's table_id must be the id of a record table of this user in the cloud (live, trashed or a tombstone;
--     the file's tables are already written by then) or of a table in the file. Otherwise it raises invalid_reference
--     and the whole import rolls back, nothing written;
--   * a row whose table (this user's) is a tombstone when the row is reached is skipped and counted as
--     skipped.purged_parent. With the restore option on, a table restored by this import is no longer a tombstone, so
--     its rows are added or restored as usual.
-- Everything else is unchanged.
create or replace function import_backup(p_payload jsonb, p_restore_purged boolean) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_restore  boolean := coalesce(p_restore_purged, false);
  v_tables   jsonb;
  v_table    text;
  v_rows     jsonb;
  v_rec      jsonb;
  v_id       uuid;
  v_owner    uuid;
  v_tomb     boolean;
  v_event_id uuid;
  v_table_id text;
  v_parent   boolean;
  v_ins_cols text[];
  v_upd_cols text[];
  v_done     int;
  v_added    int := 0;
  v_restored int := 0;
  v_exists   int := 0;
  v_purged   int := 0;
  v_orphaned int := 0;
  v_taken    int := 0;
  v_date_tk  int := 0;
  v_dates    text[] := '{}';
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'invalid_payload: the payload must be a JSON object' using errcode = '22023';
  end if;
  v_tables := coalesce(p_payload -> 'tables', '{}'::jsonb);
  if jsonb_typeof(v_tables) <> 'object' then
    raise exception 'invalid_payload: tables must be an object' using errcode = '22023';
  end if;

  -- Only for this transaction: the trigger keeps the updated_at each write brings.
  perform set_config('app.keep_updated_at', 'on', true);

  -- Parents before children: events, then event_overrides, then record_tables, then record_rows, then the rest by name.
  for v_table in
    select s.name from public.sync_tables s
     order by case s.name when 'events' then 0 when 'event_overrides' then 1
                          when 'record_tables' then 2 when 'record_rows' then 3 else 4 end, s.name
  loop
    v_rows := v_tables -> v_table;
    continue when v_rows is null or jsonb_typeof(v_rows) = 'null';
    if jsonb_typeof(v_rows) <> 'array' then
      raise exception 'invalid_payload: tables.% must be an array', v_table using errcode = '22023';
    end if;

    -- Columns a file row may set: every column except the ones the server owns (read from the catalog, so a table
    -- added to sync_tables later is covered). A restore does not set created_at (the trigger would keep the old
    -- one anyway) or deleted_at (decided below).
    select coalesce(array_agg(a.attname::text order by a.attnum), '{}')
      into v_ins_cols
      from pg_catalog.pg_attribute a
     where a.attrelid = format('public.%I', v_table)::regclass
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and a.attname not in ('id', 'user_id', 'rev', 'purged_at');
    select coalesce(array_agg(x), '{}') into v_upd_cols
      from unnest(v_ins_cols) x where x not in ('created_at', 'deleted_at');

    for v_rec in select r from jsonb_array_elements(v_rows) r loop
      if jsonb_typeof(v_rec) <> 'object' or jsonb_typeof(v_rec -> 'id') is distinct from 'string' then
        raise exception 'invalid_payload: every row of tables.% must be an object with an id', v_table
          using errcode = '22023';
      end if;
      v_id := (v_rec ->> 'id')::uuid;
      -- Server-managed keys are never read from the file, whatever they hold (F7).
      v_rec := v_rec - 'user_id' - 'rev' - 'purged_at';

      -- The parent of an override: it must be in the file or be this user's; is it a tombstone now?
      v_parent := false;
      if v_table = 'event_overrides' then
        if jsonb_typeof(v_rec -> 'event_id') is distinct from 'string' then
          raise exception 'invalid_reference: event_overrides % has no event_id', v_id using errcode = '23503';
        end if;
        v_event_id := (v_rec ->> 'event_id')::uuid;
        select e.purged_at is not null into v_parent
          from public.events e where e.id = v_event_id and e.user_id = v_uid;
        if not found then
          v_parent := false;
          if not exists (
            select 1 from jsonb_array_elements(
                            case when jsonb_typeof(v_tables -> 'events') = 'array' then v_tables -> 'events' else '[]'::jsonb end) f
             where jsonb_typeof(f) = 'object' and f ->> 'id' is not null and (f ->> 'id')::uuid = v_event_id) then
            raise exception 'invalid_reference: event_overrides % has event_id %, which is neither in the file nor an existing event',
              v_id, v_event_id using errcode = '23503';
          end if;
        end if;
      end if;

      -- The table of a record row: it must be in the file or be this user's (plan decision 11: the client checks only
      -- the form of table_id); is it a tombstone now? The file's tables were written already (they come first), so
      -- the file is looked at only for one that is someone else's id.
      if v_table = 'record_rows' then
        if jsonb_typeof(v_rec -> 'table_id') is distinct from 'string' then
          raise exception 'invalid_reference: record_rows % has no table_id', v_id using errcode = '23503';
        end if;
        v_table_id := v_rec ->> 'table_id';
        select p.purged_at is not null into v_parent
          from public.record_tables p where p.id::text = v_table_id and p.user_id = v_uid;
        if not found then
          v_parent := false;
          if not exists (
            select 1 from jsonb_array_elements(
                            case when jsonb_typeof(v_tables -> 'record_tables') = 'array' then v_tables -> 'record_tables' else '[]'::jsonb end) f
             where jsonb_typeof(f) = 'object' and f ->> 'id' = v_table_id) then
            raise exception 'invalid_reference: record_rows % has table_id %, which is neither in the file nor an existing record table',
              v_id, v_table_id using errcode = '23503';
          end if;
        end if;
      end if;

      -- A journal row that would be live takes the day lock push_change's insert and restore take (same key), before
      -- the check below and before any row lock, so the order stays day lock, then row: an insert or restore of that
      -- day in another transaction waits for this import, or this import waits for it, and the check sees the result.
      if v_table = 'journal' and (v_rec ->> 'deleted_at') is null and jsonb_typeof(v_rec -> 'date') = 'string' then
        perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':journal:' || (v_rec ->> 'date'), 0));
      end if;

      v_owner := null;
      execute format('select t.user_id, t.purged_at is not null from public.%I t where t.id = $1', v_table)
        into v_owner, v_tomb using v_id;

      if v_owner is not null and (v_owner <> v_uid or not v_tomb) then
        v_exists := v_exists + 1;
      elsif v_parent then
        -- Children follow their parent: an override of a purged event, or a row of a purged record table, is not
        -- brought back.
        v_orphaned := v_orphaned + 1;
      elsif v_table = 'event_overrides' and (v_owner is null or v_restore)
        and (v_rec ->> 'deleted_at') is null
        and exists (
          select 1 from public.event_overrides o
           where o.user_id = v_uid and o.event_id = (v_rec ->> 'event_id')::uuid
             and o.occurrence_date = v_rec ->> 'occurrence_date'
             and o.id <> v_id and o.deleted_at is null and o.purged_at is null) then
        -- It would be live next to another live override of the same occurrence (a unique index forbids that):
        -- the cloud's is newer, so this one is left out instead of rolling the whole import back.
        v_taken := v_taken + 1;
      elsif v_table = 'journal' and (v_owner is null or v_restore)
        and (v_rec ->> 'deleted_at') is null
        and exists (
          select 1 from public.journal j
           where j.user_id = v_uid and j.date = v_rec ->> 'date'
             and j.id <> v_id and j.deleted_at is null and j.purged_at is null) then
        -- The day already has another live entry (the cloud's, or one added earlier from this file): left out instead
        -- of hitting the unique index, and the day is listed so the user can copy the text over by hand.
        v_date_tk := v_date_tk + 1;
        v_dates := v_dates || (v_rec ->> 'date');
      elsif v_owner is null then
        -- Only the columns the file has are inserted, so the others take their DEFAULT.
        execute format(
          'insert into public.%1$I as t (id, user_id%2$s) '
          'select $1, $2%3$s from jsonb_populate_record(null::public.%1$I, $3) r',
          v_table,
          coalesce((select string_agg(format(', %I', x), '') from unnest(v_ins_cols) x where v_rec ? x), ''),
          coalesce((select string_agg(format(', r.%I', x), '') from unnest(v_ins_cols) x where v_rec ? x), ''))
          using v_id, v_uid, v_rec;
        v_added := v_added + 1;
      elsif not v_restore then
        v_purged := v_purged + 1;
      else
        -- Every content column is written: from the file, or its DEFAULT when the file lacks it.
        execute format(
          'update public.%1$I as t set %2$spurged_at = null, '
          'deleted_at = case when $3 ->> ''deleted_at'' is null then null else now() end '
          'from jsonb_populate_record(null::public.%1$I, $3) r '
          'where t.id = $1 and t.user_id = $2 and t.purged_at is not null',
          v_table,
          coalesce((select string_agg(case when v_rec ? x then format('%1$I = r.%1$I, ', x)
                                           else format('%I = default, ', x) end, '')
                      from unnest(v_upd_cols) x), ''))
          using v_id, v_uid, v_rec;
        get diagnostics v_done = row_count;
        if v_done <> 1 then
          -- Changed by someone else since it was read: no longer a tombstone of this user.
          v_exists := v_exists + 1;
        else
          v_restored := v_restored + 1;
        end if;
      end if;
    end loop;
  end loop;

  -- The setting is for this function's writes only, not for the rest of the caller's transaction (F7).
  perform set_config('app.keep_updated_at', '', true);

  return jsonb_build_object(
    'added', v_added,
    'restored', v_restored,
    'skipped', jsonb_strip_nulls(jsonb_build_object(
      'exists', nullif(v_exists, 0), 'purged', nullif(v_purged, 0), 'purged_parent', nullif(v_orphaned, 0),
      'occurrence_taken', nullif(v_taken, 0), 'date_taken', nullif(v_date_tk, 0))))
    -- taken_dates only when a day was taken: sorted, each date once.
    || case when cardinality(v_dates) > 0
         then jsonb_build_object('taken_dates', (select jsonb_agg(d order by d) from (select distinct unnest(v_dates) as d) s))
         else '{}'::jsonb end;
end
$$;

-- Supabase hands every new function to anon and authenticated (and Postgres to PUBLIC): take that away,
-- then give it to signed-in users only. Written again after the create or replace.
revoke execute on function import_backup(jsonb, boolean) from public, anon, authenticated;
grant execute on function import_backup(jsonb, boolean) to authenticated;
