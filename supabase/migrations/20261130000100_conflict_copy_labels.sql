-- Stage 4 polish: a conflict copy keeps the labels of the note it was copied from (user request after the stage 4
-- device check: copies had no labels, so they fell out of the label filter of the note they belong to).
--
-- conflict_copy, as in 20261129000100_notes.sql, with one change: labels are copied from p_old (the overwritten row, or
-- the row overlaid with the dropped edit). They come from a stored row, so they already satisfy notes_labels_ok; a
-- tombstone's labels are the default '[]'. Colour, pinned and archived still start at their defaults.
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

  insert into public.notes (id, user_id, kind, title, body, checklist, labels, origin)
  values (
    gen_random_uuid(), p_uid,
    'note',
    '冲突副本：' || v_label || '（' || to_char(now() at time zone v_tz, 'YYYY-MM-DD HH24:MI') || '）',
    v_body,
    coalesce(p_old -> 'checklist', '[]'::jsonb),
    case when jsonb_typeof(p_old -> 'labels') = 'array' then p_old -> 'labels' else '[]'::jsonb end,
    jsonb_build_object(
      'source_table', p_table,
      'source_id', p_id,
      'source_label', v_label,
      'overwritten_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
end
$$;
-- Written again after the create or replace: only push_change (running as the owner) may call it.
revoke execute on function conflict_copy(uuid, text, uuid, jsonb, text) from public, anon, authenticated;
