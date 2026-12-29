import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { generateRepositoryDetails } from "../dist/generator.js";
import { createGitHubClient } from "../dist/githubClient.js";
import { loadSearchCriteria } from "../dist/config.js";
import { mergeRepositoryDetails } from "../dist/merge.js";
import { OctokitRepositoryProvider } from "../dist/providers.js";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "../..");
const supabaseWorkdir = process.env.SUPABASE_WORKDIR ?? repositoryRoot;
const scratchDirectory = path.join(repositoryRoot, "supabase", ".temp", "sync-experiment");
const generatedDirectory = path.join(repositoryRoot, "Data", "GeneratedRepositories");
const curatedDirectory = path.join(repositoryRoot, "Data", "CuratedRepositories");
const mergedPath = path.join(repositoryRoot, "Data", "GitHubRepositoriesDetails.json");
const criteriaPath = path.join(repositoryRoot, "Configuration", "GitHubRepositoriesSearchCriteria.json");
const sentinelPath = path.join(repositoryRoot, "Configuration", "SentinelRepositories.json");
const schemaPath = path.join(repositoryRoot, "Configuration", "Schemas", "GitHubRepositoriesDetails.schema.json");
const taxonomyDirectory = path.join(repositoryRoot, "Configuration", "Taxonomy");

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sqlJson(value) {
  return `${sqlString(JSON.stringify(value))}::jsonb`;
}

