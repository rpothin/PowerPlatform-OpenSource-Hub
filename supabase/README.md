# Local synchronization experiment

This is a local-only Phase 1 experiment comparing the existing TypeScript/Octokit pipeline with a Supabase Edge Function worker. It is not a production replacement, a hosted Supabase deployment, or a change to the GitHub workflows, generated catalog, curated overlays, or website.

> [!WARNING]
> Keep `GITHUB_TOKEN` in the local process environment only. Never write it, a Supabase API key, or the service-role key into this repository or a pg_net request header; never print CLI environment output or send these values to a hosted project. The distinct, random scheduler secret in Vault and its custom queued header are an explicitly approved local-only design with the documented privileged-role exposure below. Stop the task-owned stack after the experiment.

## Status at a glance

| Area | Finding |
| --- | --- |
| Local bootstrap and database contract | A fresh isolated standard-CLI project applied all seven current migrations; catalog import and the updated rollback-only SQL acceptance fixture passed. The experimental `supabase stack` owner still times out in CLI 3.8.0, so validation used a temporary project/config with unique ports and a volume-label guard. |
| Direct Edge invocation | The local gateway has `verify_jwt = false` for `local-sync` only. The handler itself validates either a signed local Auth user JWT or the dedicated scheduler secret. Wrong/missing scheduler headers were rejected with HTTP 401 in a responsive runtime. |
| Edge and external failure fixtures | Invalid-schema and partial-GraphQL candidates failed through Edge with unchanged last-good; the external partial-GraphQL candidate also failed without promotion. The user-approved waiver covers exhaustive case-by-case parity, not the required scheduled-success check. |
| Checkpoint and interruption recovery | One search checkpoint was persisted, its lease was expired, and the next Edge request resumed that run at the next criterion with attempt count 2. |
| Retry and failure safety | Earlier bounded runs exercised Edge 502 retry and terminal 401 protection; the external fixture exercised a retryable rate-limit response. A terminal failure preserved last-good in the previously recorded paired-worker run. |
| Partial GraphQL safeguard | The finalizer rejects nonzero `detailFailures`; the SQL fixture and actual Edge/external failure fixtures exercised rejection and last-good preservation. |
| Cron → pg_net → Edge | A fresh isolated fixture run reached `succeeded` with 240 detail requests, zero detail failures and 240 generated records. The matching pg_net response returned HTTP 200 with the same run ID and `succeeded` result. An earlier apparent scheduled failure was an acceptance-harness run-selection error, explained below. |
| Hosted parity or production choice | Not evaluated. No hosted project was created or contacted, and no final architecture choice was made. |

The user approved a narrowly scoped local adaptation of Supabase's documented Cron pattern: store a dedicated random 32-byte scheduler secret in Vault (never the service-role/API key), send it in `x-pposh-scheduler-secret`, disable gateway `verify_jwt` only for this local `local-sync` function, and compare the secret in constant time inside the handler. Manual user requests still validate the signed JWT against local Auth. Wrong/missing scheduler secrets were rejected. The secret is necessarily present in the pg_net queued header until delivery; Supabase documents this queue exposure. In the verified local configuration, `net` and `vault` are not exposed through the Data API (requests returned HTTP 406), while direct SQL privilege checks showed application-role queue SELECT grants and a service-role Vault read grant. Supabase documents `anon` and `authenticated` as `NOLOGIN` roles, so these grants do not enable direct database connections; privileged database operators remain inside the trust boundary. This accepted local-only risk is not a hosted security assessment.

The managed experimental `supabase stack` command still returns `Stack owner failed to start: Operation timed out after '10s'` on CLI 3.8.0. A fresh standalone CLI project with a unique project ID and ports did start, apply all seven migrations, import the catalog, and pass the SQL acceptance fixture. The pre-existing stack and its volumes were preserved. An earlier cold-start probe returned HTTP 503; the later acceptance run waited for an authenticated idle response before checking authorization and successfully ran the scheduled fixture. The approved local Phase 1 acceptance criteria are met with the documented exhaustive-parity waiver and local scheduler-secret risk; this does not establish hosted readiness.

## Architecture and data flow

```mermaid
flowchart LR
  subgraph External["External TypeScript/Octokit worker"]
    E1["Node.js experiment script"] --> E2["Existing generator and GitHub provider"]
    E2 --> E3["Search REST + detail GraphQL"]
    E2 --> E4["Pipeline JSON Schema validation"]
    E4 --> E5["Stage candidate records"]
  end

  subgraph Native["Supabase Edge worker"]
    C1["Manual signed-JWT request"] --> C2["local-sync Edge Function"]
    C2 --> C3["Claim one leased work item"]
    C3 --> C4["Search criterion or hydrate batch"]
    C4 --> C5["Shared Octokit provider and normalization"]
    C5 --> C6["Checkpoint search/hydration result"]
    C6 --> C3
    C5 --> C7["Validate complete candidate with AJV"]
  end

  G["GitHub REST + GraphQL or local fixture"] --> E3
  G --> C5
  E5 --> F["Shared SQL finalizer"]
  C7 --> F
  F --> L["catalog_last_good"]
  S["pg_cron → pg_net → Vault-backed custom header"] -. "local-sync only; gateway verify_jwt=false; handler checks secret" .-> C2
```

Both workers write the same staged-record shape and call the same transactional finalizer. The external worker runs the existing complete TypeScript generator in one process. The Edge worker reuses the built Pipeline provider, retry/throttling client, normalization, deduplication, and sorting code, but divides the work into resumable database checkpoints.

