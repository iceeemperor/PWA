-- Stage 5: the journal. The journal table and its field rules, then the journal parts of conflict_copy, push_change
-- and import_backup.
--
-- Sections of this file:
--   1. is_calendar_date, the helper of the date CHECK
--   2. the journal table, its trigger, row-level security and privileges, its indexes and its sync_tables row
--   3. conflict_copy and push_change: the same-day merge, copies of entries, the restore guard
--   4. import_backup: a taken day is skipped, not a rollback
--
-- journal follows notes exactly for the common columns, the trigger, row-level security and privileges: signed-in users
-- may only SELECT their rows; every write goes through the security definer functions push_change and import_backup,
-- which are table-generic and pick journal up from sync_tables. anon gets nothing.
--
-- Content columns. Every one has a DEFAULT and none is UNIQUE, because purge_expired resets them to their DEFAULT,
-- and the defaults equal TABLE_DEFAULTS.journal in src/domain/tables.ts. Every content CHECK lets a tombstone
-- (purged_at set) pass. The rules for a live row:
--   date       a real calendar day, YYYY-MM-DD, years 0001-9999 (the rule of isCalendarDate in
--              src/data/validate-fields.ts). Stored as text, not date: it names a day, not an instant, and is never
--              shifted by a time zone.
--   body       string (may be empty, a UI rule only)
--   encrypted  false only            crypto  null only      (reserved for a later stage)
-- Strings cannot hold U+0000 or a lone surrogate: Postgres text refuses them before any CHECK runs.
--
-- One live entry per user and date: a partial unique index over the rows that are neither trashed nor purged. The
-- index is not a content column, so purge_expired (which resets the content to the defaults and sets purged_at) is not
-- affected, and a trashed or purged entry frees its date.

-- 1. The helper. immutable, so a CHECK may call it. True for a real calendar day in the exact form YYYY-MM-DD, false
-- (never null, never an error) for anything else: the cast to date raises for 2026-02-30, so it runs inside a block
-- that catches the error. Used by CHECKs only; nobody calls it through the API.

create function is_calendar_date(p text) returns boolean
language plpgsql immutable
set search_path = public, pg_temp
as $$
begin
  if p is null or p !~ '^\d{4}-\d{2}-\d{2}$' then
    return false;
  end if;
  perform p::date;
  return true;
exception when others then
  return false;
end
$$;

revoke execute on function is_calendar_date(text) from public, anon, authenticated;

-- 2. The table.

create table journal (
  id         uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rev        bigint not null default 0,
  deleted_at timestamptz,
  purged_at  timestamptz,
  -- Content columns.
  date       text not null default '',
  body       text not null default '',
  encrypted  boolean not null default false,
  crypto     jsonb,

  constraint journal_created_at_range
    check (created_at >= '2000-01-01 00:00:00+00' and created_at < '10000-01-01 00:00:00+00'),
  -- coalesce(..., false) wherever a NULL could appear: a CHECK that evaluates to NULL passes, so a NULL must fail here.
  constraint journal_date_valid check (purged_at is not null or coalesce(is_calendar_date(date), false)),
  -- Reserved for a later stage: for now entries are never encrypted.
  constraint journal_not_encrypted check (purged_at is not null or (not encrypted and crypto is null))
);

create index journal_user_id_rev_idx on journal (user_id, rev);

-- At most one live entry per user and date.
create unique index journal_live_date_idx on journal (user_id, date) where deleted_at is null and purged_at is null;

-- rev, updated_at and created_at are kept by the same trigger function as the other tables.
create trigger journal_set_rev_and_updated_at
  before insert or update on journal
  for each row execute function set_rev_and_updated_at();

-- Row-level security: one policy per command, each user sees only their own rows. The delete policy matches nothing:
-- tombstones stay forever. The insert and update policies back up the missing grants.
alter table journal enable row level security;

create policy journal_select on journal for select to authenticated
  using (user_id = auth.uid());
create policy journal_insert on journal for insert to authenticated
  with check (user_id = auth.uid());
create policy journal_update on journal for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy journal_delete on journal for delete to authenticated
  using (false);

-- SELECT only, for pull_changes (security invoker). Whatever a project hands out by default is revoked first.
revoke all on journal from anon, authenticated;
grant select on journal to authenticated;

