create or replace function public.experiment_get_hydration_batch(p_run_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_batch jsonb;
begin
  update experiment.sync_search_results candidate
  set hydrated_at = pg_catalog.now()
  where candidate.run_id = p_run_id
    and candidate.hydrated_at is null
    and (candidate.is_archived or candidate.updated_at is null);

  select coalesce(pg_catalog.jsonb_agg(search_record order by full_name), '[]'::jsonb)
  into v_batch
  from (
    select search_record, full_name
    from experiment.sync_search_results
    where run_id = p_run_id and hydrated_at is null
    order by full_name
    limit 20
  ) pending;

  return v_batch;
end;
$$;