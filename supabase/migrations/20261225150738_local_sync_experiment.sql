create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create schema if not exists experiment;
revoke all on schema experiment from public, anon, authenticated;
grant usage on schema experiment to service_role;

create table experiment.settings (
  singleton boolean primary key default true check (singleton),
  search_criteria jsonb not null,
  sentinel_full_names jsonb not null,
  baseline_count integer not null check (baseline_count > 0),
  baseline_revision text not null,
  generated_sha256 text not null,
  merged_sha256 text not null,
  merged_mapping_matches boolean not null,
  merged_mapping_differences integer not null check (merged_mapping_differences >= 0),
  matched_overlays integer not null,
  excluded_repositories integer not null,
  imported_at timestamptz not null default now(),
  edge_armed boolean not null default false
);

create table experiment.catalog_last_good (
  repository_id text primary key,
  full_name text not null unique,
  record jsonb not null,
  source_run_id uuid,
  updated_at timestamptz not null default now()
);

create table experiment.curated_overlays (
  repository_id text primary key,
  full_name text not null,
  overlay jsonb not null
);

create table experiment.merged_catalog_baseline (
  repository_id text primary key,
  full_name text not null unique,
  record jsonb not null
);

create table experiment.sync_runs (
  run_id uuid primary key,
  mode text not null check (mode in ('edge', 'external')),
  comparison_id text not null,
  status text not null check (status in ('running', 'succeeded', 'failed')),
  phase text not null check (phase in ('search', 'hydrate', 'finalize', 'complete')),
  criteria jsonb not null,
  criterion_index integer not null default 0,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  lease_until timestamptz,
  attempts integer not null default 0,
  metrics jsonb not null default '{}'::jsonb,
  failure text
);

create unique index sync_runs_one_running_edge on experiment.sync_runs (mode)
  where mode = 'edge' and status = 'running';
create unique index sync_runs_one_running_external on experiment.sync_runs (mode)
  where mode = 'external' and status = 'running';

create table experiment.sync_search_results (
  run_id uuid not null references experiment.sync_runs(run_id) on delete cascade,
  full_name text not null,
  repository_id text not null,
  ordinal bigint not null,
  updated_at timestamptz,
  is_archived boolean not null default false,
  search_record jsonb not null,
  hydrated_at timestamptz,
  primary key (run_id, full_name)
);

create index sync_search_pending on experiment.sync_search_results (run_id, full_name)
  where hydrated_at is null;

create table experiment.sync_run_records (
  run_id uuid not null references experiment.sync_runs(run_id) on delete cascade,
  repository_id text not null,
  full_name text not null,
  record jsonb not null,
  primary key (run_id, repository_id),
  unique (run_id, full_name)
);

alter table experiment.settings enable row level security;
alter table experiment.catalog_last_good enable row level security;
alter table experiment.curated_overlays enable row level security;
alter table experiment.merged_catalog_baseline enable row level security;
alter table experiment.sync_runs enable row level security;
alter table experiment.sync_search_results enable row level security;
alter table experiment.sync_run_records enable row level security;

grant select, insert, update, delete on all tables in schema experiment to service_role;

create or replace function public.experiment_claim_work()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run experiment.sync_runs%rowtype;
  v_settings experiment.settings%rowtype;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('pposh-local-sync-edge')) then
    return null;
  end if;

  select * into v_run
  from experiment.sync_runs
  where mode = 'edge'
    and status = 'running'
    and (lease_until is null or lease_until < pg_catalog.now())
  order by started_at
  for update skip locked
  limit 1;

  if not found then
    select * into v_settings from experiment.settings where singleton = true;
    if not found or not v_settings.edge_armed then
      return null;
    end if;

    insert into experiment.sync_runs (
      run_id, mode, comparison_id, status, phase, criteria, metrics
    ) values (
      pg_catalog.gen_random_uuid(), 'edge', 'local-edge', 'running', 'search',
      v_settings.search_criteria, '{"searchRequests":0,"searchResultsBeforeDedupe":0,"detailRequests":0,"detailFailures":0,"missingRepoSkips":0,"saturatedSearches":[]}'::jsonb
    ) returning * into v_run;

    update experiment.settings set edge_armed = false where singleton = true;
  end if;

  update experiment.sync_runs
  set lease_until = pg_catalog.now() + interval '5 minutes',
      attempts = attempts + 1
  where run_id = v_run.run_id
  returning * into v_run;

  return pg_catalog.jsonb_build_object(
    'run_id', v_run.run_id,
    'phase', v_run.phase,
    'criterion_index', v_run.criterion_index,
    'criteria', v_run.criteria,
    'started_at', v_run.started_at,
    'attempts', v_run.attempts
  );
end;
$$;

