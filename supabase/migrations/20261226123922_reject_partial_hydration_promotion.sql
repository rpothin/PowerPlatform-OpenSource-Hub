create or replace function public.experiment_finalize_run(p_run_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run experiment.sync_runs%rowtype;
  v_settings experiment.settings%rowtype;
  v_count integer;
  v_missing text[];
  v_delta numeric;
  v_detail_failures integer;
  v_failure text;
begin
  select * into v_run from experiment.sync_runs where run_id = p_run_id for update;
  if not found or v_run.status <> 'running' or v_run.phase <> 'finalize' then
    raise exception 'Sync run is not ready to finalize';
  end if;
  select * into v_settings from experiment.settings where singleton = true;
  if not found then
    raise exception 'Baseline catalog has not been imported';
  end if;

  select count(*) into v_count from experiment.sync_run_records where run_id = p_run_id;
  select coalesce(array_agg(required.full_name), '{}'::text[]) into v_missing
  from pg_catalog.jsonb_array_elements_text(v_settings.sentinel_full_names) required(full_name)
  where not exists (
    select 1 from experiment.sync_run_records candidate
    where candidate.run_id = p_run_id and candidate.full_name = required.full_name
  );
  v_delta := abs(v_count - v_settings.baseline_count)::numeric / v_settings.baseline_count;
  v_detail_failures := coalesce((v_run.metrics ->> 'detailFailures')::integer, 0);

  if v_count = 0 then
    v_failure := 'Candidate is empty';
  elsif v_detail_failures > 0 then
    v_failure := pg_catalog.format('Candidate has %s detail hydration failure(s)', v_detail_failures);
  elsif not v_settings.merged_mapping_matches then
    v_failure := 'Imported merged catalog does not match the current pipeline merge output';
  elsif v_delta > 0.15 then
    v_failure := pg_catalog.format('Candidate count delta %s exceeds 0.15', pg_catalog.round(v_delta, 4)::text);
  elsif pg_catalog.cardinality(v_missing) > 0 then
    v_failure := 'Candidate is missing required sentinel repositories';
  end if;

  if v_failure is not null then
    update experiment.sync_runs
    set status = 'failed', phase = 'complete', completed_at = pg_catalog.now(), lease_until = null,
        failure = v_failure,
        metrics = metrics || pg_catalog.jsonb_build_object(
          'generatedRecords', v_count, 'missingSentinels', to_jsonb(v_missing), 'countDelta', v_delta
        )
    where run_id = p_run_id;
    return pg_catalog.jsonb_build_object('status', 'failed', 'failure', v_failure, 'count', v_count, 'missingSentinels', v_missing);
  end if;

  insert into experiment.catalog_last_good (repository_id, full_name, record, source_run_id)
  select repository_id, full_name, record, p_run_id
  from experiment.sync_run_records where run_id = p_run_id
  on conflict (repository_id) do update set
    full_name = excluded.full_name, record = excluded.record,
    source_run_id = excluded.source_run_id, updated_at = pg_catalog.now();

  delete from experiment.catalog_last_good where source_run_id is distinct from p_run_id;

  update experiment.sync_runs
  set status = 'succeeded', phase = 'complete', completed_at = pg_catalog.now(), lease_until = null,
      metrics = metrics || pg_catalog.jsonb_build_object(
        'generatedRecords', v_count, 'missingSentinels', '[]'::jsonb, 'countDelta', v_delta
      )
  where run_id = p_run_id;

  return pg_catalog.jsonb_build_object('status', 'succeeded', 'count', v_count, 'countDelta', v_delta, 'missingSentinels', '[]'::jsonb);
end;
$$;