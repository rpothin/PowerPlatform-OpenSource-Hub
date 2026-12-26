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
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );$job$
  );
end;
$$;