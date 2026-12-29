do $$
declare
  v_first uuid := '91000000-0000-4000-8000-000000000001';
  v_second uuid := '91000000-0000-4000-8000-000000000002';
  v_changed uuid := '91000000-0000-4000-8000-000000000003';
  v_empty uuid := '91000000-0000-4000-8000-000000000004';
  v_missing uuid := '91000000-0000-4000-8000-000000000005';
  v_count_delta uuid := '91000000-0000-4000-8000-000000000006';
  v_partial uuid := '91000000-0000-4000-8000-000000000007';
  v_paging uuid := '91000000-0000-4000-8000-000000000008';
  v_detail_failure uuid := '91000000-0000-4000-8000-000000000009';
  v_search_results jsonb;
  v_batch jsonb;
  v_result jsonb;
  v_report jsonb;
  v_id uuid;
begin
  begin
  delete from experiment.sync_runs;
  delete from experiment.catalog_last_good;
  delete from experiment.curated_overlays;
  update experiment.settings
  set search_criteria = '[]'::jsonb,
      sentinel_full_names = '["fixture/sentinel"]'::jsonb,
      baseline_count = 2,
      merged_mapping_matches = true,
      merged_mapping_differences = 0;

  insert into experiment.curated_overlays (repository_id, full_name, overlay)
  values ('curated-fixture', 'fixture/sentinel', '{"customDescription":"Keep curated text"}'::jsonb);

  for v_index in 1..2 loop
    insert into experiment.catalog_last_good (repository_id, full_name, record)
    values (
      'old-' || v_index,
      'previous/repository-' || v_index,
      jsonb_build_object('repositoryId', 'old-' || v_index, 'fullName', 'previous/repository-' || v_index)
    );
  end loop;

  insert into experiment.sync_runs (run_id, mode, comparison_id, status, phase, criteria)
  values
    (v_first, 'external', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_second, 'edge', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_changed, 'external', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_empty, 'edge', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_missing, 'external', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_count_delta, 'edge', 'acceptance', 'failed', 'finalize', '[]'::jsonb),
    (v_partial, 'external', 'acceptance', 'failed', 'hydrate', '[]'::jsonb),
    (v_detail_failure, 'edge', 'acceptance', 'failed', 'finalize', '[]'::jsonb);

  for v_id in select unnest(array[v_first, v_second, v_changed]) loop
    update experiment.sync_runs set status = 'running' where run_id = v_id;
    insert into experiment.sync_run_records (run_id, repository_id, full_name, record)
    select v_id, fixture.repository_id, fixture.full_name,
      jsonb_build_object(
        'repositoryId', fixture.repository_id,
        'fullName', fixture.full_name,
        'description', case when v_id = v_changed and fixture.full_name = 'fixture/other' then 'changed' else 'stable' end,
        'updatedAt', case when v_id = v_first then '2026-01-01' else '2026-12-01' end,
        '_generatedAt', v_id::text,
        '_workflowRunId', v_id::text,
        'forkCount', case when v_id = v_first then 1 else 99 end,
        'stargazerCount', case when v_id = v_first then 10 else 20 end,
        'watchers', jsonb_build_object('totalCount', case when v_id = v_first then 2 else 3 end),
        'latestRelease', case when v_id = v_first then 'null'::jsonb else '{"tagName":"v2"}'::jsonb end
      )
    from (values ('fixture/sentinel', 'fixture-sentinel'), ('fixture/other', 'fixture-other')) as fixture(full_name, repository_id);
    v_result := public.experiment_finalize_run(v_id);
    if v_result ->> 'status' <> 'succeeded' then
      raise exception 'Expected candidate promotion for %, got %', v_id, v_result;
    end if;
  end loop;

  insert into experiment.sync_run_records (run_id, repository_id, full_name, record)
  values
    (v_missing, 'fixture-other', 'fixture/other', '{"repositoryId":"fixture-other","fullName":"fixture/other"}'::jsonb),
    (v_missing, 'fixture-extra', 'fixture/extra', '{"repositoryId":"fixture-extra","fullName":"fixture/extra"}'::jsonb),
    (v_count_delta, 'fixture-sentinel', 'fixture/sentinel', '{"repositoryId":"fixture-sentinel","fullName":"fixture/sentinel"}'::jsonb);

  insert into experiment.sync_run_records (run_id, repository_id, full_name, record)
  values (
    v_partial, 'fixture-sentinel', 'fixture/sentinel',
    '{"repositoryId":"fixture-sentinel","fullName":"fixture/sentinel"}'::jsonb
  );

  if (select count(*) from experiment.catalog_last_good) <> 2
     or exists (select 1 from experiment.catalog_last_good where source_run_id <> v_changed) then
    raise exception 'Equivalent rerun did not retain the same two last-good records';
  end if;
  v_report := public.experiment_compare_runs(v_first, v_second);
  if v_report -> 'missing' <> '[]'::jsonb
     or v_report -> 'extra' <> '[]'::jsonb
     or v_report -> 'stableDifferences' <> '[]'::jsonb then
    raise exception 'Volatile-field-only changes were not ignored: %', v_report;
  end if;
  v_report := public.experiment_compare_runs(v_first, v_changed);
  if v_report -> 'stableDifferences' <> '["fixture/other"]'::jsonb then
    raise exception 'Stable-field differences were not detected: %', v_report;
  end if;

  foreach v_id in array array[v_empty, v_missing, v_count_delta] loop
    update experiment.sync_runs set status = 'running' where run_id = v_id;
    v_result := public.experiment_finalize_run(v_id);
    if v_result ->> 'status' <> 'failed' then
      raise exception 'Guard did not reject candidate %: %', v_id, v_result;
    end if;
    if (select count(*) from experiment.catalog_last_good) <> 2
       or exists (select 1 from experiment.catalog_last_good where source_run_id <> v_changed) then
      raise exception 'Rejected candidate % changed last-good data', v_id;
    end if;
  end loop;

  update experiment.sync_runs
  set status = 'running', metrics = '{"detailFailures":1}'::jsonb
  where run_id = v_detail_failure;
  insert into experiment.sync_run_records (run_id, repository_id, full_name, record)
  values
    (v_detail_failure, 'fixture-sentinel', 'fixture/sentinel', '{"repositoryId":"fixture-sentinel","fullName":"fixture/sentinel"}'::jsonb),
    (v_detail_failure, 'fixture-other', 'fixture/other', '{"repositoryId":"fixture-other","fullName":"fixture/other"}'::jsonb);
  v_result := public.experiment_finalize_run(v_detail_failure);
  if v_result ->> 'status' <> 'failed' or v_result ->> 'failure' not like '%detail hydration failure%' then
    raise exception 'Candidate with a detail hydration failure was not rejected: %', v_result;
  end if;
  if (select count(*) from experiment.catalog_last_good) <> 2
     or exists (select 1 from experiment.catalog_last_good where source_run_id <> v_changed) then
    raise exception 'Candidate with a detail hydration failure changed last-good data';
  end if;

  update experiment.sync_runs set status = 'running' where run_id = v_partial;
  perform public.experiment_fail_run(v_partial, 'fixture interrupted after one hydrated item');
  if (select status from experiment.sync_runs where run_id = v_partial) <> 'failed'
     or (select count(*) from experiment.catalog_last_good) <> 2 then
    raise exception 'Partial run was not failed without preserving prior last-good data';
  end if;

  insert into experiment.sync_runs (run_id, mode, comparison_id, status, phase, criteria)
  values (v_paging, 'edge', 'acceptance', 'failed', 'search', '[{"topic":"fixture","searchLimit":30}]'::jsonb);
  select jsonb_agg(
    jsonb_build_object(
      'fullName', 'fixture/repository-' || n,
      'repositoryId', 'fixture-' || n,
      'updatedAt', '2026-12-01T00:00:00Z',
      'isArchived', false
    ) order by n
  )
  into v_search_results
  from generate_series(1, 21) as g(n);
  v_search_results := v_search_results || jsonb_build_array(v_search_results -> 0);
  update experiment.sync_runs set status = 'running' where run_id = v_paging;
  perform public.experiment_save_search_chunk(v_paging, 0, v_search_results, false);
  if (select (metrics ->> 'searchResultsBeforeDedupe')::integer from experiment.sync_runs where run_id = v_paging) <> 22
     or (select (metrics ->> 'deduplicatedRepositories')::integer from experiment.sync_runs where run_id = v_paging) <> 21 then
    raise exception 'Duplicate search-result deduplication metrics are incorrect';
  end if;

  v_batch := public.experiment_get_hydration_batch(v_paging);
  if jsonb_array_length(v_batch) <> 20 then
    raise exception 'Expected a maximum hydration batch of 20, got %', jsonb_array_length(v_batch);
  end if;
  perform public.experiment_save_hydration_batch(
    v_paging,
    array(select item.value ->> 'fullName' from jsonb_array_elements(v_batch) as item(value)),
    '[]'::jsonb, 20, 0, 0
  );
  v_batch := public.experiment_get_hydration_batch(v_paging);
  if jsonb_array_length(v_batch) <> 1 then
    raise exception 'Expected one remaining hydration item, got %', jsonb_array_length(v_batch);
  end if;
  perform public.experiment_fail_run(v_paging, 'fixture stopped before finalization');
  if (select status from experiment.sync_runs where run_id = v_paging) <> 'failed' then
    raise exception 'Interrupted paged run was not marked failed';
  end if;

  if (select overlay ->> 'customDescription' from experiment.curated_overlays where repository_id = 'curated-fixture')
       <> 'Keep curated text' then
    raise exception 'Promotion mutated human-owned curated overlay data';
  end if;

  delete from experiment.sync_runs;
  insert into experiment.sync_runs
    (run_id, mode, comparison_id, status, phase, criteria, started_at, completed_at, lease_until, attempts, metrics, failure)
  values
    (v_first, 'edge', 'health', 'succeeded', 'complete', '[]', now() - interval '3 hours',
      now() - interval '3 hours' + interval '60 seconds', null, 30, '{"generatedRecords":240}', null),
    (v_second, 'edge', 'health', 'succeeded', 'complete', '[]', now() - interval '2 hours',
      now() - interval '2 hours' + interval '90 seconds', null, 31, '{"generatedRecords":244}', null),
    (v_changed, 'edge', 'health', 'failed', 'complete', '[]', now() - interval '1 hour',
      now() - interval '1 hour' + interval '5 seconds', null, 2, '{}', 'fixture failure'),
    (v_empty, 'edge', 'health', 'running', 'hydrate', '[]', now() - interval '10 minutes',
      null, now() - interval '1 minute', 4, '{}', null),
    (v_missing, 'external', 'health', 'running', 'search', '[]', now() - interval '1 hour',
      null, null, 0, '{}', null);
  select to_jsonb(health) into v_report from experiment.sync_health health where mode = 'edge';
  if (v_report ->> 'total_runs')::int <> 4
     or (v_report ->> 'failed_runs_7d')::int <> 1
     or v_report ->> 'last_failure' <> 'fixture failure'
     or (v_report ->> 'expired_lease_runs')::int <> 1
     or (v_report ->> 'stuck_runs')::int <> 1
     or (v_report ->> 'last_success_run_id')::uuid <> v_second
     or (v_report ->> 'last_success_records')::int <> 244
     or (v_report ->> 'success_record_delta')::int <> 4
     or v_report ->> 'last_run_status' <> 'running'
     or (v_report ->> 'last_run_attempts')::int <> 4
     or (v_report ->> 'avg_success_duration_seconds')::int <> 75
     or jsonb_array_length(v_report -> 'record_count_trend') <> 2 then
    raise exception 'Edge sync health is incorrect: %', v_report;
  end if;
  select to_jsonb(health) into v_report from experiment.sync_health health where mode = 'external';
  if (v_report ->> 'stuck_runs')::int <> 1 or (v_report ->> 'expired_lease_runs')::int <> 0
     or v_report ->> 'last_success_run_id' is not null then
    raise exception 'External sync health is incorrect: %', v_report;
  end if;

  if has_table_privilege('anon', 'experiment.sync_health', 'SELECT')
     or has_table_privilege('authenticated', 'experiment.sync_health', 'SELECT')
     or not has_table_privilege('service_role', 'experiment.sync_health', 'SELECT') then
    raise exception 'Sync health view privileges are incorrect';
  end if;
  if has_schema_privilege('anon', 'experiment', 'USAGE')
     or has_schema_privilege('authenticated', 'experiment', 'USAGE')
     or has_table_privilege('anon', 'experiment.catalog_last_good', 'SELECT')
     or has_table_privilege('authenticated', 'experiment.sync_runs', 'SELECT')
     or has_function_privilege('anon', 'public.experiment_finalize_run(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.experiment_get_candidate_records(uuid)', 'EXECUTE') then
    raise exception 'Experiment schema, tables, or privileged RPCs are accessible to public roles';
  end if;
  if not has_schema_privilege('service_role', 'experiment', 'USAGE')
     or not has_function_privilege('service_role', 'public.experiment_get_candidate_records(uuid)', 'EXECUTE') then
    raise exception 'Service role is missing required private-schema access';
  end if;
  if exists (
    select 1 from pg_catalog.pg_class relation
    join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'experiment' and relation.relkind = 'r' and not relation.relrowsecurity
  ) then
    raise exception 'An experiment table does not have row-level security enabled';
  end if;
  raise exception using errcode = 'Z0001', message = 'local acceptance rollback marker';
  exception
    when sqlstate 'Z0001' then
      if sqlerrm <> 'local acceptance rollback marker' then
        raise;
      end if;
  end;
end;
$$;
