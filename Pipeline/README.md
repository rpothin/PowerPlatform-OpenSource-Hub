# TypeScript production pipeline

This TypeScript + Octokit package is the scheduled production pipeline for generating `Data/GitHubRepositoriesDetails.json`-shaped records. PowerShell remains available as a manual rollback fallback.

## Stack decision

TypeScript + Octokit provides detail hydration, retry/throttling, schema validation, dry-run/live modes, parity comparison tooling, and tests. The earlier Rust comparison candidate did not hydrate the full PowerShell detail surface to the same production-parity level.

## Setup and validation

```powershell
cd .\Pipeline
npm ci
npm run typecheck
npm test
```

The isolated local Supabase synchronization experiment is documented in [`supabase/README.md`](../supabase/README.md). It is evaluation-only and is not part of the production scheduled pipeline.

## Curated repository overlays

Phase 3 separates machine-generated repository facts from human-owned curation:

- `Data\GitHubRepositoriesDetails.json` remains the generated/merged frontend artifact and may be updated by automation.
- `Data\GeneratedRepositories\<owner>\<repository>.json` is the per-repository generated layer. It is owned by the pipeline, replaced atomically during generation, and staged by the bot together with the merged artifact.
- `Data\CuratedRepositories\<owner>\<repository>.json` contains PR-reviewed overlays owned by humans. The daily bot workflow must read existing overlays only; it must not create, rewrite, or stage overlay files.
- Overlay paths use lowercase owner and repository path segments for filesystem stability, for example `Data\CuratedRepositories\microsoft\powerapps-samples.json` for `microsoft/PowerApps-Samples`.

Each overlay is validated with `Configuration\Schemas\GitHubRepositoryOverlay.schema.json`. Required identity fields are `repositoryId` and `fullName`: `repositoryId` is the stable GitHub repository id used for matching, while `fullName` is required readable metadata and should match the current canonical `owner/repo`. Do not invent repository ids; copy them from generated data once present or verify them from GitHub before opening a curation PR. Use `previousFullNames` only for known renames or transfers.

Allowed overlay fields are intentionally small: `previousFullNames`, `exclude`, `curationStatus`, `category`, `focusAreas`, `audiences`, `featured`, `customDescription`, `maintainerNotes`, and `health.curated`. Overlays must not override generated GitHub facts such as stars, releases, issues, topics, license, or URLs.

> ⚠️ `maintainerNotes` is copied into the committed `Data\GitHubRepositoriesDetails.json` merged artifact, so it is public and committed to the repository. Keep it limited to curation-relevant, publicly appropriate notes only; do not include confidential or private context.

Taxonomy values live in `Configuration\Taxonomy\RepositoryCategories.json`, `RepositoryFocusAreas.json`, and `RepositoryAudiences.json`. Each entry has a stable `value`, display `label`, and maintenance `description`. Request new taxonomy values in the same PR as the overlays that need them, and keep schema enums, pipeline types, and taxonomy files aligned.

Exclusions are allowed only through reviewed overlays. `exclude: true` should explain the reason in `maintainerNotes`; sentinel repositories from `Configuration\SentinelRepositories.json` must not be excluded unless the sentinel configuration is intentionally changed and reviewed in the same work. Featured status and curated health fields (`maturity`, `maintenance`, `reviewedAt`, `reviewedBy`) are human judgments and should be reviewed by maintainers before setting `curationStatus` to `reviewed`.

### Overlay authoring checklist

1. Find the matching generated record in `Data\GeneratedRepositories` or the merged artifact and copy its `repositoryId` and current `fullName`.
2. Create or update `Data\CuratedRepositories\<lowercase-owner>\<lowercase-repository>.json`.
3. Add only the allow-listed curated fields. Use `customDescription` for editorial text; never copy generated facts into the overlay.
4. Choose taxonomy values from the checked-in taxonomy files. Missing taxonomy is allowed during bootstrap, but reviewed overlays should include the best available `category`, `focusAreas`, and `audiences`.
5. If setting `featured` or `health.curated`, include enough context in the PR for maintainers to review the judgment.
6. If setting `exclude: true`, include `maintainerNotes` and confirm the repository is not listed in `Configuration\SentinelRepositories.json`.