The local Edge Runtime is supplied the process-only variables through `edge_runtime.secrets` in `supabase/config.jsonc`, including `GITHUB_TOKEN`, `GITHUB_API_BASE_URL`, and `PPOSH_SCHEDULER_SECRET`. The values are resolved from the PowerShell process when the stack starts. `GITHUB_API_BASE_URL` is an optional test override; if omitted or empty, the normal GitHub API URL is used. When set, the Edge Function accepts only local HTTP fixture hosts (`127.0.0.1`, `localhost`, or `host.docker.internal`).

### Database model

All experiment data lives in the private `experiment` schema. RLS is enabled on every table; `anon` and `authenticated` have no schema usage, table access, or privileged RPC execution. The schema is not in the PostgREST exposed-schema list. The service role is the Edge-to-database boundary; the public-schema RPCs the worker calls are explicitly granted to `service_role`.

| Table | Purpose |
| --- | --- |
| `settings` | Imported criteria, sentinel names, baseline count and hashes, merge-map verification, and the one-shot Edge arm flag. |
| `catalog_last_good` | Currently promoted generated catalog, with the run that produced each record. |
| `curated_overlays` | Read-only import of human-owned curation for parity/safety checks; sync promotion does not modify it. |
| `merged_catalog_baseline` | Imported merged catalog used to verify that the existing generator/merge mapping still matches. |
| `sync_runs` | Run mode, status/phase, criteria cursor, lease/attempt count, metrics, and failure summary. |
| `sync_search_results` | Deduplicated search candidates and hydration checkpoint state. |
| `sync_run_records` | Candidate records staged by a run before promotion. |

The main orchestration RPCs are `experiment_claim_work`, `experiment_save_search_chunk`, `experiment_get_hydration_batch`, `experiment_save_hydration_batch`, `experiment_mark_ready`, `experiment_get_candidate_records`, `experiment_fail_run`, and `experiment_finalize_run`. `experiment_compare_runs` compares two staged candidates by name and stable fields.

## Processing and safeguards

1. **Import.** `experiment:supabase-import` reads generated records, curated overlays, merged data, search criteria, and sentinels. It verifies unique identities and the existing merge output, then imports the sources and a revision/hash manifest. It replaces the experiment tables' prior imported state and run history; it does not edit the source JSON files.
2. **Search.** The external worker follows the existing generator's pagination and all configured criteria. The Edge worker processes one criterion per request and stores deduplicated full names before advancing its cursor.
3. **Filter and hydrate.** Both paths exclude archived and older-than-six-month repositories, normalize through the existing pipeline, and retain records passing the existing popularity threshold (at least 10 stars or 10 watchers). The Edge path hydrates at most 20 repositories per request; the provider uses batched GraphQL and its existing REST fallback behavior.
4. **Retry and resume.** Octokit's retry/throttling plugins retry supported transient HTTP and primary rate-limit failures (the focused tests cover 502 and primary rate-limit responses). The Edge claim RPC sets a five-minute lease and increments `attempts`. An interrupted worker that leaves a run `running` can be reclaimed after lease expiry and continue from its persisted phase/cursor. A caught worker error instead marks the run `failed`; failed runs are not automatically restarted. The external worker is not DB-checkpointed between generator stages.
5. **Validate and promote.** The Edge path validates the complete candidate with the same AJV/schema helper used by Pipeline before calling the SQL finalizer. The finalizer rejects an empty candidate, any candidate whose `detailFailures` metric is greater than zero, a baseline whose merged mapping no longer matches, a count delta greater than 15%, or missing sentinels. Only after all guards pass does the transaction upsert the candidate into `catalog_last_good` and remove records absent from that successful candidate. Rejected/failed candidates do not replace last-good data. All seven migrations and the rollback-only SQL fixture, including the partial-hydration rejection assertion, passed on a fresh isolated database. The invalid-schema and partial-GraphQL Edge candidates also failed with last-good unchanged.
6. **Compare.** The SQL comparison reports reference/candidate counts, missing and extra repository names, and stable-record differences. It intentionally ignores generated/workflow provenance and volatile activity/popularity fields (including `updatedAt`, stars, forks, watchers, issue counts, and release data). A zero stable-difference result is not proof that volatile values or hosted behavior match.

The import baseline used in the acceptance runs contained 240 generated records, 221 merged records, 25 overlays (23 matched), and seven sentinels. Two overlays whose repository IDs were absent from the generated set were skipped by the existing merge behavior. No curation was changed.

## Prerequisites and isolated local stack

Prerequisites: Windows PowerShell, Docker Desktop, Supabase CLI, Node.js 20+, and the installed `Pipeline` dependencies. The recorded CLI version is `3.8.0`. CLI v3 commands target the local stack by default; `--remote` explicitly selects a hosted target. Keep the commands below local and do not add `--remote`.

The experimental managed-stack route uses the CLI's multi-project support. The current upstream multi-project guide still shows `SUPABASE_EXPERIMENTAL_STACK=1`, which CLI 3.8.0 accepts with a deprecation warning. The tested CLI 3.8.0 spelling is `SUPABASE_EXPERIMENTAL_STACK_ENABLED=1`; setting `"experimental": { "stack": true }` in config is the persistent alternative, but this experiment does not change that shared config setting.

```powershell
supabase --version
$env:SUPABASE_EXPERIMENTAL_STACK_ENABLED = '1'
$env:SUPABASE_STACK = 'pposh-local-sync-' + [guid]::NewGuid().ToString('N')
supabase stack start --stack $env:SUPABASE_STACK --runtime docker --eager --workdir (Get-Location).Path
supabase migration list --stack $env:SUPABASE_STACK --workdir (Get-Location).Path
```

