# Phase 1 local reliability soak journal

Seven runs over 2026-12-28 to 2026-12-31, all against live GitHub on the same local soak project (`pposhsoak202612`), so run history persists. Times are local.

| Run | Slot |
| --- | --- |
| 1 | 2026-12-28, tonight |
| 2 | 2026-12-29 10:00 |
| 3 | 2026-12-29 14:00 |
| 4 | 2026-12-30 10:00 |
| 5 | 2026-12-30 14:00 |
| 6 | 2026-12-31 10:00 |
| 7 | 2026-12-31 14:00 |

## Pass criteria

- **pass:** the scheduled Cron → pg_net → Edge run succeeded with a final HTTP 200, the external worker's stable fields match, there is no stuck lease, and `catalog_last_good` did not regress.
- **pass (failed safely):** the Edge run failed, but no lease is stuck and `catalog_last_good` did not regress.
- **fail:** anything else, including a stable-field difference.
- **blocked:** the run could not start or complete (token, Docker, or stack problem).
- **missed:** no run was recorded for the slot.

## Entry template

The runner appends entries under "Runs". Causes of anomalies are added by hand after review.

```markdown
### Run N — YYYY-MM-DD HH:MM ±HH:MM — outcome

- **Scheduled slot:**
- **Run IDs:** edge, external
- **Edge (Cron → pg_net):** status, records, duration, attempts, detail failures
- **External reference:** status, records, duration, attempts, detail failures
- **pg_net:** final HTTP status; all response counts
- **Differences:** missing, extra, stable fields
- **Last-good:** records; regressed; stuck or running runs
- **GitHub rate limit remaining:** before → after
- **Anomalies and causes:**
- **Sync health:**
- **Cleanup:**
```

## Runs

### Run 1 — 2026-12-28 21:49 -05:00 — pass (failed safely)

- **Scheduled slot:** 2026-12-28 (tonight)
- **Run IDs:** edge `8f303dae-bdf0-4846-97f3-b095ff1dcdd7`, external `0f2389ed-42c5-4299-879f-2fca0a8cd67d`
- **Edge (Cron → pg_net):** failed, 240 records, 442 s, 49 attempts, 4 detail failures
- **External reference:** succeeded, 240 records, 159 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×66
- **Differences:** not comparable (a run did not succeed)
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4900, search 30, graphql 4975 → core 4824, search 30, graphql 4944
- **Anomalies and causes:** 
  - Edge failure: Candidate has 4 detail hydration failure(s)
  - Cause (confirmed from the persisted external metrics): `Azure` and `Azure-Samples` token-lifetime policies reject the fine-grained token for 4 repositories. The external worker and the production generator skip them; the Edge function counted them as detail failures. Fixed after this run by sharing the generator's classification. The finalizer guard is unchanged.
- **Sync health:** 
  - edge: 0/1 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success n/a records (delta n/a), avg n/a s, trend n/a
  - external: 1/1 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta n/a), avg 159 s, trend 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 1v — 2026-12-28 22:03 -05:00 — fail

- **Scheduled slot:** unscheduled
- **Run IDs:** edge `fa35f58b-2556-4062-b9a6-e15fc6c7fee2`, external `c7f34f19-094c-4873-a656-4eff7af0d5e4`
- **Edge (Cron → pg_net):** succeeded, 240 records, 442 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 157 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×66
- **Differences:** missing 0, extra 0, stable-field differences 20
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4998, search 30, graphql 4944 → core 4915, search 30, graphql 4998
- **Anomalies and causes:** 
  - microsoft/frontiertour27-ILL224-see-how-far-one-agent-goes-in-copilot-studio differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/Power-CAT-Tools differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/Power-Fx differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/power-platform-skills differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/PowerApps-Samples differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/PowerApps-Tooling differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/powercat-creator-kit differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/powerplatform differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/powerplatform-actions differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - microsoft/powerplatform-build-tools differs in: isSecurityPolicyEnabled, securityPolicyUrl
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
  - Note: uncounted verification of the token-policy fix, not one of the 7 runs.
  - Cause of the differences (likely, not confirmed): 20 records, one hydration batch, have no security policy URL in Edge (39 records have one in Edge, 59 in the external worker, in both Edge runs). The provider's REST fallback yields null for this field, so one Edge GraphQL batch probably failed and fell back. The provider does not log fallbacks.
- **Sync health:** 
  - edge: 1/2 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta n/a), avg 442 s, trend 240
  - external: 2/2 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 158 s, trend 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 1d — 2026-12-28 22:16 -05:00 — pass

