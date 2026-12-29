-- One row per worker mode. "attempts" counts claimed work units for Edge runs,
-- so a normal Edge run has many attempts; it stays 0 for the external worker.
create view experiment.sync_health
with (security_invoker = true)
as
with runs as (
  select
    run_id, mode, status, started_at, completed_at, lease_until, attempts, failure,
    (metrics ->> 'generatedRecords')::integer as records,
    round(extract(epoch from completed_at - started_at))::integer as duration_seconds,
    row_number() over (partition by mode order by started_at desc, run_id) as recency,
    row_number() over (partition by mode, status order by started_at desc, run_id) as status_recency
  from experiment.sync_runs
)
select
  mode,
  count(*) as total_runs,
  count(*) filter (where status = 'succeeded') as succeeded_runs,
  count(*) filter (where status = 'failed') as failed_runs,
  count(*) filter (where status = 'failed' and started_at > now() - interval '7 days') as failed_runs_7d,
  (array_agg(failure order by recency) filter (where status = 'failed'))[1] as last_failure,
  max(completed_at) filter (where status = 'failed') as last_failure_at,
  count(*) filter (where status = 'running') as running_runs,
  count(*) filter (where status = 'running' and lease_until < now()) as expired_lease_runs,
  -- An Edge lease is released between work units, so also flag old running runs.
  count(*) filter (where status = 'running'
    and (lease_until < now() or (lease_until is null and started_at < now() - interval '30 minutes'))) as stuck_runs,
  (array_agg(run_id order by status_recency) filter (where status = 'succeeded'))[1] as last_success_run_id,
  max(completed_at) filter (where status = 'succeeded') as last_success_at,
  max(records) filter (where status = 'succeeded' and status_recency = 1) as last_success_records,
  max(records) filter (where status = 'succeeded' and status_recency = 1)
    - max(records) filter (where status = 'succeeded' and status_recency = 2) as success_record_delta,
  (array_agg(status order by recency))[1] as last_run_status,
  max(attempts) filter (where recency = 1) as last_run_attempts,
  max(duration_seconds) filter (where recency = 1) as last_run_duration_seconds,
  round(avg(duration_seconds) filter (where status = 'succeeded' and status_recency <= 10))::integer
    as avg_success_duration_seconds,
  coalesce(
    jsonb_agg(jsonb_build_object('completedAt', completed_at, 'records', records) order by started_at)
      filter (where status = 'succeeded' and status_recency <= 10),
    '[]'::jsonb
  ) as record_count_trend
from runs
group by mode;

revoke all on experiment.sync_health from public, anon, authenticated;
grant select on experiment.sync_health to service_role;