`supabase stack` is an experimental CLI feature outside the compatibility promise. In this environment, CLI `3.8.0` returned `Stack owner failed to start: Operation timed out after '10s'` before creating containers. Do not retry it against the pre-existing stack whose owner is unavailable. The fresh acceptance bootstrap instead used an isolated temporary CLI project: it copied the reviewed config/migrations/function into a session-only work directory, assigned a unique project ID and free port block, converted the config to TOML, ran `supabase start --workdir <temporary-workdir>`, and verified a newly created Docker volume carried that unique project ID before applying migrations. Then `supabase migration up --workdir <temporary-workdir>`, the baseline import, and the SQL fixture all passed. This workaround established a fresh local stack but did not repair the experimental stack-owner timeout. Do not run `supabase start` in the repository root as a shortcut; use an isolated work directory and volume-label guard.

The commands above are the managed-stack route and are **not currently verified as working** in this environment. On a working stack, use the `API_URL` returned by `supabase stack status --env` instead of assuming a port. Capture that output privately because it includes credentials.

The `--stack` and `--workdir` arguments on subsequent Supabase CLI operations must target this same stack/repository. The commands in this document are local; do not add `--remote`, run `supabase link`, or use them against a hosted project.

### Baseline import and acceptance checks

> [!CAUTION]
> Re-importing the baseline deletes the experiment's existing `sync_runs` history, last-good catalog, imported overlays/merged baseline, and settings before reloading them. Save any run IDs/results you need before re-importing.

```powershell
npm --prefix Pipeline run experiment:supabase-import
supabase db query --file 'supabase\tests\local_sync_acceptance.sql' --workdir (Get-Location).Path
supabase db advisors --type all --level info --stack $env:SUPABASE_STACK --workdir (Get-Location).Path
```

`local_sync_acceptance.sql` is a rollback-only database fixture; it does not call GitHub or schedule a worker. It covers same-data reruns, volatile/stable comparisons, empty/missing-sentinel/count-delta and nonzero-detail-failure rejections, last-good protection, search-result deduplication, 20-item hydration batching, curated-overlay non-mutation, private-schema grants, RPC privileges, and RLS. The updated fixture passed after all seven migrations were applied on a fresh isolated database. The previously observed INFO `rls_enabled_no_policy` advisor findings for private tables are expected because public roles have no schema/table access; review any new finding rather than suppressing it. Database advisors were not rerun as part of the final scheduler attempt.

Focused Pipeline validation from the repository root:

```powershell
npm --prefix Pipeline run typecheck
npm --prefix Pipeline run build
npm --prefix Pipeline test
node --check 'Pipeline\tests\fixtures\local-github-api-fixture.mjs'
```

The final Pipeline checks passed after the source edits: `npm --prefix Pipeline run typecheck`, `npm --prefix Pipeline run build`, and `npm --prefix Pipeline test` (11 Jest suites / 84 tests and 22 Node tests). These cover paging, retry, shared schema validation, comparison and pipeline merge/sentinel behavior. Unit tests alone do not prove Edge Runtime execution; the separate local run procedure below provides that evidence.

## Supplying local credentials safely

The config contains names only:

```jsonc
"edge_runtime": {
  "secrets": {
    "GITHUB_TOKEN": "env(GITHUB_TOKEN)",
    "GITHUB_API_BASE_URL": "env(GITHUB_API_BASE_URL)",
    "PPOSH_SCHEDULER_SECRET": "env(PPOSH_SCHEDULER_SECRET)"
  }
}
```

For a real GitHub run, set the credential in the PowerShell process **before starting the managed stack**. For example, assign the existing GitHub CLI token without echoing it:

```powershell
$env:GITHUB_TOKEN = gh auth token
$env:GITHUB_API_BASE_URL = ''
```

For a fixture run, use a throwaway random value for both the fixture's accepted token and `GITHUB_TOKEN`, and set the local fixture URL before starting the stack. The fixture server must be running first; use `http://host.docker.internal:<port>` for the Edge Runtime container and `http://127.0.0.1:<port>` for the external worker.

The Edge Runtime reads the values resolved at stack start. If you change them, stop and start the same stack again with the new process values. Do not put credentials in checked-in config, `supabase/functions/.env`, command-line arguments, logs, or queued pg_net headers. `supabase/functions/.env` is not ignored by this repository; the supported process/config route above avoids creating that file.

`supabase stack status --env` includes local API keys. Do not run it unredirected in a shared terminal or capture it in CI logs. When PowerShell needs its values for a local Auth request, capture stdout in a variable, strip surrounding single quotes from values (CLI v3.8.0 emitted them), and never print the resulting map.

## Running and inspecting the workers

### Direct Edge invocation (handler validates the signed user JWT)

The local config sets gateway `verify_jwt = false` for `local-sync` only, because the handler also needs to accept the Cron custom-header credential. The function itself validates manual user requests by calling local Auth with the signed access token; other functions and deployed defaults are unchanged. A separate `supabase functions serve --no-verify-jwt` process is not required. For a direct call, create a temporary local Auth user, obtain its signed access token, and send:

- `Authorization: Bearer <user access JWT>`
- `apikey: <local publishable key>`
- `POST <API_URL>/functions/v1/local-sync` with `{}` as the JSON body.

Use the local Auth admin API only to create the throwaway test user, then sign in through `/auth/v1/token?grant_type=password`. Keep the user ID, password, signed token, service credentials, and API keys in PowerShell variables; log neither request headers nor their values. Log out and delete the test user in `finally` cleanup. The publishable/anon key and service-role/secret key are **not** valid substitutes for a signed user JWT in the `Authorization` header. The positive manual JWT run and wrong/missing scheduler-secret negative tests were exercised through the local function; one later cold start returned HTTP 503 at the negative-auth probe, so wait for a responsive Edge runtime before interpreting a 503 as an auth result.

