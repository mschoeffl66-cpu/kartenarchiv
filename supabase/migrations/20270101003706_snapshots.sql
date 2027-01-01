-- Jeder Stand der Sammlung ist eine Zeile. Der höchste version-Wert je Konto ist der aktuelle Stand.
create table public.snapshots (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  version bigint not null check (version > 0),
  summary text not null default '' check (length(summary) <= 200),
  data text not null check (octet_length(data) <= 25000000),
  created_at timestamptz not null default now(),
  primary key (user_id, version)
);
alter table public.snapshots enable row level security;
revoke all on public.snapshots from anon, authenticated;
grant select, insert, delete on public.snapshots to authenticated;
create policy "eigene lesen" on public.snapshots for select to authenticated using (user_id = (select auth.uid()));
create policy "eigene anlegen" on public.snapshots for insert to authenticated with check (user_id = (select auth.uid()));
create policy "eigene aufraeumen" on public.snapshots for delete to authenticated using (user_id = (select auth.uid()));

-- Speichert nur, wenn das Gerät den aktuellen Stand kennt. Liefert die neue Version oder null bei Konflikt.
create function public.save_snapshot(expected bigint, summary text, data text) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare me uuid := (select auth.uid()); cur bigint;
begin
  if me is null then raise exception 'not signed in' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  select coalesce(max(s.version), 0) into cur from public.snapshots s where s.user_id = me;
  if cur <> expected then return null; end if;
  insert into public.snapshots (user_id, version, summary, data) values (me, cur + 1, save_snapshot.summary, save_snapshot.data);
  -- Behalten: die 10 neuesten Stände und je Tag den letzten der jüngsten 30 Tage mit Änderungen
  delete from public.snapshots s where s.user_id = me and s.version <= cur - 9 and s.version not in (
    select max(d.version) from public.snapshots d where d.user_id = me group by (d.created_at at time zone 'Europe/Vienna')::date order by 1 desc limit 30);
  return cur + 1;
end $$;
revoke all on function public.save_snapshot(bigint, text, text) from public, anon;
grant execute on function public.save_snapshot(bigint, text, text) to authenticated;