### Taxonomy governance

Taxonomy values are stable identifiers used by overlays, filters, and badges. Labels and descriptions can be clarified, but avoid renaming a `value` once overlays use it.

| Field | Source file | Current values |
| --- | --- | --- |
| `category` | `RepositoryCategories.json` | `copilot-studio`, `power-apps`, `power-automate`, `power-pages`, `dataverse`, `power-bi`, `connectors`, `alm-devops`, `governance-admin`, `developer-tooling`, `samples-templates`, `learning-docs` |
| `focusAreas` | `RepositoryFocusAreas.json` | `agent-development`, `bot-building`, `custom-connectors`, `pcf-controls`, `canvas-apps`, `model-driven-apps`, `cloud-flows`, `desktop-flows`, `power-pages-sites`, `dataverse-modeling`, `environment-governance`, `solution-lifecycle`, `testing-quality`, `community-samples` |
| `audiences` | `RepositoryAudiences.json` | `users`, `contributors`, `maintainers`, `makers`, `developers`, `admins` |

When adding a value, update the taxonomy file, the shared schema enum in `Configuration\Schemas\GitHubRepositoryDefinitions.schema.json`, and the TypeScript taxonomy unions in `Pipeline\src\types.ts` and `Website\src\types\repository.tsx`. The schema tests verify that the files remain aligned.

Before requesting review for curation changes, run:

```powershell
cd .\Pipeline
npm run typecheck
npm test
```

## Dry-run generation (no network)

```powershell
cd .\Pipeline
npm run dry-run
```

The dry-run loads `..\Configuration\GitHubRepositoriesSearchCriteria.json`, uses deterministic in-memory repository fixtures, writes and validates per-repository files in `Output\GeneratedRepositories`, merges them with an empty dry-run overlay directory into `Output\GitHubRepositoriesDetails.json`, and writes `Output\metrics.json`.

> ℹ️ CI uses this dry-run shape to validate the merge pipeline logic, including schema validation, taxonomy validation, duplicate detection, and sentinel guards, but it does **not** validate committed overlays from `Data\CuratedRepositories` against real generated data. The dry-run merge reads `Output\CuratedRepositories` instead, because the synthetic fixture `repositoryId` values do not match real overlay identities. Real overlay `repositoryId` and `fullName` matching is validated against generated data on the first production run after an overlay is added. For non-sentinel repositories, that means a curated overlay PR can merge and then fail on the next production run if the repository is not found by the configured search criteria. Overlay validation scenarios are still covered in `Pipeline\tests\merge.test.ts`.

## Optional live mode

Live mode uses Octokit REST APIs with retry and throttling plugins. It requires `GITHUB_TOKEN` and uses bounded concurrency for repository detail hydration.

```powershell
cd .\Pipeline
$env:GITHUB_TOKEN = "<token>"
npm run generate:live
```

Useful direct CLI options:

```powershell
node dist\cli.js generate --dry-run --output .\Output\GitHubRepositoriesGenerated.json --generated-dir .\Output\GeneratedRepositories --metrics .\Output\metrics.json
node dist\cli.js merge --generated-dir .\Output\GeneratedRepositories --overlay-dir .\Output\CuratedRepositories --schema ..\Configuration\Schemas\GitHubRepositoriesDetails.schema.json --output .\Output\GitHubRepositoriesDetails.json --taxonomy-dir ..\Configuration\Taxonomy --sentinels ..\Configuration\SentinelRepositories.json
node dist\cli.js generate --live --concurrency 4 --output .\Output\GitHubRepositoriesGenerated.json --generated-dir ..\Data\GeneratedRepositories
node dist\cli.js merge --generated-dir ..\Data\GeneratedRepositories --overlay-dir ..\Data\CuratedRepositories --schema ..\Configuration\Schemas\GitHubRepositoriesDetails.schema.json --output ..\Data\GitHubRepositoriesDetails.json --taxonomy-dir ..\Configuration\Taxonomy --sentinels ..\Configuration\SentinelRepositories.json
```

