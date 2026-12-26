create or replace function public.experiment_get_candidate_records(p_run_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run experiment.sync_runs%rowtype;
  v_records jsonb;
begin
  select * into v_run
  from experiment.sync_runs
  where run_id = p_run_id
  for update;

  if not found or v_run.mode <> 'edge' or v_run.status <> 'running' or v_run.phase <> 'finalize' then
    raise exception 'Sync run is not ready for candidate validation';
  end if;

  select coalesce(pg_catalog.jsonb_agg(record order by full_name), '[]'::jsonb)
  into v_records
  from experiment.sync_run_records
  where run_id = p_run_id;

  return v_records;
end;
$$;

revoke all on function public.experiment_get_candidate_records(uuid) from public, anon, authenticated;
grant execute on function public.experiment_get_candidate_records(uuid) to service_role;