create extension if not exists supabase_vault with schema vault;

-- Local extension-owned ACLs are managed by supabase_admin, not the migration role.
-- Keep net and vault outside api.schemas; direct SQL remains a privileged operator boundary.

create or replace function public.experiment_schedule_local_edge()
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job_id bigint;
  v_secret text;
begin
  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'pposh_local_sync_scheduler';
  if not found or v_secret is null or length(v_secret) <> 64 then
    raise exception 'Create the pposh_local_sync_scheduler Vault secret before scheduling';
  end if;

  select jobid into v_job_id from cron.job where jobname = 'pposh-local-edge-sync';
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  return cron.schedule(
    'pposh-local-edge-sync',
    '7 seconds',
    $job$select net.http_post(
      url := 'http://kong:8000/functions/v1/local-sync',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-pposh-scheduler-secret',
          (select decrypted_secret from vault.decrypted_secrets where name = 'pposh_local_sync_scheduler')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    );$job$
  );
end;
$$;

revoke all on function public.experiment_schedule_local_edge() from public, anon, authenticated, service_role;