After authenticating, manually arm one Edge run using the local database CLI:

```powershell
supabase db query --stack $env:SUPABASE_STACK --workdir (Get-Location).Path 'select public.experiment_arm_local_edge();'
```

POST to the function repeatedly with the signed user JWT. Each call claims and checkpoints one unit of work. Stop when the response contains the final result and inspect `experiment.sync_runs`; the `200 {"status":"idle"}` response only proves that the gateway accepted the JWT and that the handler booted while no work was armed.

Example one-step request shape (the variable values are local-only and must not be echoed):

```powershell
$headers = @{
  apikey = $publishableKey
  Authorization = "Bearer $userAccessToken"
}
Invoke-WebRequest -Method Post `
  -Uri "$apiUrl/functions/v1/local-sync" `
  -Headers $headers `
  -ContentType 'application/json' `
  -Body '{}'
```

### External TypeScript/Octokit worker

With `GITHUB_TOKEN` in the process environment and the same local stack selected:

```powershell
npm --prefix Pipeline run experiment:supabase-external -- fixture-external
```

The optional value after `--` is the run's `comparison_id`. The script runs the existing complete generator, stages its candidate, and invokes the shared finalizer. The full live path uses GitHub REST search and authenticated GraphQL hydration. Unlike the Edge worker, this process has no database checkpoint between generator stages.

### Vault-backed local Cron authentication

The user approved this local-only service-auth adaptation: generate a dedicated random 32-byte value, set it in the process environment **before starting** the Edge Runtime, store the same value in Vault, and send only the custom `x-pposh-scheduler-secret` header from the Cron job. Do not substitute `service_role`, a Supabase secret/API key, or the GitHub token. The handler checks the header in constant time; otherwise it validates a signed user JWT. Gateway `verify_jwt` is disabled only for this one local function, so the handler is responsible for both auth paths.

```powershell
$env:PPOSH_SCHEDULER_SECRET = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
# Start the isolated local stack after setting this value.
npm --prefix Pipeline run experiment:supabase-scheduler-secret
npm --prefix Pipeline run experiment:supabase-edge-arm
npm --prefix Pipeline run experiment:supabase-edge-schedule
# Inspect cron.job_run_details, net._http_response, and experiment.sync_runs.
npm --prefix Pipeline run experiment:supabase-edge-stop
npm --prefix Pipeline run experiment:supabase-scheduler-secret-clear
```

Always unschedule and clear the named Vault secret in `finally` cleanup. The implementation uses one `DO` statement to replace the secret because the local CLI database-query API rejects multiple top-level statements in a prepared query. A fresh scheduled fixture reached `succeeded` and its matching pg_net response returned HTTP 200. Track the new run by its exact ID, not a rounded timestamp, and verify both layers; do not treat schedule creation or a `sync_runs` row as success.

### Local deterministic GitHub fixture

`Pipeline\tests\fixtures\local-github-api-fixture.mjs` serves the checked-in 240 generated records, implements the REST search and GraphQL routes used by the provider, and has test-only control/stat endpoints. It supports `success`, `retry-search-once`, `retry-graphql-once`, `rate-limit-search-once`, `rate-limit-graphql-once`, `terminal-auth`, `invalid-schema`, and `partial-graphql-once` scenarios. The local API-base override is host-restricted in the Edge code.

Start it in the same PowerShell session that will start the stack so the fixture token and base URL are inherited:

```powershell
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, 0)
$listener.Start()
$env:FIXTURE_PORT = [string]$listener.LocalEndpoint.Port
$listener.Stop()
$previousGithubToken = $env:GITHUB_TOKEN
$previousApiBaseUrl = $env:GITHUB_API_BASE_URL
$env:FIXTURE_TOKEN = [guid]::NewGuid().ToString('N')
$env:GITHUB_TOKEN = $env:FIXTURE_TOKEN
$env:GITHUB_API_BASE_URL = "http://host.docker.internal:$env:FIXTURE_PORT"
$fixtureLog = Join-Path $env:TEMP ('pposh-fixture-' + [guid]::NewGuid().ToString('N') + '.log')
$fixture = Start-Process -FilePath 'node' `
  -ArgumentList @('Pipeline\tests\fixtures\local-github-api-fixture.mjs') `
  -WorkingDirectory (Get-Location).Path -PassThru `
  -RedirectStandardOutput $fixtureLog -RedirectStandardError "$fixtureLog.err"
```

Wait for the fixture log's readiness JSON before starting the stack. The fixture prints its chosen port and record count, not the token. Set `SUPABASE_STACK`/`SUPABASE_EXPERIMENTAL_STACK_ENABLED` and start the managed stack only after the fixture is ready. For the external worker, change only `GITHUB_API_BASE_URL` to `http://127.0.0.1:<port>` in that process before invoking it. Run the experiment in a `try` block and execute this exact-resource cleanup in `finally`; it restores any prior process values and does not kill unrelated Node processes:

```powershell
if (-not $fixture.HasExited) { Stop-Process -Id $fixture.Id }
Remove-Item -LiteralPath $fixtureLog, "$fixtureLog.err"
Remove-Item Env:FIXTURE_PORT, Env:FIXTURE_TOKEN
if ($null -eq $previousGithubToken) {
  Remove-Item Env:GITHUB_TOKEN
} else {
  $env:GITHUB_TOKEN = $previousGithubToken
}
if ($null -eq $previousApiBaseUrl) {
  Remove-Item Env:GITHUB_API_BASE_URL
} else {
  $env:GITHUB_API_BASE_URL = $previousApiBaseUrl
}
Remove-Variable previousGithubToken, previousApiBaseUrl
```

