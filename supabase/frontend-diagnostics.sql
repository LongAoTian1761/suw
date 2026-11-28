begin;
create table if not exists public.frontend_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  action text not null, code text not null, exercise text not null,
  status integer not null, duration integer not null
);
alter table public.frontend_events enable row level security;
revoke all on public.frontend_events from public, anon, authenticated;
grant select, delete on public.frontend_events to service_role;
create index if not exists frontend_events_created_idx on public.frontend_events(created_at);
create or replace function public.report_frontend_event(
  p_action text, p_code text, p_exercise text, p_status integer, p_duration integer
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_action is null or p_action not in ('answers','translations','my-submissions','upload','submit','edit','withdraw','delete','runtime','resource')
    or p_code is null or p_code not in ('http','network','timeout','exception','rejection','retry','exhausted','render')
    or p_exercise is null or p_exercise !~ '^([0-9]{1,2}\.[0-9]{1,2})?$'
    or p_status is null or p_status not between 0 and 599
    or p_duration is null or p_duration not between 0 and 120000 then
    raise exception 'Invalid diagnostics event';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(78261128);
  if (select count(*) from public.frontend_events where created_at > now() - interval '1 hour') >= 100
    or exists(select 1 from public.frontend_events where created_at > now() - interval '5 minutes'
      and action=p_action and code=p_code and exercise=p_exercise and status=p_status) then
    return false;
  end if;
  insert into public.frontend_events(action,code,exercise,status,duration)
    values(p_action,p_code,p_exercise,p_status,p_duration);
  return true;
end;
$$;
revoke all on function public.report_frontend_event(text,text,text,integer,integer) from public;
grant execute on function public.report_frontend_event(text,text,text,integer,integer) to anon, authenticated;
commit;
