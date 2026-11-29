-- Stage 4: memos and notes. The notes table and its field rules, then (appended by later tasks of this stage) the
-- notes parts of push_change and import_backup.
--
-- Sections of this file:
--   1. helper functions for the CHECKs (checklist, labels, origin)
--   2. the notes table, its trigger, row-level security and privileges, and its sync_tables row
--   3. push_fields_problem with the notes JSON shapes
--   4. conflict_copy and push_change (conflict copies, spec 8.2)
--   5. import_backup (a taken occurrence is skipped, not a rollback)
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
               E' \t\n\f\r\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF') = '')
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

-- 4. conflict_copy: the copy of a note whose content was overwritten (or whose edit was dropped), spec 8.2.
-- p_old is the content to keep (a whole row as jsonb, or a row overlaid with the dropped edit); only kind, title, body
-- and checklist are read from it. The copy is a new-id plain insert (no push_change, so no conflict logic, no applied_ops
-- row): it is part of the caller's transaction, so a replayed op_id never makes a second one.
-- Title (plan decision 6): 冲突副本：{title}（YYYY-MM-DD HH:MM）. An empty title (blank after trimming) gives the first
-- line of the body, with the same rule as firstLine in src/notes/markdown.ts (strip leading Markdown markers, trim, cut
-- to 20 code points), then 无标题. The copy is always kind 'note' (even from a memo). The time is now() in p_tz, the pusher's zone name (an unknown name, or null, means UTC). The copy has no
-- labels, no colour, is not pinned or archived; origin.overwritten_at is written in UTC with seconds and a zone, which
-- the client validators accept. Only push_change calls it (it runs as the owner), so nobody else may execute it.
create function conflict_copy(p_uid uuid, p_table text, p_id uuid, p_old jsonb, p_tz text) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The characters JavaScript's String.prototype.trim removes, as in todos_title_not_blank.
  v_ws     constant text := E' \t\n\f\r\u000B\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
  v_ws_re  constant text := '[ \t\n\f\r\u000B\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]';
  v_title  text := coalesce(p_old ->> 'title', '');
  v_body   text := coalesce(p_old ->> 'body', '');
  v_label  text;
  v_line   text;
  v_next   text;
  v_tz     text;