Schema validation is performed with `ajv`. The array output validates against `GitHubRepositoriesDetails.schema.json`; when `--generated-dir` is provided, each per-repository file is validated against `GitHubRepositoryGenerated.schema.json`, written through a staging directory, and the generated directory is replaced so orphaned repository files are removed. The `merge` command validates generated records and curated overlays, rejects duplicate or unknown overlay identities, blocks sentinel exclusions, checks taxonomy values, applies only the approved curated fields, and writes the same frontend artifact format.

## Production workflow cutover

The `1-update-github-repositories-details` workflow now runs this TypeScript pipeline by default for scheduled and manual production generation. It writes `Data\GeneratedRepositories`, compares the generated layer with the previous generated-layer baseline so curated exclusions do not distort the count guard, merges existing PR-owned overlays from `Data\CuratedRepositories` into the configured frontend artifact, and stages only the generated directory plus the merged artifact. It validates generated records, overlays, sentinel exclusions, and the final schema before committing. Downstream README/site workflows dispatch only when the merged frontend artifact changes. Manual `workflow_dispatch` runs can select `pipeline: powershell` as a rollback fallback during the stabilization window; the PowerShell scripts remain in place.

The workflow summary lists searches that returned at least their configured limit, with the topic, limit, and returned count. Saturation is advisory: relevant repositories may be missing even when the repository-count guard passes.

> ℹ️ The PowerShell fallback updates only the committed merged artifact at `Data\GitHubRepositoriesDetails.json`. It does **not** regenerate or stage `Data\GeneratedRepositories`, so the generated layer remains stale relative to the merged artifact after a fallback run. That is expected: the next TypeScript production run re-generates `Data\GeneratedRepositories` and uses the previous TypeScript-generated directory as its baseline for the 15% delta guard. The merged artifact committed by the PowerShell fallback is therefore not output from the TypeScript `merge` command. If maintainers ever need to clear `Data\GeneratedRepositories` for a clean restart, do it manually in a reviewed PR.

Bot ownership is intentionally narrow: scheduled runs may add, update, or delete files under `Data\GeneratedRepositories` and may update `Data\GitHubRepositoriesDetails.json`. They must not stage `Data\CuratedRepositories`, taxonomy files, schemas, or sentinel configuration. Those files are reviewed in normal PRs so curation and governance changes are attributable to humans.

### Automated PR lifecycle and repository protections

The scheduled TypeScript refresh updates the stable `automation/update-github-repositories-details` pull request instead of skipping a newer candidate when an earlier refresh is still open. A refresh is eligible for native auto-merge only when all of these conditions hold:

- It was started by the daily schedule and used the TypeScript production pipeline.
- The repository-count override was not selected.
- Its complete diff is limited to `Data\GeneratedRepositories\**\*.json` records and `Data\GitHubRepositoriesDetails.json`.
- The PR validation job passes, including generated/overlay merge validation and the generated-to-merged consistency check.

Manual dispatches, PowerShell fallback runs, override runs, and mixed-path candidates use the separate stable `automation/manual-update-github-repositories-details` branch. They remain PRs for deliberate maintainer handling and never enter the automatic merge lane. If a newer candidate matches `main`, the corresponding stale open PR is closed instead of being left mergeable.

The `validate-generated-data` job in `.github\workflows\validate-generated-data.yml` runs on every pull request targeting `main`, with no path filter, so it produces a stable check for branch protection. It type-checks and tests the pipeline, validates checked-in generated records and overlays, runs an offline merge against the configured schemas/taxonomy/sentinels, verifies the merged artifact schema and sentinel presence, and checks that the scheduled TypeScript branch reproduces the merged artifact. For that scheduled branch it also rechecks the complete changed-path allowlist and the 15% generated-record-count threshold against the candidate's merge-base—the same baseline used during generation—so later edits to the stable branch cannot bypass either pre-PR guard and a subsequently advancing `main` does not silently change the comparison baseline. README lanes are limited to `README.md`, verify source provenance and current-input freshness, and re-render candidate content deterministically. Snapshot lanes validate the exact two-file path allowlist, complete source projection, provenance, age, and source freshness; they also run Website typecheck, unit tests, and build in this required job.