create or replace function public.experiment_save_search_chunk(
  p_run_id uuid,
  p_criterion_index integer,
  p_results jsonb,
  p_saturated boolean
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run experiment.sync_runs%rowtype;
  v_count integer;
begin
  select * into v_run from experiment.sync_runs where run_id = p_run_id for update;
  if not found or v_run.mode <> 'edge' or v_run.status <> 'running'
     or v_run.phase <> 'search' or v_run.criterion_index <> p_criterion_index then
    raise exception 'Sync run is not ready for this search chunk';
  end if;

  insert into experiment.sync_search_results (
    run_id, full_name, repository_id, ordinal, updated_at, is_archived, search_record
  )
  select p_run_id,
         item.value ->> 'fullName',
         item.value ->> 'repositoryId',
         (p_criterion_index::bigint * 100000) + item.ordinality,
         nullif(item.value ->> 'updatedAt', '')::timestamptz,
         coalesce((item.value ->> 'isArchived')::boolean, false),
         item.value
  from pg_catalog.jsonb_array_elements(p_results) with ordinality as item(value, ordinality)
  where nullif(item.value ->> 'fullName', '') is not null
    and nullif(item.value ->> 'repositoryId', '') is not null
  on conflict (run_id, full_name) do nothing;

  get diagnostics v_count = row_count;
  update experiment.sync_runs
  set criterion_index = criterion_index + 1,
      phase = case when criterion_index + 1 >= pg_catalog.jsonb_array_length(criteria) then 'hydrate' else 'search' end,
      lease_until = null,
      metrics = metrics || pg_catalog.jsonb_build_object(
        'searchRequests', coalesce((metrics ->> 'searchRequests')::integer, 0) + 1,
        'searchResultsBeforeDedupe', coalesce((metrics ->> 'searchResultsBeforeDedupe')::integer, 0) + pg_catalog.jsonb_array_length(p_results),
        'deduplicatedRepositories', coalesce((metrics ->> 'deduplicatedRepositories')::integer, 0) + v_count,
        'saturatedSearches', case when p_saturated
          then coalesce(metrics -> 'saturatedSearches', '[]'::jsonb) || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('criterionIndex', p_criterion_index, 'returnedCount', pg_catalog.jsonb_array_length(p_results))
          )
          else coalesce(metrics -> 'saturatedSearches', '[]'::jsonb) end
      )
  where run_id = p_run_id;
end;
$$;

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
    and (
      candidate.is_archived
      or candidate.updated_at is null
    );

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

