begin;
alter table public.frontend_events add column if not exists details jsonb not null default '{}'::jsonb;
create or replace function public.report_frontend_event_v2(
  p_action text, p_code text, p_exercise text, p_status integer, p_duration integer, p_details jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
declare accepted boolean; cleaned jsonb;
begin
  -- Only bounded structured diagnostics; no raw message, query, or credentials.
  if p_details is null or pg_catalog.jsonb_typeof(p_details) <> 'object'
    or pg_catalog.octet_length(p_details::text) > 2000 then
    raise exception 'Invalid diagnostics details';
  end if;
  cleaned := pg_catalog.jsonb_build_object(
    'page', case when p_details->>'page' in ('submit.html','answers.html','admin.html','exercise','other') then p_details->>'page' else '' end,
    'online', case when p_details->>'online' in ('true','false') then p_details->>'online' else '' end,
    'method', case when p_details->>'method' in ('GET','POST','PATCH','DELETE') then p_details->>'method' else '' end,
    'serverCode', case when p_details->>'serverCode' ~ '^[A-Z0-9_]{1,30}$' then p_details->>'serverCode' else '' end,
    'resource', case when p_details->>'resource' ~ '^/[A-Za-z0-9_./-]{1,200}$' or p_details->>'resource' in ('attachment','external-or-other') then p_details->>'resource' else '' end,
    'line', case when p_details->>'line' ~ '^[0-9]{1,7}$' then p_details->>'line' else '' end,
    'column', case when p_details->>'column' ~ '^[0-9]{1,7}$' then p_details->>'column' else '' end
  );
  accepted := public.report_frontend_event(p_action,p_code,p_exercise,p_status,p_duration);
  if accepted then
    -- The existing RPC's transaction lock is still held here.
    update public.frontend_events set details=cleaned
      where id=(select max(id) from public.frontend_events);
  end if;
  return accepted;
end;
$$;
revoke all on function public.report_frontend_event_v2(text,text,text,integer,integer,jsonb) from public;
grant execute on function public.report_frontend_event_v2(text,text,text,integer,integer,jsonb) to anon, authenticated;
commit;
