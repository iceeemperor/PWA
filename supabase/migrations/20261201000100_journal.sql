-- Stage 5: the journal. The journal table and its field rules. (Later tasks of this stage append the journal parts of
-- push_change and import_backup.)
--
-- Sections of this file:
--   1. is_calendar_date, the helper of the date CHECK
--   2. the journal table, its trigger, row-level security and privileges, its indexes and its sync_tables row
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