### Run comparison and query database state

Save both worker run UUIDs, then compare their candidates:

```powershell
npm --prefix Pipeline run experiment:supabase-compare -- <edge-run-uuid> <external-run-uuid>
```

Read-only inspection commands:

```powershell
supabase db query --read-only --output-format json --stack $env:SUPABASE_STACK --workdir (Get-Location).Path "select run_id,mode,comparison_id,status,phase,criterion_index,attempts,metrics,failure from experiment.sync_runs order by started_at;"
supabase db query --read-only --output-format json --stack $env:SUPABASE_STACK --workdir (Get-Location).Path "select count(*) as last_good_count from experiment.catalog_last_good;"
```

For a scheduled experiment, inspect all three layers; a successful cron statement only means pg_net accepted/enqueued the request:

```sql
select job.jobname, details.status, details.start_time, details.end_time, details.return_message
from cron.job_run_details as details
join cron.job as job on job.jobid = details.jobid
where job.jobname = 'pposh-local-edge-sync'
order by details.start_time desc
limit 20;

select id, status_code, error_msg, created
from net._http_response
order by created desc
limit 20;

select run_id, status, phase, criterion_index, metrics, failure
from experiment.sync_runs
order by started_at desc;
```

The package scripts `experiment:supabase-edge-schedule`, `experiment:supabase-edge-arm`, and `experiment:supabase-edge-stop` control the local schedule/arm flag. Before treating a scheduled attempt as successful, require a terminal `succeeded` run and confirm the corresponding pg_net HTTP response, not merely a cron job row, queued request, or created run.

## Reliability soak (Phase 1 step 4)

Seven local runs from 2026-12-28 to 2026-12-31 against live GitHub. Slots, pass criteria and results are in [`soak/journal.md`](soak/journal.md).

> [!IMPORTANT]
> The soak needs a fine-grained, public-repository, read-only GitHub token in the **user-level** environment variable `PPOSH_SOAK_GITHUB_TOKEN`. The runner reads it into its own process environment and never prints it. Revoke the token and remove the variable after the soak.

**Run** one soak run from the repository root (the machine must be on, with Docker Desktop installed):

```powershell
npm --prefix Pipeline run experiment:supabase-soak-run
```

The runner picks the run number from the slot time (override with `-- --run N`) and notes earlier slots without an entry as missed. It then:

1. starts Docker Desktop if needed, and a stack from a temporary copy of this directory with project ID `pposhsoak202612` on ports 57300–57309, so the database volume and run history persist between runs;
2. applies pending migrations and imports the baseline only when the database is empty;
3. waits for the Edge function to answer `idle`, arms one run, schedules Cron, and tracks the run by ID until it finishes and pg_net records the response;
4. unschedules, runs the external worker as the reference, compares stable fields, and appends the journal entry;
5. unschedules, clears the Vault secret, stops the stack (keeping volumes) and removes the temporary directory when the stack was started. Docker Desktop is left running between runs by user decision.

`-- --smoke` exercises the same flow against the local fixture, with no token, in a separate project (`pposhsoaksmoke`, ports 57320–57329) and a temporary journal. It also runs the SQL acceptance fixture and database advisors.

**Inspect** the journal for each run's Edge Runtime log path or a capture failure. `soak/logs/` is gitignored; the runner captures both container streams, including unstructured runtime errors, and redacts known credentials and recognizable credential patterns before writing. Redaction is best-effort: logs may still contain sensitive information, so inspect them before sharing and never commit them. Both workers emit JSON log lines carrying `runId`. While a stack is running, `experiment.sync_health` (private schema, `service_role` only) summarizes runs per mode: last success, recent failures, expired or stuck leases, attempts, record-count trend and duration.

> [!NOTE]
> Organization token-lifetime policies can reject the soak token for some repositories. Both workers skip those, as the production generator does. A label such as `-- --run 1v` records an uncounted verification run.

> [!WARNING]
> [!NOTE]
> The verification run after run 1 found 20 records without a security policy URL in Edge but not in the external worker. GitHub's REST community profile has no security policy entry, so the provider's REST fallback reported none. The fallback now reads `securityPolicyUrl` with a single-repository GraphQL query, and a failed query counts as a detail failure rather than "no policy". The production generator shares this provider. The GraphQL batch error that triggered the fallback was never captured; both workers log `graphql_rest_fallback` (reason, status, repositories), and the runner copies it into the journal.

**Stop** an interrupted run with `supabase stop --project-id pposhsoak202612`. Do not add `--no-backup`: it deletes the run history. The next invocation closes any run left `running` and records it as an anomaly. To end the soak early, also disable the scheduled session automation.

## Security boundary and lifecycle