create or replace function public.experiment_save_hydration_batch(
  p_run_id uuid,
  p_processed_full_names text[],
  p_records jsonb,
  p_request_count integer,
  p_detail_failures integer,
  p_missing_repo_skips integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into experiment.sync_run_records (run_id, repository_id, full_name, record)
  select p_run_id, item.value ->> 'repositoryId', item.value ->> 'fullName', item.value
  from pg_catalog.jsonb_array_elements(p_records) as item(value)
  where item.value ? 'repositoryId' and item.value ? 'fullName'
  on conflict (run_id, repository_id) do update set
    full_name = excluded.full_name, record = excluded.record;
  update experiment.sync_search_results
  set hydrated_at = pg_catalog.now()
  where run_id = p_run_id and full_name = any(p_processed_full_names);

  update experiment.sync_runs
  set lease_until = null,
      metrics = metrics || pg_catalog.jsonb_build_object(
        'detailRequests', coalesce((metrics ->> 'detailRequests')::integer, 0) + p_request_count,
        'detailFailures', coalesce((metrics ->> 'detailFailures')::integer, 0) + p_detail_failures,
        'missingRepoSkips', coalesce((metrics ->> 'missingRepoSkips')::integer, 0) + p_missing_repo_skips,
        'generatedRecords', (select count(*) from experiment.sync_run_records where run_id = p_run_id)
      )
  where run_id = p_run_id and mode = 'edge' and status = 'running' and phase = 'hydrate';
  if not found then
    raise exception 'Sync run is not ready for hydration';
  end if;
end;
$$;

create or replace function public.experiment_mark_ready(p_run_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update experiment.sync_runs
  set phase = 'finalize', lease_until = null
  where run_id = p_run_id and status = 'running' and phase = 'hydrate'
    and not exists (
      select 1 from experiment.sync_search_results
      where run_id = p_run_id and hydrated_at is null
    );
  if not found then
    raise exception 'Sync run still has hydration work';
  end if;
end;
$$;

create or replace function public.experiment_fail_run(p_run_id uuid, p_message text)
returns void
language sql
security invoker
set search_path = ''
as $$
  update experiment.sync_runs
  set status = 'failed', phase = 'complete', completed_at = pg_catalog.now(),
      lease_until = null, failure = left(p_message, 2000)
  where run_id = p_run_id and status = 'running';
$$;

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

  if v_count = 0 then
    v_failure := 'Candidate is empty';
  elsif not v_settings.merged_mapping_matches then
    v_failure := 'Imported merged catalog does not match the current pipeline merge output';
  elsif v_delta > 0.15 then
    v_failure := pg_catalog.format('Candidate count delta %.4f exceeds 0.15', v_delta);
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

create or replace function public.experiment_compare_runs(p_reference uuid, p_candidate uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  with reference_records as (
    select full_name,
      pg_catalog.jsonb_set(
        record - array[
          '_generatedAt', '_workflowRunId', 'forkCount', 'hasGoodFirstIssues',
          'hasHelpWantedIssues', 'latestRelease', 'openIssuesCount',
          'openedGoodFirstIssues', 'openedHelpWantedIssues',
          'openedToContributionsIssues', 'popularityScore', 'stargazerCount', 'updatedAt'
        ],
        '{watchers,totalCount}', 'null'::jsonb, false
      ) as stable_record
    from experiment.sync_run_records where run_id = p_reference
  ),
  candidate_records as (
    select full_name,
      pg_catalog.jsonb_set(
        record - array[
          '_generatedAt', '_workflowRunId', 'forkCount', 'hasGoodFirstIssues',
          'hasHelpWantedIssues', 'latestRelease', 'openIssuesCount',
          'openedGoodFirstIssues', 'openedHelpWantedIssues',
          'openedToContributionsIssues', 'popularityScore', 'stargazerCount', 'updatedAt'
        ],
        '{watchers,totalCount}', 'null'::jsonb, false
      ) as stable_record
    from experiment.sync_run_records where run_id = p_candidate
  ),
  missing as (
    select full_name from reference_records
    except
    select full_name from candidate_records
  ),
  extra as (
    select full_name from candidate_records
    except
    select full_name from reference_records
  ),
  changed as (
    select reference_records.full_name
    from reference_records join candidate_records using (full_name)
    where reference_records.stable_record is distinct from candidate_records.stable_record
  )
  select pg_catalog.jsonb_build_object(
    'referenceCount', (select count(*) from reference_records),
    'candidateCount', (select count(*) from candidate_records),
    'missing', coalesce((select pg_catalog.jsonb_agg(full_name order by full_name) from missing), '[]'::jsonb),
    'extra', coalesce((select pg_catalog.jsonb_agg(full_name order by full_name) from extra), '[]'::jsonb),
    'stableDifferences', coalesce((select pg_catalog.jsonb_agg(full_name order by full_name) from changed), '[]'::jsonb)
  );
$$;

create or replace function public.experiment_schedule_local_edge()
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job where jobname = 'pposh-local-edge-sync';
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  return cron.schedule(
    'pposh-local-edge-sync',
    '7 seconds',
    $job$select net.http_post(
      url := 'http://supabase_kong_pposh-local-sync-experiment:8000/functions/v1/local-sync',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := '{}'::jsonb
    );$job$
  );
end;
$$;

create or replace function public.experiment_unschedule_local_edge()
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job where jobname = 'pposh-local-edge-sync';
  if v_job_id is null then
    return false;
  end if;
  return cron.unschedule(v_job_id);
end;
$$;

create or replace function public.experiment_arm_local_edge()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update experiment.settings set edge_armed = true where singleton = true;
  if not found then
    raise exception 'Import the baseline catalog before arming the Edge run';
  end if;
end;
$$;

revoke all on function public.experiment_claim_work() from public, anon, authenticated;
revoke all on function public.experiment_save_search_chunk(uuid, integer, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.experiment_get_hydration_batch(uuid) from public, anon, authenticated;
revoke all on function public.experiment_save_hydration_batch(uuid, text[], jsonb, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.experiment_mark_ready(uuid) from public, anon, authenticated;
revoke all on function public.experiment_fail_run(uuid, text) from public, anon, authenticated;
revoke all on function public.experiment_finalize_run(uuid) from public, anon, authenticated;
revoke all on function public.experiment_compare_runs(uuid, uuid) from public, anon, authenticated;
grant execute on function public.experiment_claim_work() to service_role;
grant execute on function public.experiment_save_search_chunk(uuid, integer, jsonb, boolean) to service_role;
grant execute on function public.experiment_get_hydration_batch(uuid) to service_role;
grant execute on function public.experiment_save_hydration_batch(uuid, text[], jsonb, integer, integer, integer) to service_role;
grant execute on function public.experiment_mark_ready(uuid) to service_role;
grant execute on function public.experiment_fail_run(uuid, text) to service_role;
grant execute on function public.experiment_finalize_run(uuid) to service_role;
grant execute on function public.experiment_compare_runs(uuid, uuid) to service_role;

revoke all on function public.experiment_schedule_local_edge() from public, anon, authenticated, service_role;
revoke all on function public.experiment_unschedule_local_edge() from public, anon, authenticated, service_role;
revoke all on function public.experiment_arm_local_edge() from public, anon, authenticated, service_role;