function runSupabaseQuery(sql, secretsToRedact = []) {
  return (async () => {
    const sqlPath = path.join(tmpdir(), `pposh-supabase-experiment-${process.pid}-${randomUUID()}.sql`);
    await writeFile(sqlPath, `${sql.trim()}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      const result = spawnSync("supabase", ["db", "query", "--file", sqlPath, "--workdir", supabaseWorkdir], {
        cwd: repositoryRoot,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      });
      if (result.error) {
        throw new Error(`Could not run the Supabase CLI: ${result.error.message}`);
      }
      if (result.status !== 0) {
        const detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
        const redactedDetail = secretsToRedact.reduce(
          (value, secret) => value.replaceAll(secret, "[redacted]"),
          detail
        );
        throw new Error(`Local Supabase SQL failed${redactedDetail ? `: ${redactedDetail.slice(-3000)}` : "."}`);
      }
      return result.stdout.trim();
    } finally {
      await rm(sqlPath, { force: true });
    }
  })();
}

async function setSchedulerSecret() {
  const secret = process.env.PPOSH_SCHEDULER_SECRET;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error("Set PPOSH_SCHEDULER_SECRET to a 32-byte hexadecimal value in the local process environment.");
  }
  const sql = `
    do $scheduler_secret$
    begin
      delete from vault.secrets where name = 'pposh_local_sync_scheduler';
      perform vault.create_secret(
        ${sqlString(secret)},
        'pposh_local_sync_scheduler',
        'Local-only scheduler credential for the local-sync Edge function'
      );
    end
    $scheduler_secret$;
  `;
  try {
    await runSupabaseQuery(sql, [secret]);
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(error.message.replaceAll(secret, "[redacted]"));
    }
    throw error;
  }
}

async function clearSchedulerSecret() {
  await runSupabaseQuery("delete from vault.secrets where name = 'pposh_local_sync_scheduler';");
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function readRecordFiles(directory) {
  const records = [];
  async function visit(currentDirectory) {
    const entries = await readdir(currentDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        const parsed = await readJson(entryPath);
        records.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      }
    }
  }
  await visit(directory);
  return records;
}

function requireIdentity(record, source) {
  if (record?.repositoryId === undefined || typeof record.fullName !== "string" || !record.fullName) {
    throw new Error(`${source} contains a record without repositoryId and fullName.`);
  }
  return { repositoryId: String(record.repositoryId), fullName: record.fullName };
}

function makeInsert(table, rows, columns, valuesForRow) {
  if (rows.length === 0) {
    return "";
  }
  const values = rows.map((row) => `(${valuesForRow(row).join(", ")})`).join(",\n");
  return `insert into ${table} (${columns.join(", ")}) values\n${values};`;
}

function assertUnique(records, source) {
  const ids = new Set();
  const names = new Set();
  for (const record of records) {
    const identity = requireIdentity(record, source);
    if (ids.has(identity.repositoryId) || names.has(identity.fullName)) {
      throw new Error(`${source} contains a duplicate repository identity: ${identity.fullName}.`);
    }
    ids.add(identity.repositoryId);
    names.add(identity.fullName);
  }
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
  }
  return value;
}

function getLocalGitHubApiBaseUrl() {
  const value = process.env.GITHUB_API_BASE_URL;
  if (value === undefined) {
    return undefined;
  }
  let target;
  try {
    target = new URL(value);
  } catch {
    throw new Error("GITHUB_API_BASE_URL must be a local HTTP fixture URL.");
  }
  if (
    target.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "host.docker.internal"].includes(target.hostname) ||
    target.username !== "" ||
    target.password !== "" ||
    target.pathname !== "/"
  ) {
    throw new Error("GITHUB_API_BASE_URL is restricted to local HTTP fixture hosts.");
  }
  return target.origin;
}

async function importCatalog() {
  const [generated, overlays, merged, sentinelConfig, mergedRaw, gitRevision] = await Promise.all([
    readRecordFiles(generatedDirectory),
    readRecordFiles(curatedDirectory),
    readJson(mergedPath),
    readJson(sentinelPath),
    readFile(mergedPath),
    Promise.resolve(spawnSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }))
  ]);
  const criteria = await loadSearchCriteria(criteriaPath);
  if (!Array.isArray(merged) || !Array.isArray(sentinelConfig.repositories)) {
    throw new Error("Expected generated, merged, criteria, and sentinel JSON catalogs.");
  }
  assertUnique(generated, "Generated catalog");
  assertUnique(overlays, "Curated overlays");
  assertUnique(merged, "Merged catalog");

  const generatedIds = new Set(generated.map((record) => String(record.repositoryId)));
  const generatedNames = new Set(generated.map((record) => record.fullName));
  for (const record of merged) {
    if (!generatedIds.has(String(record.repositoryId))) {
      throw new Error(`Merged catalog record '${record.fullName}' has no generated source record.`);
    }
  }
  const sentinels = sentinelConfig.repositories.map((repository) => repository.fullName);
  const missingBaselineSentinels = sentinels.filter((name) => !generatedNames.has(name));
  if (missingBaselineSentinels.length > 0) {
    throw new Error(`Generated baseline is missing sentinels: ${missingBaselineSentinels.join(", ")}`);
  }
  if (gitRevision.status !== 0) {
    throw new Error("Could not identify the repository revision for the import manifest.");
  }

  await mkdir(scratchDirectory, { recursive: true });
  const mergedCheckPath = path.join(scratchDirectory, "merged-catalog-check.json");
  let mergeResult;
  try {
    mergeResult = await mergeRepositoryDetails({
      generatedDirPath: generatedDirectory,
      overlayDirPath: curatedDirectory,
      schemaPath,
      outputPath: mergedCheckPath,
      taxonomyDirPath: taxonomyDirectory,
      sentinelsPath: sentinelPath
    });
  } finally {
    await rm(mergedCheckPath, { force: true });
  }
  const actualById = new Map(merged.map((record) => [String(record.repositoryId), record]));
  const expectedById = new Map(mergeResult.records.map((record) => [String(record.repositoryId), record]));
  const mappingDifferences = [...new Set([...actualById.keys(), ...expectedById.keys()])]
    .filter((repositoryId) => JSON.stringify(canonicalJson(actualById.get(repositoryId))) !==
      JSON.stringify(canonicalJson(expectedById.get(repositoryId))));

  const generatedHash = createHash("sha256").update(JSON.stringify(generated)).digest("hex");
  const mergedHash = createHash("sha256").update(mergedRaw).digest("hex");
  const statements = [
    "delete from experiment.sync_runs;",
    "delete from experiment.catalog_last_good;",
    "delete from experiment.curated_overlays;",
    "delete from experiment.merged_catalog_baseline;",
    "delete from experiment.settings;"
  ];

  for (let offset = 0; offset < generated.length; offset += 75) {
    statements.push(makeInsert(
      "experiment.catalog_last_good",
      generated.slice(offset, offset + 75),
      ["repository_id", "full_name", "record"],
      (record) => [sqlString(record.repositoryId), sqlString(record.fullName), sqlJson(record)]
    ));
  }
  for (let offset = 0; offset < overlays.length; offset += 75) {
    statements.push(makeInsert(
      "experiment.curated_overlays",
      overlays.slice(offset, offset + 75),
      ["repository_id", "full_name", "overlay"],
      (record) => [sqlString(record.repositoryId), sqlString(record.fullName), sqlJson(record)]
    ));
  }
  for (let offset = 0; offset < merged.length; offset += 75) {
    statements.push(makeInsert(
      "experiment.merged_catalog_baseline",
      merged.slice(offset, offset + 75),
      ["repository_id", "full_name", "record"],
      (record) => [sqlString(record.repositoryId), sqlString(record.fullName), sqlJson(record)]
    ));
  }
  statements.push(makeInsert(
    "experiment.settings",
    [{
      criteria,
      sentinels,
      baselineCount: generated.length,
      revision: gitRevision.stdout.trim(),
      generatedHash,
      mergedHash,
      mappingMatches: mappingDifferences.length === 0,
      mappingDifferences: mappingDifferences.length,
      matchedOverlays: mergeResult.metrics.matchedOverlays,
      excludedRepositories: mergeResult.metrics.excludedRepositories
    }],
    [
      "singleton", "search_criteria", "sentinel_full_names", "baseline_count",
      "baseline_revision", "generated_sha256", "merged_sha256", "merged_mapping_matches",
      "merged_mapping_differences", "matched_overlays", "excluded_repositories"
    ],
    (settings) => [
      "true",
      sqlJson(settings.criteria),
      sqlJson(settings.sentinels),
      String(settings.baselineCount),
      sqlString(settings.revision),
      sqlString(settings.generatedHash),
      sqlString(settings.mergedHash),
      String(settings.mappingMatches),
      String(settings.mappingDifferences),
      String(settings.matchedOverlays),
      String(settings.excludedRepositories)
    ]
  ));
  await runSupabaseQuery(`do $experiment_import$ begin\n${statements.filter(Boolean).join("\n\n")}\nend $experiment_import$;`);
  console.log(JSON.stringify({
    importedGenerated: generated.length,
    importedMerged: merged.length,
    importedOverlays: overlays.length,
    sentinelCount: sentinels.length,
    mergedMappingMatches: mappingDifferences.length === 0,
    mergedMappingDifferences: mappingDifferences.length,
    matchedOverlays: mergeResult.metrics.matchedOverlays,
    excludedRepositories: mergeResult.metrics.excludedRepositories,
    mappingWarnings: mergeResult.metrics.warnings,
    sourceRevision: gitRevision.stdout.trim(),
    generatedSha256: generatedHash,
    mergedSha256: mergedHash
  }, null, 2));
}

async function runExternalWorker() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error("Set GITHUB_TOKEN in this process environment before running the live external worker.");
  }
  const runId = randomUUID();
  const comparisonId = process.argv[3] ?? "local-parity";
  const outputPath = path.join(scratchDirectory, `external-${runId}.json`);
  const metricsPath = path.join(scratchDirectory, `external-${runId}-metrics.json`);
  await mkdir(scratchDirectory, { recursive: true });
  const redactToken = (message) => message.replaceAll(token, "[redacted]").slice(0, 1500);
  // stderr keeps the stdout result parseable.
  const log = (event, fields = {}) => console.error(JSON.stringify(
    { ts: new Date().toISOString(), source: "external", event, runId, ...fields }
  ));
  try {
    const startSql = `do $external_start$ begin
      insert into experiment.sync_runs (run_id, mode, comparison_id, status, phase, criteria)
      select ${sqlString(runId)}::uuid, 'external', ${sqlString(comparisonId)}, 'running', 'search', search_criteria
      from experiment.settings where singleton = true;
      if not found then
        raise exception 'Import the baseline catalog before starting the external worker';
      end if;
    end $external_start$;`;
    await runSupabaseQuery(startSql);
    log("run_started", { comparisonId });

    const result = await generateRepositoryDetails({
      configPath: criteriaPath,
      outputPath,
      schemaPath,
      provider: new OctokitRepositoryProvider(createGitHubClient(token, getLocalGitHubApiBaseUrl())),
      metricsPath,
      workflowRunId: comparisonId
    });
    assertUnique(result.records, "External worker candidate");
    log("candidate_generated", { records: result.records.length, detailFailures: result.metrics.detailFailures });

    for (let offset = 0; offset < result.records.length; offset += 50) {
      const batch = result.records.slice(offset, offset + 50);
      const insert = makeInsert(
        "experiment.sync_run_records",
        batch,
        ["run_id", "repository_id", "full_name", "record"],
        (record) => [
          sqlString(runId) + "::uuid",
          sqlString(record.repositoryId),
          sqlString(record.fullName),
          sqlJson(record)
        ]
      );
      await runSupabaseQuery(insert);
    }
    await runSupabaseQuery(`
      update experiment.sync_runs set phase = 'finalize',
        metrics = ${sqlJson(result.metrics)}
      where run_id = ${sqlString(runId)}::uuid and status = 'running';`);
    const outcome = await runSupabaseQuery(`select public.experiment_finalize_run(${sqlString(runId)}::uuid);`);
    log("run_finalized", { records: result.records.length });
    console.log(JSON.stringify({ runId, comparisonId, recordCount: result.records.length, outcome }, null, 2));
  } catch (error) {
    log("run_failed", { error: redactToken(error instanceof Error ? error.message : String(error)) });
    await runSupabaseQuery(`
      update experiment.sync_runs set status = 'failed', phase = 'complete',
        completed_at = now(), failure = ${sqlString(error instanceof Error ? error.message : String(error))}
      where run_id = ${sqlString(runId)}::uuid and status = 'running';`).catch(() => undefined);
    throw error;
  } finally {
    await rm(outputPath, { force: true });
    await rm(metricsPath, { force: true });
  }
}

async function main() {
  const action = process.argv[2];
  if (action === "import") {
    await importCatalog();
  } else if (action === "external") {
    await runExternalWorker();
  } else if (action === "schedule-edge") {
    console.log(await runSupabaseQuery("select public.experiment_schedule_local_edge();"));
  } else if (action === "arm-edge") {
    console.log(await runSupabaseQuery("select public.experiment_arm_local_edge();"));
  } else if (action === "unschedule-edge") {
    console.log(await runSupabaseQuery("select public.experiment_unschedule_local_edge();"));
  } else if (action === "set-scheduler-secret") {
    await setSchedulerSecret();
    console.log("Stored the local scheduler secret in Supabase Vault.");
  } else if (action === "clear-scheduler-secret") {
    await clearSchedulerSecret();
    console.log("Removed the local scheduler secret from Supabase Vault.");
  } else if (action === "compare") {
    const reference = process.argv[3];
    const candidate = process.argv[4];
    if (!reference || !candidate) {
      throw new Error("Provide the reference and candidate run UUIDs after the compare command.");
    }
    console.log(await runSupabaseQuery(
      `select public.experiment_compare_runs(${sqlString(reference)}::uuid, ${sqlString(candidate)}::uuid);`
    ));
  } else {
    throw new Error("Use one of: import, external, schedule-edge, arm-edge, unschedule-edge, set-scheduler-secret, clear-scheduler-secret, compare.");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Local Supabase experiment failed.");
  process.exitCode = 1;
});