README generation is triggered only by its consumed inputs: the search-criteria configuration, merged repository data, and popularity snapshot. Push-triggered candidates use `automation/update-readme-with-github-repositories-details`; manual dispatches use `automation/manual-update-readme-with-github-repositories-details` and never request auto-merge. The required check rejects changes outside the three generated markers and requires the candidate to match the deterministic renderer. The top-growing section refreshes on Mondays and whenever the weekly snapshot changes, including when a snapshot PR is merged on a different weekday. Default badge colors are stable across runs so unchanged inputs do not create color-only diffs.

The popularity snapshot runs on Mondays at 13:00 UTC, after the daily 11:00 UTC refresh window, or by explicit manual dispatch; generation and PR creation are gated together. Scheduled candidates use `automation/snapshot-github-repositories-popularity-score`; manual dispatches use `automation/manual-snapshot-github-repositories-popularity-score` and never request auto-merge. Snapshot metadata records the source commit and normalized source-artifact SHA-256. Validation requires one correctly scored entry per source repository, descending score order, a timezone-aware timestamp no more than eight days old, an exact match to the source commit's details artifact, and no intervening source-data change on `main`.

The repository Actions variable `ENABLE_AUTOMATION_AUTO_MERGE` is the shared gate for all three automatic lanes: scheduled TypeScript generated-data refreshes, push-triggered README updates, and scheduled popularity snapshots. Each writer requests **native GitHub auto-merge with merge-commit mode** only for its dedicated automatic branch; manual-dispatch branches never enter that lane. Setting the variable to anything other than `true` suppresses new requests; when the writer next processes that lane, it disables any existing pending request. A variable change does not itself trigger a workflow or revoke an already successful PR check, so disable auto-merge directly on any open automatic PR that must be stopped immediately. GitHub still waits for the required `Validate generated data and automation / validate-generated-data` check and the existing `main` branch protections before merging. Keep `PAT_WORKFLOW_UPDATE` repository-scoped and limited to the branch push, pull-request, and auto-merge operations the writer jobs need; never expose its value. No GitHub setting or protection change is part of this implementation.

## Output parity comparison (no network)

The comparison command checks a baseline output against a candidate output by `fullName`, applies the sentinel repository guardrail from `..\Configuration\SentinelRepositories.json`, and writes a JSON report plus a markdown-ish console summary.

```powershell
cd .\Pipeline
npm run compare:fixtures
```

`compare:fixtures` uses deterministic local fixtures and is intended as a quick CLI smoke test.

Direct usage against a generated candidate:

```powershell
node dist\cli.js compare `
  --baseline ..\Data\GitHubRepositoriesDetails.json `
  --candidate .\Output\GitHubRepositoriesDetails.json `
  --sentinels ..\Configuration\SentinelRepositories.json `
  --report .\Output\parity-report.json
```

The initial repository-count delta threshold is 15% and can be adjusted with `--count-delta-threshold 0.15`. Missing or extra repositories, missing sentinels, invalid/non-array JSON inputs, duplicate `fullName` values, threshold breaches, and stable field differences fail the comparison. Volatile fields such as stars, watchers, open issue counts, release timestamps, and provenance timestamps are reported separately; `_workflowRunId` is treated as ignored/report-only.

## Manual validation workflow

The `backend-pipeline-manual-validation` GitHub Actions workflow is manual-only (`workflow_dispatch`) and can be used to run the TypeScript pipeline in dry-run or live mode outside the daily production schedule. By default it runs TypeScript dry-run generation with per-repository output, merges a dry-run overlay directory, compares generated and merged artifacts against `Data\GitHubRepositoriesDetails.json` when requested, uploads outputs/reports as artifacts, and does not commit generated data. Live TypeScript generation must be explicitly selected in the workflow inputs, uses `GITHUB_TOKEN` only inside the generation step, and merges the checked-in curated overlays without rewriting them.