- **Scheduled slot:** unscheduled
- **Run IDs:** edge `10aa56d3-9bad-4f97-952f-a89f6c609a06`, external `c2189878-a745-4e2f-b20a-1dc443237b03`
- **Edge (Cron → pg_net):** succeeded, 240 records, 337 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 141 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×50
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4912, search 30, graphql 4998 → core 4910, search 30, graphql 4988
- **Anomalies and causes:**
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Sync health:**
  - edge: 2/3 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 390 s, trend 240 → 240
  - external: 3/3 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 152 s, trend 240 → 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)
- **Note:** uncounted diagnostic run with fallback logging; no fallback occurred. Findings for the differences in run 1v:
  - Confirmed: GitHub's REST community profile returns no `security_policy` entry (checked on three affected repositories for which GraphQL returns a URL), so the provider's REST fallback always reports no policy.
  - Inferred: Edge hydration batch 15 took 111 s in runs 1 and 1v and 9 s in 1d, consistent with a REST fallback waiting on the search rate limit.
  - Unknown: the GraphQL error that triggers the fallback; the new log line will capture it if it recurs.
- **Fix applied after run 1d:** the REST fallback now reads `securityPolicyUrl` with a single-repository GraphQL query; a failed query is a detail failure. Checked live with the batch query forced to fail (not a soak run).

### Run 1v2 — 2026-12-28 22:49 -05:00 — pass

- **Scheduled slot:** unscheduled
- **Run IDs:** edge `0f3a8d71-0db7-4206-b3c9-ad832487711f`, external `82c622e2-d3c3-4959-a13c-5780477e3d1b`
- **Edge (Cron → pg_net):** succeeded, 240 records, 337 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 175 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×49
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4889, search 30, graphql 4981 → core 4888, search 30, graphql 4954
- **Anomalies and causes:**
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Fallback logging:** no `graphql_rest_fallback` events observed in either worker.
- **Sync health:**
  - edge: 3/4 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 372 s, trend 240 → 240 → 240
  - external: 4/4 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 158 s, trend 240 → 240 → 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 2 — 2026-12-29 10:36 -05:00 — pass

- **Scheduled slot:** 2026-12-29 10:00
- **Run IDs:** edge `e6f33a40-f991-4e26-9a3e-2f14774c0d0c`, external `be25e4a7-a222-4770-bc2d-952b6b3a5de6`
- **Edge (Cron → pg_net):** succeeded, 240 records, 365 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 198 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×54
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4982, search 30, graphql 4999 → core 4981, search 30, graphql 4965
- **Anomalies and causes:**
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Fallback logging:** no `graphql_rest_fallback` events observed in either worker.
- **Sync health:**
  - edge: 4/5 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 370 s, trend 240 → 240 → 240 → 240
  - external: 5/5 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 166 s, trend 240 → 240 → 240 → 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 3 — missed

- **Scheduled slot:** 2026-12-29 14:00 -05:00
- **Anomalies and causes:** No run was recorded at the scheduled time. The automation next reached this session at 18:11; the reason for the delay is unverified. A separate late verification is recorded below and does not replace the missed slot.

### Run 3-late — 2026-12-29 18:23 -05:00 — pass

- **Scheduled slot:** unscheduled
- **Run IDs:** edge `97b03e5e-dc5f-4d44-9025-1e0d9ef016e6`, external `b1afa4e4-54b6-42b3-b9d9-2bd0cecab629`
- **Edge (Cron → pg_net):** succeeded, 240 records, 442 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 182 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×64
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4977, search 30, graphql 5000 → core 4901, search 30, graphql 4973
- **Anomalies and causes:**
  - Edge REST fallback (batch_error, batch 0, 20 repositories): 502 <html> <head><title>502 Bad Gateway</title></head> <body> <center><h1>502 Bad Gateway</h1></center> <hr><center>nginx</center> </body> </html>
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Sync health:**
  - edge: 5/6 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 385 s, trend 240 → 240 → 240 → 240 → 240
  - external: 6/6 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 169 s, trend 240 → 240 → 240 → 240 → 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 3 (replacement) — 2026-12-29 20:59 -05:00 — pass

- **Scheduled slot:** 2026-12-29 14:00 was missed; the user approved this counted replacement.
- **Run IDs:** edge `49ac399d-4d1c-4bbd-97ad-d32c76163939`, external `db2d88b8-3e7f-4245-9b52-33d6e314c5c2`
- **Edge (Cron → pg_net):** succeeded, 240 records, 337 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 240 records, 168 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×51
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 240 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4988, search 30, graphql 5000 → core 4981, search 30, graphql 4977
- **Anomalies and causes:**
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Fallback logging:** no `graphql_rest_fallback` events observed in either worker.
- **Sync health:**
  - edge: 6/7 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 377 s, trend 240 → 240 → 240 → 240 → 240 → 240
  - external: 7/7 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 169 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 240
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept)