- The experiment schema, tables, RPCs, service key, local Auth user, GitHub token, fixture, and database are local only. No `supabase link`, remote CLI target, hosted project, deployment, production workflow, or production data was used.
- Public Data API roles cannot access the `experiment` schema or privileged RPCs. The local Edge runtime uses the service role only for its server-side RPC calls. It does not expose that credential to the test client.
- The fixture's `GITHUB_API_BASE_URL` is allowed only for a local HTTP host. Leave it empty for a real GitHub call. The test token is a random fixture string; it is not a GitHub credential.
- `local-sync` is the only function with gateway `verify_jwt = false`, and that setting exists in this local experiment config only. The handler validates either a signed user JWT via local Auth or the random scheduler secret via constant-time comparison. The custom header secret is not `service_role`, a Supabase API key, or the GitHub token.
- Cron/pg_net necessarily queues the dedicated scheduler secret in `net.http_request_queue` until delivery. This is the user-approved, documented local risk. Direct SQL ACL checks observed SELECT grants on the queue for `anon`/`authenticated` (and `service_role`) and `RLS=false`; direct Vault reads were denied for `anon`/`authenticated` but allowed for `service_role`. API requests to both schemas returned HTTP 406 because `net`/`vault` are not in the exposed schema list. Supabase documents `anon`/`authenticated` as `NOLOGIN` roles, so direct connection requires a privileged database role; users with privileged direct database access can read queued headers and Vault data. Never print queue headers or use a broadly privileged credential as the scheduler secret.
- pg_net remains beta. Supabase's scheduling guide uses a Vault-backed key in a queued header and warns that database roles can read the queued request. The experiment narrows that exposure by using a random single-function credential, local-only config, non-exposed schemas, constant-time validation and cleanup, but this is not a hosted security review. pg_net 1.0.0 removes PUBLIC access to `net`, adds RLS on request/response tables, and changes access for custom roles; the published rollout was planned for the week of 2027-01-25. This experiment's local extension version does not establish hosted rollout/version behavior. A database-centric option using the `http` extension also has a current install constraint: new installations install it only in the `extensions` schema.
- The 120-second pg_net request timeout is in `20261225161839_local_edge_request_timeout.sql`. This accommodates longer worker requests but does not make enqueue success equivalent to a successful Edge run.

> [!IMPORTANT]
> **Approved parity waiver.** The user explicitly waived exhaustive case-by-case worker failure parity. The external TypeScript/Octokit worker remains the reference/control path. This waiver does not waive the required fresh local bootstrap, invalid-schema and partial-hydration last-good checks, scheduler-auth negative checks, or an end-to-end scheduled run that reaches `succeeded`.

Stop only this named stack and any fixture/Auth test resources you created:

```powershell
npm --prefix Pipeline run experiment:supabase-edge-stop
supabase stack stop --stack $env:SUPABASE_STACK --workdir (Get-Location).Path
```

`supabase stack stop` explicitly preserves stack data and volumes. `supabase db reset` resets the local database to migrations and seed configuration, discarding the experiment's imported baseline, run history, and candidates. `supabase stack destroy` permanently destroys the named managed stack and its owned data/Storage uploads. Do not use either reset/destroy operation for routine cleanup; do not use `supabase stack prune` on stacks you do not own.

## Implementation and design alternatives

Implementation files:

