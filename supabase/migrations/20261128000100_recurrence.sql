-- Stage 3: recurring events. The event_overrides table, the recurrence rule shape on events, overrides purged with
-- their event, and an import that writes events before their overrides.
--
-- event_overrides (spec 5.1.1) follows events exactly for the common columns, the trigger, row-level security and
-- privileges: signed-in users may only SELECT their rows; every write goes through the security definer functions
-- push_change and import_backup, which are table-generic and pick the table up from sync_tables. anon gets nothing.
--
-- Content columns. Every one has a DEFAULT and none is UNIQUE, because purge_expired resets them to their DEFAULT
-- (Task 3 adds the same values as TABLE_DEFAULTS.event_overrides in src/domain/tables.ts). Every content CHECK lets a
-- tombstone (purged_at set) pass. The rules for a live row:
--   event_id         the repeating event this override belongs to. No foreign key: a tombstone's event_id is reset to
--                    the zero uuid, and the parent link is kept by purge_expired and import_backup instead.
--   occurrence_date  the date the occurrence ORIGINALLY falls on, YYYY-MM-DD (in the event's tz)
--   done, cancelled  booleans
--   title            null, or a string that is not blank after trimming whitespace (as events_title_not_blank)
--   starts_at        null, or YYYY-MM-DD, or a local time YYYY-MM-DDTHH:MM (the forms of events.starts_at)
--   ends_at          the same as starts_at
--   note             null or a string
-- (event_id, occurrence_date) is unique among a user's live rows (not trashed, not purged). It is a partial unique
-- INDEX, not a UNIQUE column: tombstones all carry the default event_id and '' and are outside its WHERE clause.
-- Two devices that override the same occurrence offline use the same deterministic id, so the second insert reaches
-- push_change as an existing id and overwrites the fields; a different id for the same pair is a unique violation,
-- which push_change returns as `invalid`.

create table event_overrides (
  id              uuid primary key,
  user_id         uuid not null references auth.users (id) on delete cascade default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  rev             bigint not null default 0,
  deleted_at      timestamptz,
  purged_at       timestamptz,
  -- Content columns.
  event_id        uuid not null default '00000000-0000-0000-0000-000000000000',
  occurrence_date text not null default '',
  done            boolean not null default false,
  cancelled       boolean not null default false,
  title           text,
  starts_at       text,
  ends_at         text,
  note            text,

  constraint event_overrides_created_at_range
    check (created_at >= '2000-01-01 00:00:00+00' and created_at < '10000-01-01 00:00:00+00'),
  -- coalesce(..., false) everywhere a NULL could appear: a CHECK that evaluates to NULL passes, so a NULL must fail here.
  constraint event_overrides_occurrence_date_form check (purged_at is not null or coalesce(
    occurrence_date ~ '^\d{4}-\d{2}-\d{2}$', false)),
  -- Trims the characters JavaScript's String.prototype.trim removes, so "blank" means the same on both sides.
  constraint event_overrides_title_not_blank check (purged_at is not null or title is null or coalesce(btrim(title,
    E' \t\n\f\r\u000B                 　﻿') <> '', false)),
  constraint event_overrides_starts_at_form check (purged_at is not null or starts_at is null or coalesce(
    starts_at ~ '^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$', false)),
  constraint event_overrides_ends_at_form check (purged_at is not null or ends_at is null or coalesce(
    ends_at ~ '^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$', false))
);

create index event_overrides_user_id_rev_idx on event_overrides (user_id, rev);
create unique index event_overrides_live_occurrence_idx on event_overrides (user_id, event_id, occurrence_date)
  where deleted_at is null and purged_at is null;

-- rev, updated_at and created_at are kept by the same trigger function as todos and events.
create trigger event_overrides_set_rev_and_updated_at
  before insert or update on event_overrides
  for each row execute function set_rev_and_updated_at();

-- Row-level security: one policy per command, each user sees only their own rows. The delete policy matches nothing:
-- tombstones stay forever. The insert and update policies back up the missing grants.
alter table event_overrides enable row level security;

create policy event_overrides_select on event_overrides for select to authenticated
  using (user_id = auth.uid());
create policy event_overrides_insert on event_overrides for insert to authenticated
  with check (user_id = auth.uid());
create policy event_overrides_update on event_overrides for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy event_overrides_delete on event_overrides for delete to authenticated
  using (false);

-- SELECT only, for pull_changes (security invoker). Whatever a project hands out by default is revoked first.
revoke all on event_overrides from anon, authenticated;
grant select on event_overrides to authenticated;

insert into sync_tables (name, copy_fields) values ('event_overrides', '{}');

-- events: repeating rules are allowed now. The regex is RRULE_SHAPE in src/calendar/rrule-subset.ts, copied verbatim
-- (tests/db/event-overrides.test.ts compares the two): the canonical FREQ;INTERVAL;BYDAY;BYMONTHDAY;UNTIL|COUNT form.
-- Every live row has rrule null (events_no_rrule_yet held until now), so adding the constraint needs no cleanup.
alter table events drop constraint events_no_rrule_yet;
alter table events add constraint events_rrule_shape check (purged_at is not null or rrule is null or rrule ~ '^FREQ=(DAILY;INTERVAL=[1-9][0-9]?|WEEKLY;INTERVAL=[1-9][0-9]?(;BYDAY=(MO(,TU)?(,WE)?(,TH)?(,FR)?(,SA)?(,SU)?|TU(,WE)?(,TH)?(,FR)?(,SA)?(,SU)?|WE(,TH)?(,FR)?(,SA)?(,SU)?|TH(,FR)?(,SA)?(,SU)?|FR(,SA)?(,SU)?|SA(,SU)?|SU))?|MONTHLY;INTERVAL=[1-9][0-9]?(;BYMONTHDAY=([1-9]|[12][0-9]|3[01]))?|YEARLY;INTERVAL=[1-9][0-9]?)(;UNTIL=[0-9]{8}|;COUNT=[1-9][0-9]{0,2})?$');

-- purge_expired, as in 000300, with one addition (spec 4 and 8.5: children are purged with their parent): after every
-- table is purged, every override that is not yet a tombstone and whose event (same user) is a tombstone becomes one
-- too, in the same run. That covers overrides of an event purged in this run and overrides that arrived after their
-- event was already purged. An override whose event never existed (or is live, or only trashed) is left alone. The
-- cascaded tombstone is reset like any other (content to its DEFAULT, purged_at now, a new rev from the trigger);
-- deleted_at is kept as it was. Everything else is unchanged.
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

  delete from public.applied_ops a
   where a.created_at < now() - interval '30 days' and (v_uid is null or a.user_id = v_uid);
end
$$;

revoke execute on function purge_expired() from public, anon, authenticated;
grant execute on function purge_expired() to authenticated;

-- import_backup, as in 000600, with three changes (spec 7.2):
--   * tables are processed in a fixed order, parents before children: events, then event_overrides, then every other
--     table of sync_tables by name (as before);
--   * references: an override's event_id must be the id of an event in the file or of an existing event of this user
--     (live, trashed or a tombstone). Otherwise it raises, and the whole import rolls back;
--   * an override whose event (this user's) is a tombstone when the override is reached is skipped and counted as
--     skipped.purged_parent. With the restore option off that is every override of a purged event; with it on, an
--     event restored by this import is no longer a tombstone, so its overrides are added or restored as usual, and
--     only overrides of an event that stays a tombstone (it is not in the file) are skipped. An override owned by
--     someone else, or live, is still `exists`.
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
      'exists', nullif(v_exists, 0), 'purged', nullif(v_purged, 0), 'purged_parent', nullif(v_orphaned, 0))));
end
$$;

-- Supabase hands every new function to anon and authenticated (and Postgres to PUBLIC): take that away,
-- then give it to signed-in users only. Written again after the create or replace.
revoke execute on function import_backup(jsonb, boolean) from public, anon, authenticated;
grant execute on function import_backup(jsonb, boolean) to authenticated;