### Run 4 — 2026-12-30 10:04 -05:00 — blocked: run could not complete

- **Scheduled slot:** 2026-12-30 10:00
- **Anomalies and causes:** The runner reported Docker unavailable after its startup wait. Docker became available shortly afterward; the reason for the delay is unverified. No sync was run.
- **Cleanup:** The runner did not start the soak stack or alter cron or Vault in this attempt; the previous run reported them cleared. No running containers were found, and task-started Docker Desktop was stopped. Soak volumes were preserved.

### Run 4 (replacement) — 2026-12-30 10:44 -05:00 — fail

- **Scheduled slot:** 2026-12-30 10:00 was blocked; the user approved this counted replacement.
- **Run IDs:** edge `21c98e80-1c75-4800-ac55-af794946ea02`, external `74f391b0-3b5f-4ca8-9e45-756268812378`
- **Edge (Cron → pg_net):** running, 124 records, ? s, 37 attempts, 0 detail failures
- **External reference:** succeeded, 241 records, 229 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP not observed; all responses 200×116, 500×40, 503×12
- **Differences:** not comparable (a run did not succeed)
- **Last-good:** 241 records; regressed: no; stuck or running runs: 1
- **GitHub rate limit remaining:** core 4984, search 30, graphql 4966 → core 4965, search 30, graphql 4924
- **Anomalies and causes:**
  - Edge run did not finish within 20 minutes (attempts 37).
  - Edge REST fallback (batch_error, batch 0, 20 repositories): 502 <html> <head><title>502 Bad Gateway</title></head> <body> <center><h1>502 Bad Gateway</h1></center> <hr><center>nginx</center> </body> </html>
  - The causes of the pg_net HTTP 500 and 503 responses are unverified. The Edge run was still marked running when the stack stopped; the runner closes abandoned runs on its next invocation.
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Sync health:**
  - edge: 6/8 succeeded, 1 failed (7d), 0 stuck, 0 expired leases, last success 240 records (delta 0), avg 377 s, trend 240 → 240 → 240 → 240 → 240 → 240
  - external: 8/8 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 241 records (delta 1), avg 176 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 240 → 241
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept); Docker Desktop left running

#### Run 4 diagnostic — 2026-12-30

- **Observed:** pg_net retained 40 HTTP 500 responses with the generic body `{"code":"Internal Server Error","message":"Request failed due to an internal server error"}` and 12 HTTP 503 responses with empty bodies. None had a lowercase `sb-error-code` header field or a recorded pg_net timeout/error message. The saved Edge log contains no `work_failed` event; it retains structured lines only, so runtime/container error details are unavailable.
- **Observed:** after a checkpoint at 10:23:37 local, hydrate work was claimed at 10:23:47, 10:29:30 and 10:34:31. The lease is five minutes. A GraphQL batch HTTP 502 and REST fallback were logged at 10:35:26, after the initial stall. Another checkpoint was logged at 10:40:02.
- **Observed:** the runner's 20-minute cutoff captured 124 staged records, but a database-only inspection later found 144 staged records, 195 detail requests, 356 of 588 search results marked hydrated, 232 pending, 38 attempts and the Edge run still `running` with no lease. Thus an in-flight invocation made further progress after the cutoff; 124 was not the final persisted checkpoint. The external worker subsequently promoted 241 records; Edge did not finalize.
- **Inference, not a confirmed root cause:** the gaps between claims are consistent with repeated lease expiry while a hydrate request was slow or interrupted. Cron invokes every seven seconds, and a batch failure can trigger sequential per-repository REST/GraphQL fallback and retries. This can cause long work and overlapping invocations, but the available response bodies and structured logs do not establish why the local runtime returned 500/503 or whether overlap caused those responses. The observed 502 cannot explain the earlier stall.
- **Proposed follow-up, not implemented:** capture sanitized full runtime failure logs and response metadata; bound GitHub request/retry and per-checkpoint work, and evaluate scheduler backpressure plus lease renewal/fencing so expired workers cannot write stale results. Test with slow/502 fixtures and verify last-good and both worker paths. Smaller batches or stricter timeouts can reduce throughput or cause safe failures; lease/fencing changes risk concurrency regressions and need explicit review. See [Supabase Edge status codes](https://supabase.com/docs/guides/functions/status-codes) and [pg_net response storage](https://supabase.com/docs/guides/database/extensions/pg_net).
- **Diagnostic cleanup:** the isolated database-only stack was stopped, its temporary work directories removed, volumes preserved and Docker Desktop left running. SQL confirmed zero scheduler jobs, zero named Vault secrets and `edge_armed=false`. The run remains `running`; before scheduling run 5, the existing runner is designed to mark abandoned runs failed and journal that action. Verify that result in run 5; it has not yet occurred.

### Run 5 — 2026-12-30 14:11 -05:00 — pass

- **Scheduled slot:** 2026-12-30 14:00
- **Run IDs:** edge `96d3908b-731b-421d-ab85-ae2e850a2b63`, external `8a7ce711-f74b-4d84-9d59-f6a618ef9f60`
- **Edge (Cron → pg_net):** succeeded, 241 records, 351 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 241 records, 185 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×52
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 241 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4981, search 30, graphql 5000 → core 4980, search 30, graphql 4984
- **Anomalies and causes:**
  - Closed abandoned edge run 21c98e80-1c75-4800-ac55-af794946ea02 from an earlier invocation.
  - Skipped by organization token policy (external worker): Azure-Samples/copilot-sap-sales-order-verification, Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Fallback logging:** no `graphql_rest_fallback` events observed in either worker.
- **Sync health:**
  - edge: 7/9 succeeded, 2 failed (7d), 0 stuck, 0 expired leases, last success 241 records (delta 1), avg 373 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 241
  - external: 9/9 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 241 records (delta 0), avg 177 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 240 → 241 → 241
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept); Docker Desktop left running

