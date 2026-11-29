-- Stage 4: memos and notes. The notes table and its field rules, then (appended by later tasks of this stage) the
-- notes parts of push_change and import_backup.
--
-- Sections of this file:
--   1. helper functions for the CHECKs (checklist, labels, origin)
--   2. the notes table, its trigger, row-level security and privileges, and its sync_tables row
--   3. push_fields_problem with the notes JSON shapes
--
-- notes follows events exactly for the common columns, the trigger, row-level security and privileges: signed-in users
-- may only SELECT their rows; every write goes through the security definer functions push_change and import_backup,
-- which are table-generic and pick notes up from sync_tables. anon gets nothing.
--
-- Content columns. Every one has a DEFAULT and none is UNIQUE, because purge_expired resets them to their DEFAULT,
-- and the defaults equal TABLE_DEFAULTS.notes in src/domain/tables.ts. Every content CHECK lets a tombstone
-- (purged_at set) pass. The rules for a live row (plan decisions 1-5):
--   kind       'memo' | 'note'
--   title      string (may be empty: an untitled memo is normal)    body  string (may be empty, a UI rule only)
--   checklist  JSON array of { id: non-empty string, text: string, done: boolean }, no other keys (as todos.steps).
--              The column exists, syncs, is backed up and goes into conflict copies; the stage 4 UI does not use it.
--   color      null (the default colour) or one of red, orange, yellow, green, blue, purple
--   pinned, archived  booleans
--   labels     JSON array of at most 20 strings; each not blank after trimming whitespace, at most 50 characters
--              (code points), no two equal
--   origin     null, or exactly { source_table, source_id, source_label, overwritten_at } (conflict copies):
--              source_table a non-empty string, source_id a UUID (lowercase), source_label a string,
--              overwritten_at an RFC 3339 timestamp with seconds and a zone
--   encrypted  false only            crypto  null only      (reserved for a later stage)
-- Strings cannot hold U+0000 or a lone surrogate: Postgres text and jsonb refuse them before any CHECK runs.

-- 1. Helpers. immutable, so a CHECK may call them. They return false (never null) for a value of the wrong shape.
-- The trimmed set is the one of todos_title_not_blank in 000600: the characters JavaScript's String.prototype.trim removes.

create function notes_checklist_ok(p jsonb) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_typeof(p) = 'array' and not exists (
    select 1 from jsonb_array_elements(p) e
     where case
             when jsonb_typeof(e) <> 'object' then true
             else (select count(*) from jsonb_object_keys(e)) <> 3
               or jsonb_typeof(e -> 'id') is distinct from 'string' or e ->> 'id' = ''
               or jsonb_typeof(e -> 'text') is distinct from 'string'
               or jsonb_typeof(e -> 'done') is distinct from 'boolean'
           end), false)
$$;

create function notes_labels_ok(p jsonb) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    jsonb_typeof(p) = 'array'
    and jsonb_array_length(p) <= 20
    and not exists (
      select 1 from jsonb_array_elements(p) e
       where jsonb_typeof(e) <> 'string'
          or char_length(e #>> '{}') > 50
          or btrim(e #>> '{}',
               E' \t\n\f\r\u000B                 　﻿') = '')
    and (select count(distinct e #>> '{}') = count(*) from jsonb_array_elements(p) e),
    false)
$$;

create function notes_origin_ok(p jsonb) returns boolean
language sql immutable
set search_path = public, pg_temp
as $$
  select coalesce(
    jsonb_typeof(p) = 'object'
    and (select count(*) from jsonb_object_keys(p)) = 4
    and jsonb_typeof(p -> 'source_table') = 'string' and p ->> 'source_table' <> ''
    and jsonb_typeof(p -> 'source_id') = 'string'
    and p ->> 'source_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and jsonb_typeof(p -> 'source_label') = 'string'
    and jsonb_typeof(p -> 'overwritten_at') = 'string'
    and p ->> 'overwritten_at' ~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$',
    false)
$$;

-- Used by CHECKs only; nobody calls them through the API.
revoke execute on function notes_checklist_ok(jsonb), notes_labels_ok(jsonb), notes_origin_ok(jsonb)
  from public, anon, authenticated;

-- 2. The table.

create table notes (
  id         uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rev        bigint not null default 0,
  deleted_at timestamptz,
  purged_at  timestamptz,
  -- Content columns.
  kind       text not null default 'note',
  title      text not null default '',
  body       text not null default '',
  checklist  jsonb not null default '[]',
  color      text,
  pinned     boolean not null default false,
  labels     jsonb not null default '[]',
  archived   boolean not null default false,
  origin     jsonb,
  encrypted  boolean not null default false,
  crypto     jsonb,

  constraint notes_created_at_range
    check (created_at >= '2000-01-01 00:00:00+00' and created_at < '10000-01-01 00:00:00+00'),
  constraint notes_kind_valid check (purged_at is not null or kind in ('memo', 'note')),
  constraint notes_checklist_shape check (purged_at is not null or notes_checklist_ok(checklist)),
  -- coalesce(..., false) wherever a NULL could appear: a CHECK that evaluates to NULL passes, so a NULL must fail here.
  constraint notes_color_valid check (purged_at is not null or color is null
    or coalesce(color in ('red', 'orange', 'yellow', 'green', 'blue', 'purple'), false)),
  constraint notes_labels_shape check (purged_at is not null or notes_labels_ok(labels)),
  constraint notes_origin_shape check (purged_at is not null or origin is null or notes_origin_ok(origin)),
  -- Reserved for a later stage: for now notes are never encrypted.
  constraint notes_not_encrypted check (purged_at is not null or (not encrypted and crypto is null))
);

create index notes_user_id_rev_idx on notes (user_id, rev);

-- rev, updated_at and created_at are kept by the same trigger function as todos and events.
create trigger notes_set_rev_and_updated_at
  before insert or update on notes
  for each row execute function set_rev_and_updated_at();

-- Row-level security: one policy per command, each user sees only their own rows. The delete policy matches nothing:
-- tombstones stay forever. The insert and update policies back up the missing grants.
alter table notes enable row level security;

create policy notes_select on notes for select to authenticated
  using (user_id = auth.uid());
create policy notes_insert on notes for insert to authenticated
  with check (user_id = auth.uid());
create policy notes_update on notes for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy notes_delete on notes for delete to authenticated
  using (false);

-- SELECT only, for pull_changes (security invoker). Whatever a project hands out by default is revoked first.
revoke all on notes from anon, authenticated;
grant select on notes to authenticated;

-- copy_fields: what a conflict copy of a note keeps (the other content is the winner's).
insert into sync_tables (name, copy_fields) values ('notes', '{title,body,checklist}');

-- 3. push_fields_problem, as in 000600 (the todos.steps check is unchanged), plus the JSON shapes of notes.
-- A JSON null for origin is fine (the generic loop lets it through and it becomes NULL); the others are checked here.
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
  return null;
end
$$;
revoke execute on function public.push_fields_problem(text, jsonb, text[]) from public, anon, authenticated;