- `supabase\config.jsonc`: isolated project/API settings and process-env mappings for local Edge secrets.
- `supabase\migrations\`: private schema, state machine/RPCs, scheduling function, hydration parity, Edge schema-validation RPC, timeout, count-delta guard fix, and the `sync_health` view.
- `Pipeline\scripts\local-supabase-soak.mjs`: one reliability-soak run (see above).
- `supabase\functions\local-sync\index.ts`: one-step Edge worker, provider calls, checkpoint writes, and complete-candidate validation.
- `supabase\functions\local-sync\deno.json`: pinned Deno npm mappings; the AJV entry is an exact module mapping, not a prefix.
- `Pipeline\scripts\local-supabase-experiment.mjs`: baseline import, external worker staging, schedule controls, and comparison command dispatch.
- `Pipeline\src\githubClient.ts`, `Pipeline\src\providers.ts`, `Pipeline\src\normalization.ts`, and `Pipeline\src\schema-validation.ts`: shared provider, retry/throttle configuration, normalization, and schema validation.
- `supabase\tests\local_sync_acceptance.sql` and `Pipeline\tests\fixtures\local-github-api-fixture.mjs`: rollback-only SQL acceptance and local GitHub API fixture.

The approaches remain an exploration, not a final architecture selection:

| Option | Current evidence and tradeoff |
| --- | --- |
| Supabase Cron → pg_net → Edge Function | Implemented, with Vault-backed custom-header auth exercised through the real local Edge Runtime. A scheduled fixture reached `succeeded` with a matching HTTP 200 response and 240 records. It demonstrates local checkpoints and shared logic; hosted limits and pg_net behavior remain untested. |
| Database-centric Cron plus pg_net/HTTP SQL | Considered, not implemented. It would keep scheduling in the database but still needs secure outbound credentials, GitHub pagination/GraphQL/retry behavior, and application-like error handling; no experiment result supports selecting it. |
| Supabase Queues with a dispatcher/Edge consumer | Considered, not implemented. Durable queues could help delivery/recovery semantics but add another state/consumer layer and do not by themselves resolve credential delivery or reuse of the current generator. |
| External TypeScript/Octokit worker | Implemented as the reuse baseline and exercised against the same fixture. It reuses the existing pipeline most directly and keeps credentials in the process, but synchronization is process-owned and lacks DB-stage resume checkpoints. |

The external worker remains the reference/control because it reuses the production pipeline logic and keeps the GitHub credential in the local process. The user-approved local scheduler credential demonstrates a narrow Cron auth approach. Hosted limits/security behavior remain unknown, and this experiment is not a production recommendation or approval to deploy.

## Troubleshooting history and lessons

1. **Count guard failed on a fresh PostgreSQL stack.** The guard used `format('%.4f', numeric)`, which PostgreSQL `format()` does not support. A forward migration now formats the rounded numeric as text; the rollback-only acceptance fixture covers a rejected 50% delta and unchanged last-good data.
2. **Initial direct function call returned `401 UNAUTHORIZED_INVALID_JWT_FORMAT`.** The call used an API key as the Bearer token, and a first PowerShell parser treated quoted CLI env values as part of the URI. Capturing the env output privately, removing its surrounding single quotes, and using a signed local Auth access JWT (with the publishable key in `apikey`) fixed the request without disabling verification.
3. **First Edge module boot failed resolving AJV.** Deno treated the broad `ajv/dist/` mapping as an invalid after-prefix import for `ajv/dist/2020.js`. The mapping now names the exact module; the subsequent actual Edge Runtime boot and fixture synchronization succeeded.
4. **A successful void RPC returned HTTP 204 with no body.** The old Edge RPC helper attempted to parse the empty body as JSON. It now returns immediately for 204 and rejects an unexpected empty body for other successful responses.
5. **A scheduled Edge invocation outlived pg_net's default short timeout.** The scheduling SQL now sets `timeout_milliseconds := 120000`. Even with this longer timeout, inspect the pg_net HTTP response and `sync_runs`; cron/pg_net enqueue status alone is not worker status.
6. **The managed stack worker reported `GITHUB_TOKEN` missing despite using `functions serve --env-file`.** In this CLI 3.8.0 managed-stack flow, that value did not reach the running stack Edge Runtime. The supported `edge_runtime.secrets` `env(...)` config mappings now receive the token and optional fixture URL from PowerShell before `supabase stack start`; this path was verified end-to-end. No secret file was committed or left behind.
7. **A later fixture run initially failed to pass its readiness probe.** Captured, sanitized Edge logs showed the missing-token error above. After process-env injection at stack startup, the JWT-verified idle probe and a real fixture-backed run both succeeded. The runtime failure was not treated as a successful idle probe or as a completed sync.
8. **Scheduled authentication has a dedicated local path.** Supabase documents Vault-backed secrets in `pg_net` headers with gateway JWT verification disabled. The user-approved experiment uses a narrower random scheduler credential in `x-pposh-scheduler-secret`, validated in constant time; the local gateway disables `verify_jwt` only for `local-sync`, while the handler separately validates signed user JWTs. Wrong/missing headers were rejected and a scheduled request reached the Edge worker. The queued secret remains readable to privileged database roles until delivery, an accepted local-only risk.
9. **Vault setup must be one prepared SQL statement.** The CLI query endpoint rejected `DELETE; SELECT vault.create_secret(...)` with `cannot insert multiple commands into a prepared statement`. The setup script now wraps both statements in one PostgreSQL `DO` block; the next acceptance run passed secret storage and reached the scheduled worker.
10. **Fresh scheduled attempts can fail before the handler is ready.** An isolated start returned HTTP 503 at the wrong/missing-secret probe. The follow-up waited for an authenticated `200` idle response, then verified wrong/missing secrets returned 401. Do not classify a gateway/runtime 503 as an auth assertion.
11. **GraphQL can return partial data and alias-specific errors.** The provider isolates a failed repository alias and records `detailFailures` while retaining other records. The finalizer rejects nonzero `detailFailures`; the SQL fixture, Edge invalid-schema/partial fixtures, and external partial fixture passed failure/last-good checks. The intentionally injected partial error affected `AbdallahNagy/Dyno`, leaving 239 records; it was not a success-fixture hydration defect.
12. **A rounded timestamp misidentified a scheduled run.** The earlier acceptance harness captured `max(extract(epoch from started_at))::bigint`, then searched for runs with a strictly greater unrounded epoch. The partial-fixture run started at `1798303865.149539`, so casting its epoch to `1798303865` let the same failed run satisfy the supposedly-new-run query. Read-only inspection of a copy of that task-owned database confirmed the reported ID was the prior partial fixture, while a different scheduled run had started and returned an HTTP 200 checkpoint. The harness stopped the stack prematurely; its prior assertion that the scheduled success fixture failed was incorrect. The follow-up excluded the exact earlier run ID and matched the completed run ID to the pg_net response.

## Evidence and remaining limitations

### Latest fixture-backed manual run

This run used the actual local Edge Runtime with JWT verification enabled, a temporary local Auth user, and the 240 checked-in generated records behind the local GitHub-compatible fixture. It did not contact GitHub.

- Edge run `0801aefc-a0ea-4a65-8a40-10fce60ea3e9` succeeded with 240 generated records, 20 search criteria, and 240 detail requests.
- The first search checkpoint was saved at criterion index 1. The test expired its lease; the same run resumed on attempt 2 at criterion index 1 and advanced to index 2, with two search criteria recorded. Remaining work completed and finalized.
- External run `7048fc8e-9a64-4efa-81ae-192807a2509f` succeeded with 240 records. SQL comparison reported 240 records on each side and no missing names, extra names, or stable-field differences.
- Across both clients, the fixture observed 58 REST search HTTP requests and 24 GraphQL batch requests. It injected one retryable 502 and one primary rate-limit response; both runs completed. The per-run `searchRequests` metric counts configured criteria, not every paginated HTTP request.
- A subsequent terminal-auth fixture response made both workers persist `failed`; the promoted last-good catalog's digest was unchanged after either failure. The original 240-record imported baseline was restored afterward.
- The temporary local Auth user was deleted, fixture process and task-owned stack were stopped, temporary logs were removed, and the managed stack volume was preserved. The run history itself remains in that preserved local volume. No scheduled cron job was created in this test.
- The earlier five-migration acceptance predates the partial-hydration guard. Use the fresh seven-migration and runtime results below as the current evidence.

### Earlier evidence that is not equivalent to this run

- The acceptance bootstrap imported 240 generated records and 221 merged records; its rollback-only SQL fixture passed all listed assertions. Post-fixture state remained at 240 last-good records, 25 overlays, and zero sync runs.
- The external worker previously read live GitHub and generated 244 records; a separate historical Edge run also generated 244, with no stable-field differences between those two snapshots. Those sequential live runs can differ as GitHub changes.
- A historical scheduled local Edge run used the earlier `--no-verify-jwt` workaround because pg_net carried no Authorization header. That result does **not** validate the current handler-authenticated scheduler and is not a recommended configuration.
- Local PostgREST rejected the private `experiment` profile, and advisor findings were limited to expected INFO-level RLS-without-policy observations. These are local-only checks, not hosted security proof.

### Follow-up checks after the guard and fixture edits

- A fresh isolated standard-CLI project applied all seven current migrations; baseline import and the updated rollback-only SQL acceptance fixture passed, including rejection of `detailFailures > 0` with unchanged last-good. The run used a temporary project ID/port block and checked the unique new-volume label before migrations.
- Through the real local Edge Runtime, the malformed-schema candidate failed and preserved last-good. The one-alias partial GraphQL candidate also failed and preserved last-good. The external worker ran the same partial fixture and reached the corresponding failed/no-promotion outcome. The intentional exhaustive parity matrix is waived by the user; the external path remains the control.
- Wrong and missing scheduler-secret headers returned HTTP 401 when the Edge runtime was responsive. Data API requests for `net` and `vault` schemas returned HTTP 406 for anon, authenticated and service-role headers. Direct SQL ACL inspection observed `RLS=false` and application-role SELECT grants on the pg_net queue; Vault reads were denied to anon/authenticated and allowed to service_role. Do not claim those object-level grants are revoked. Supabase documents anon/authenticated as NOLOGIN and the schemas were not API-exposed.
- An earlier probe reported a scheduled failure with 239 records. Subsequent read-only inspection proved it had reselected the intentionally failed partial-fixture run, not the scheduled run; the scheduler had created a distinct still-running run. See troubleshooting item 12.
- `supabase stack start` continues to fail on CLI 3.8.0 with `Stack owner failed to start: Operation timed out after '10s'`. The standard-CLI temporary project path worked. The pre-existing stack was not started/stopped, all Docker volumes were preserved, and final inspection showed no active Docker containers. The harness unscheduled the test Cron job, cleared the named Vault secret, deleted its temporary Auth user, stopped its fixture process, and removed exact temporary files; no cleanup warning was reported.
- The new migration and SQL acceptance case are therefore runtime-verified on the isolated standard-CLI stack. No hosted project was created or contacted.

### Scheduled success follow-up

On a new isolated standard-CLI project, all seven migrations, the catalog import and the rollback-only SQL acceptance passed again. After the signed-user-JWT idle readiness probe, wrong and missing scheduler secrets both returned HTTP 401. The external success fixture (`25d5c8f2-18a9-44fa-bae4-4f6268a72756`) and manually invoked Edge success fixture (`fc5c789a-81b8-442e-b3df-249f420ca5d5`) each succeeded with 240 records and no missing, extra or stable-field differences.

Cron → pg_net → Edge then completed run `f0d66a4a-1c8c-45ba-90fd-1b465c64f413` as `succeeded`, with 240 detail requests, zero detail failures and 240 generated records. The matching `net._http_response` row, ID 34, returned HTTP 200 and contained the same run ID and `succeeded` result. Comparing the scheduled run to the external control likewise found 240 records on each side and no missing, extra or stable-field differences. This is one deterministic local fixture, not exhaustive failure or hosted parity.

The final Pipeline checks passed after the source edits: `npm --prefix Pipeline run typecheck`, `npm --prefix Pipeline run build`, and `npm --prefix Pipeline test` (11 Jest suites / 84 tests and 22 Node tests); `node --check Pipeline\scripts\local-supabase-experiment.mjs`, `node --check Pipeline\tests\fixtures\local-github-api-fixture.mjs`, and `git diff --check` also passed. These checks cover source and contract tests, not hosted behavior.

Still unverified: exhaustive worker failure parity is waived rather than achieved; concurrent invocation races beyond the earlier lease fixtures, cancellation during a live request, hosted secret delivery and hosted runtime limits remain untested. The managed stack-owner timeout remains unresolved; the authenticated readiness check is an operational workaround for the observed cold-start 503, not proof it cannot recur. Hosted behavior is explicitly deferred to Phase 2. The experiment has not established a production architecture choice.

## Upstream references

- [Supabase CLI v3 changelog](https://supabase.com/changelog/supabase-cli-v3)
- [Supabase Edge Function secrets and local environment sources](https://supabase.com/docs/guides/functions/secrets)
- [Supabase local CLI configuration](https://supabase.com/docs/guides/local-development/cli/config)
- [Running multiple local projects with experimental stacks](https://supabase.com/docs/guides/local-development/running-multiple-local-projects)
- [Scheduling Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)
- [Securing Edge Functions](https://supabase.com/docs/guides/functions/auth)
- [Authorization headers for Edge Functions](https://supabase.com/docs/guides/functions/auth-headers)
- [Supabase Vault](https://supabase.com/docs/guides/database/vault)
- [pg_net reference and beta notice](https://supabase.com/docs/guides/database/extensions/pg_net)
- [pg_net 1.0.0 access changes](https://supabase.com/changelog/pg-net-1-0-0-stops-granting-public)
- [HTTP extension schema change](https://supabase.com/changelog/http-extension-install-extensions-schema)
- [GitHub REST API authentication](https://docs.github.com/rest/authentication/authenticating-to-the-rest-api)