-- copy_fields: what a conflict copy of an entry keeps (the other content is the winner's).
insert into sync_tables (name, copy_fields) values ('journal', '{body}');

-- 3. conflict_copy, as in 20261130000100_conflict_copy_labels.sql, now also for journal entries (plan decision 3): the
-- copy is a note named by the entry's day, 冲突副本：{date}（YYYY-MM-DD HH:MM） with source_label {date} (无标题 if the
-- date is empty), whose body is the overwritten (or dropped) body, with an empty checklist and no labels. Notes are
-- unchanged.
create or replace function conflict_copy(p_uid uuid, p_table text, p_id uuid, p_old jsonb, p_tz text) returns void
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
  if p_table not in ('notes', 'journal') then
    return;
  end if;
  -- The pusher's zone, only a name Postgres knows, else UTC (looked up here, so only when a copy is made).
  select n.name into v_tz from pg_catalog.pg_timezone_names n where n.name = p_tz limit 1;
  v_tz := coalesce(v_tz, 'UTC');

  if p_table = 'journal' then
    -- An entry is named by its day.
    v_label := coalesce(nullif(p_old ->> 'date', ''), '无标题');
  elsif btrim(v_title, v_ws) <> '' then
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

  insert into public.notes (id, user_id, kind, title, body, checklist, labels, origin)
  values (
    gen_random_uuid(), p_uid,
    'note',
    '冲突副本：' || v_label || '（' || to_char(now() at time zone v_tz, 'YYYY-MM-DD HH24:MI') || '）',
    v_body,
    case when p_table = 'notes' then coalesce(p_old -> 'checklist', '[]'::jsonb) else '[]'::jsonb end,
    case when p_table = 'notes' and jsonb_typeof(p_old -> 'labels') = 'array' then p_old -> 'labels' else '[]'::jsonb end,
    jsonb_build_object(
      'source_table', p_table,
      'source_id', p_id,
      'source_label', v_label,
      'overwritten_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
end
$$;
-- Written again after the create or replace: only push_change (running as the owner) may call it.
revoke execute on function conflict_copy(uuid, text, uuid, jsonb, text) from public, anon, authenticated;

-- push_change, as in 20261129000100_notes.sql, with these additions for the journal; everything else is unchanged:
--   * an insert for a day that already has a live entry of this user (whatever its id, even when the pushed id is
--     trashed or purged) merges the pushed body into that entry by plan decision 1 (separator \n\n---\n\n; a blank
--     incoming body, or the same body, changes nothing; a stored body that is blank is replaced) and writes nothing
--     for the pushed id. The result is that entry (merged), with merged: true, conflict false and copies 0, and it is
--     what applied_ops keeps, so a replayed op_id returns it again and appends nothing. Inserts for one user and day
--     are serialized by an advisory lock, taken before the row lock, so two new ids for a free day never race into the
--     unique index and two inserts of one day never deadlock;
--   * restoring an entry whose day has another live entry is invalid, 'date already has a journal entry' (decision 8);
--     a restore takes the same day lock first, so it never races an insert of that day into the unique index;
--   * a merging insert that carries encrypted (not false) or crypto (not null) is invalid, as the CHECK makes a plain
--     insert;
--   * every result, the early invalid ones too, has merged (false unless an insert was merged).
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
        v_problem := public.push_fields_problem(p_table, v_fields, v_cols);
        if v_problem is not null then
          return jsonb_build_object('status', 'invalid', 'conflict', false, 'rev', null, 'record', null, 'copies', 0, 'merged', false,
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

-- 4. import_backup, as in 20261129000100_notes.sql, with one change (plan decision 12): a journal row that would be live
-- after the import (no deleted_at in the file), added or restored, is skipped and counted as skipped.date_taken when
-- this user already has another live entry (another id) on its date: the cloud's, or one this file added earlier, so
-- the second of two live rows for a day in one file is skipped too. Those dates are returned as taken_dates (sorted,
-- each once; the key is absent when no day was taken). A trashed row never collides. A row that would be live takes
-- push_change's day lock first, so an insert or restore of that day elsewhere cannot race it into the unique index.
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
