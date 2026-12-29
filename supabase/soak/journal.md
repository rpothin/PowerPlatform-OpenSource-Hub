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