### Run 6 — missed

- **Scheduled slot:** 2026-12-31 10:00 -05:00
- **Anomalies and causes:** No run was recorded at the scheduled time. The automation reached this session at 12:58; the cause of the delay is unverified. A separate late verification does not replace the missed slot without user approval.

### Run 6-late — 2026-12-31 13:10 -05:00 — pass

- **Scheduled slot:** unscheduled
- **Run IDs:** edge `26f35f44-a154-4972-9b5c-2cf6a17539cd`, external `38e68059-365a-4ff7-910b-aee1e8a8f3a5`
- **Edge (Cron → pg_net):** succeeded, 243 records, 443 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 243 records, 163 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×64
- **Differences:** missing 0, extra 0, stable-field differences 0
- **Last-good:** 243 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4982, search 30, graphql 5000 → core 4905, search 30, graphql 4977
- **Anomalies and causes:**
  - Edge REST fallback (batch_error, batch 0, 20 repositories): 502 <html> <head><title>502 Bad Gateway</title></head> <body> <center><h1>502 Bad Gateway</h1></center> <hr><center>nginx</center> </body> </html>
  - Skipped by organization token policy (external worker): Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Sync health:**
  - edge: 8/10 succeeded, 2 failed (7d), 0 stuck, 0 expired leases, last success 243 records (delta 2), avg 382 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 241 → 243
  - external: 10/10 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 243 records (delta 2), avg 176 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 240 → 241 → 241 → 243
- **Edge runtime log:** supabase\soak\logs\pposh-soak-run-6-late-edge.log
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept); Docker Desktop left running

### Run 7 — 2026-12-31 14:11 -05:00 — fail

- **Scheduled slot:** 2026-12-31 14:00
- **Run IDs:** edge `b4654916-3e3d-4f9c-917e-953d4237c607`, external `8e2361a5-d7fb-4216-8ba9-3daa62df69a0`
- **Edge (Cron → pg_net):** succeeded, 243 records, 365 s, 49 attempts, 0 detail failures
- **External reference:** succeeded, 242 records, 157 s, 0 attempts, 0 detail failures
- **pg_net:** final HTTP 200; all responses 200×54
- **Differences:** missing 0, extra 1, stable-field differences 0
- **Last-good:** 242 records; regressed: no; stuck or running runs: 0
- **GitHub rate limit remaining:** core 4996, search 30, graphql 4977 → core 4995, search 30, graphql 4989
- **Anomalies and causes:**
  - Extra in Edge: gdcc/easyDataverse
  - The cause of the one-record discrepancy is unverified. The runner's "regressed: no" check confirms that each successful run promoted its own complete staged record set; it does not establish that the 243-to-242 count change is harmless.
  - Skipped by organization token policy (external worker): Azure-Samples/maf-workshop-in-a-day-ko, Azure/apim-lab, Azure/azure-functions-openapi-extension
- **Sync health:**
  - edge: 9/11 succeeded, 2 failed (7d), 0 stuck, 0 expired leases, last success 243 records (delta 0), avg 380 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 241 → 243 → 243
  - external: 11/11 succeeded, 0 failed (7d), 0 stuck, 0 expired leases, last success 242 records (delta -1), avg 176 s, trend 240 → 240 → 240 → 240 → 240 → 240 → 241 → 241 → 243 → 242
- **Edge runtime log:** supabase\soak\logs\pposh-soak-run-7-edge.log
- **Cleanup:** cron unscheduled, Vault secret cleared, stack stopped (volumes kept); Docker Desktop left running