begin
  if p_table <> 'notes' then
    return;
  end if;
  -- The pusher's zone, only a name Postgres knows, else UTC (looked up here, so only when a copy is made).
  select n.name into v_tz from pg_catalog.pg_timezone_names n where n.name = p_tz limit 1;
  v_tz := coalesce(v_tz, 'UTC');

  if btrim(v_title, v_ws) <> '' then
    v_label := btrim(v_title, v_ws);
  else
    v_line := null;
    select btrim(l, v_ws) into v_line
      from regexp_split_to_table(v_body, E'\r?\n') with ordinality as s(l, n)
     where btrim(l, v_ws) <> ''
     order by n limit 1;
    v_label := '';
    if v_line is not null then
      loop
        v_next := regexp_replace(v_line, '^(?:#{1,6}|>|[-*+]|[0-9]+[.)]|\[[ xX]\])(?:' || v_ws_re || '+|$)', '');
        exit when v_next = v_line;
        v_line := v_next;
      end loop;
      v_label := left(btrim(v_line, v_ws), 20);
    end if;
    if v_label = '' then
      v_label := '无标题';
    end if;
  end if;

  insert into public.notes (id, user_id, kind, title, body, checklist, origin)
  values (
    gen_random_uuid(), p_uid,
    'note',
    '冲突副本：' || v_label || '（' || to_char(now() at time zone v_tz, 'YYYY-MM-DD HH24:MI') || '）',
    v_body,
    coalesce(p_old -> 'checklist', '[]'::jsonb),
    jsonb_build_object(
      'source_table', p_table,
      'source_id', p_id,
      'source_label', v_label,
      'overwritten_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
end
$$;
revoke execute on function conflict_copy(uuid, text, uuid, jsonb, text) from public, anon, authenticated;

-- push_change, as in 000600, with these additions (spec 8.2); everything else (result shape, idempotency, conflicts,
-- tombstones, the trash) is unchanged:
--   * a live record updated with a wrong base_rev, where a copy_fields column the op carries holds another value than
--     the one in the cloud, keeps all copy_fields of the old row as one copy (plan decision 7);
--   * an insert or update dropped as dropped_trashed or dropped_purged whose copy_fields values are valid and not all
--     equal to the stored ones is saved as a copy of the stored row with those values applied; an invalid one only drops;
--   * the op may carry tz (the pusher's time zone name; unknown or missing means UTC); the result has copies (0 or 1).
create or replace function push_change(p_table text, p_op jsonb) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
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
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not exists (select 1 from public.sync_tables where name = p_table) then
    raise exception 'unknown_table' using errcode = '42P01';
  end if;

  begin
    if jsonb_typeof(p_op) is distinct from 'object' then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                'message', 'operation must be a JSON object');
    end if;
    if (p_op ->> 'op_id') is null or (p_op ->> 'id') is null then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                'message', 'op_id and id are required');
    end if;
    v_op_id    := (p_op ->> 'op_id')::uuid;
    v_id       := (p_op ->> 'id')::uuid;
    v_kind     := p_op ->> 'kind';
    v_base_rev := (p_op ->> 'base_rev')::bigint;
    v_fields   := coalesce(p_op -> 'fields', '{}'::jsonb);

    if v_kind is null or v_kind not in ('insert', 'update', 'delete', 'restore') then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                'message', 'unknown kind');
    end if;
    if jsonb_typeof(v_fields) <> 'object' then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                'message', 'fields must be a JSON object');
    end if;

    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || v_op_id::text, 0));

    select a.result into v_result from public.applied_ops a where a.user_id = v_uid and a.op_id = v_op_id;
    if found then
      return v_result;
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

    if v_row is null then
      if v_kind <> 'insert' then
        return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                  'message', 'record not found');
      end if;
      v_problem := public.push_fields_problem(p_table, v_fields, v_ins_cols);
      if v_problem is not null then
        return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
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
        v_problem := public.push_fields_problem(p_table, v_fields, v_cols);
        if v_problem is not null then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                    'message', v_problem);
        end if;
        select coalesce(jsonb_object_agg(x, v_fields -> x), '{}') into v_fields from unnest(v_cols) x;
        v_conflict := v_kind = 'update' and v_base_rev is distinct from (v_row ->> 'rev')::bigint;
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
      'copies', v_copies);

    insert into public.applied_ops (user_id, op_id, result) values (v_uid, v_op_id, v_result);
    return v_result;
  exception
    when check_violation or not_null_violation or unique_violation or invalid_text_representation
      or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range
      or string_data_right_truncation then
      return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0,
                                'message', sqlerrm);
  end;
end
$$;

revoke execute on function push_change(text, jsonb) from public, anon, authenticated;
grant execute on function push_change(text, jsonb) to authenticated;

-- 5. import_backup, as in 000100_recurrence, with one change (plan decision 15): an event_overrides row that would be live
-- after the import (no deleted_at in the file), added or restored, is skipped and counted as skipped.occurrence_taken
-- when this user already has another live override (another id) of the same event and day, instead of hitting the unique
-- index and rolling back the whole import. A trashed override never collides. Everything else is unchanged.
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

  -- Parents before children: events, then event_overrides, then the rest by name.
  for v_table in
    select s.name from public.sync_tables s
     order by case s.name when 'events' then 0 when 'event_overrides' then 1 else 2 end, s.name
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

      v_owner := null;
      execute format('select t.user_id, t.purged_at is not null from public.%I t where t.id = $1', v_table)
        into v_owner, v_tomb using v_id;

      if v_owner is not null and (v_owner <> v_uid or not v_tomb) then
        v_exists := v_exists + 1;
      elsif v_parent then
        -- Children follow their parent: an override of a purged event is not brought back.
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
      'occurrence_taken', nullif(v_taken, 0))));
end
$$;

-- Supabase hands every new function to anon and authenticated (and Postgres to PUBLIC): take that away,
-- then give it to signed-in users only. Written again after the create or replace.
revoke execute on function import_backup(jsonb, boolean) from public, anon, authenticated;
grant execute on function import_backup(jsonb, boolean) to authenticated;
