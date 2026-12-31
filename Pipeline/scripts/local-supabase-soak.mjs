// One local reliability soak run: scheduled Cron -> pg_net -> Edge sync against live GitHub,
// compared with the external worker. `--smoke` uses the local fixture and a separate project.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactSoakLog } from "./soak-log-redaction.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const pipelineRoot = path.resolve(scriptDirectory, "..");
const repositoryRoot = path.resolve(pipelineRoot, "..");
const experimentScript = path.join(scriptDirectory, "local-supabase-experiment.mjs");

const smoke = process.argv.includes("--smoke");
const projectId = smoke ? "pposhsoaksmoke" : "pposhsoak202612";
const portBase = smoke ? 57320 : 57300;
const journalPath = smoke
  ? path.join(tmpdir(), "pposh-soak-smoke-journal.md")
  : path.join(repositoryRoot, "supabase", "soak", "journal.md");
const logDirectory = smoke ? tmpdir() : path.join(repositoryRoot, "supabase", "soak", "logs");

const slots = [
  "2026-12-28T00:00", "2026-12-29T10:00", "2026-12-29T14:00", "2026-12-30T10:00",
  "2026-12-30T14:00", "2026-12-31T10:00", "2026-12-31T14:00"
];

const volatileKeys = new Set([
  "_generatedAt", "_workflowRunId", "forkCount", "hasGoodFirstIssues", "hasHelpWantedIssues",
  "latestRelease", "openIssuesCount", "openedGoodFirstIssues", "openedHelpWantedIssues",
  "openedToContributionsIssues", "popularityScore", "stargazerCount", "updatedAt"
]);

const secrets = [];
const redact = (text) => redactSoakLog(text, secrets);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const progress = (message) => console.error(`[soak] ${redact(message)}`);

function localStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} ${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function command(file, args, { env, cwd = repositoryRoot, timeout = 600_000, allowFailure = false } = {}) {
  const result = spawnSync(file, args, {
    cwd, env: env ?? process.env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true
  });
  if ((result.error || result.status !== 0) && !allowFailure) {
    const detail = result.error?.message ?? `${result.stderr}\n${result.stdout}`.trim().slice(-2000);
    throw new Error(redact(`${path.basename(file)} ${args.slice(0, 3).join(" ")} failed: ${detail}`));
  }
  return result;
}

async function query(workdir, sql) {
  const file = path.join(tmpdir(), `pposh-soak-${randomUUID()}.sql`);
  await writeFile(file, `${sql.trim()}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    const output = command("supabase", ["db", "query", "--file", file, "--output-format", "json", "--workdir", workdir])
      .stdout.trim();
    if (!output.startsWith("{") && !output.startsWith("[")) {
      return [];
    }
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : parsed.rows ?? [];
  } finally {
    await rm(file, { force: true });
  }
}

function experiment(workdir, args, env, options = {}) {
  return command(process.execPath, [experimentScript, ...args], {
    cwd: pipelineRoot, env: { ...env, SUPABASE_WORKDIR: workdir }, ...options
  });
}

async function readJournal() {
  return readFile(journalPath, "utf8").catch(() => "# Soak journal (smoke)\n");
}

async function chooseRunNumber() {
  const explicit = process.argv.indexOf("--run");
  if (explicit >= 0) {
    // A non-numeric label such as "1v" records an uncounted verification run.
    const value = process.argv[explicit + 1] ?? "";
    return /^\d+$/.test(value) ? Number(value) : value;
  }
  const now = Date.now() + 30 * 60_000;
  return Math.max(1, slots.filter((slot) => new Date(slot).getTime() <= now).length);
}

async function noteMissedRuns(runNumber) {
  const journal = await readJournal();
  for (let number = 1; number < runNumber; number += 1) {
    if (!new RegExp(`^### Run ${number} `, "m").test(journal)) {
      await appendFile(journalPath, `\n### Run ${number} — missed\n\nNo entry was recorded for the ${slots[number - 1].replace("T", " ")} slot.\n`);
    }
  }
}

async function writeEntry(runNumber, outcome, fields) {
  const lines = Object.entries(fields).map(([name, value]) => `- **${name}:** ${redact(value)}`.replace(/ +$/gm, ""));
  await appendFile(journalPath, `\n### Run ${runNumber} — ${localStamp()} — ${outcome}\n\n${lines.join("\n")}\n`);
}

function readUserToken() {
  const result = command("powershell", [
    "-NoProfile", "-NonInteractive", "-Command",
    "[Environment]::GetEnvironmentVariable('PPOSH_SOAK_GITHUB_TOKEN','User')"
  ], { allowFailure: true });
  return result.stdout.trim();
}

function ensureDocker() {
  const running = () => command("docker", ["info", "--format", "{{.ServerVersion}}"], { allowFailure: true, timeout: 60_000 }).status === 0;
  if (running()) {
    return;
  }
  progress("Docker is not running; starting Docker Desktop.");
  command("docker", ["desktop", "start", "--timeout", "180"], { allowFailure: true, timeout: 200_000 });
  if (!running()) {
    throw new Error("Docker is not available.");
  }
}

function projectVolumes() {
  return command("docker", ["volume", "ls", "-q", "--filter", `label=com.supabase.cli.project=${projectId}`])
    .stdout.split(/\r?\n/).filter(Boolean);
}

async function prepareWorkdir(liveGitHub) {
  const workdir = await mkdtemp(path.join(tmpdir(), "pposh-soak-"));
  const source = path.join(repositoryRoot, "supabase");
  const target = path.join(workdir, "supabase");
  await mkdir(target, { recursive: true });
  for (const name of ["migrations", "functions"]) {
    await cp(path.join(source, name), path.join(target, name), { recursive: true });
  }
  await copyFile(path.join(source, "supabase.lock"), path.join(target, "supabase.lock"));
  await writeFile(path.join(target, "seed.sql"), "");
  await cp(path.join(pipelineRoot, "dist"), path.join(workdir, "Pipeline", "dist"), { recursive: true });
  await cp(path.join(repositoryRoot, "Configuration", "Schemas"), path.join(workdir, "Configuration", "Schemas"), { recursive: true });

  let config = await readFile(path.join(source, "config.jsonc"), "utf8");
  config = config.replace('"project_id": "pposh-local-sync-experiment"', `"project_id": "${projectId}"`)
    .replace(/\b554(3\d)\b/g, (_match, suffix) => String(portBase + Number(suffix) - 30));
  if (liveGitHub) {
    config = config.replace(/^\s*"GITHUB_API_BASE_URL": "env\(GITHUB_API_BASE_URL\)",\r?\n/m, "");
  }
  if (!config.includes(`"${projectId}"`)) {
    throw new Error("Could not assign the soak project ID in the temporary config.");
  }
  await writeFile(path.join(target, "config.jsonc"), config);
  command("supabase", ["config", "convert", "--to", "toml", "--workdir", workdir]);
  await rm(path.join(target, "config.jsonc"), { force: true });
  await rm(path.join(target, "config.jsonc.bak"), { force: true });
  return workdir;
}

async function startFixture() {
  const port = 40000 + Math.floor(Math.random() * 5000);
  const token = randomBytes(16).toString("hex");
  const child = spawn(process.execPath, [path.join(pipelineRoot, "tests", "fixtures", "local-github-api-fixture.mjs")], {
    env: { ...process.env, FIXTURE_PORT: String(port), FIXTURE_TOKEN: token }, stdio: ["ignore", "pipe", "inherit"]
  });
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("exit", () => reject(new Error("Fixture server exited before it was ready.")));
  });
  return { child, port, token };
}

async function rateLimits(token) {
  if (smoke) {
    return "n/a (fixture)";
  }
  try {
    const response = await fetch("https://api.github.com/rate_limit", {
      headers: { authorization: `Bearer ${token}`, "user-agent": "pposh-soak" }
    });
    if (!response.ok) {
      return `unavailable (HTTP ${response.status})`;
    }
    const { resources } = await response.json();
    return `core ${resources.core.remaining}, search ${resources.search.remaining}, graphql ${resources.graphql.remaining}`;
  } catch (error) {
    return `unavailable (${error.message})`;
  }
}

async function waitForIdle(apiPort, secret) {
  const deadline = Date.now() + 180_000;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/functions/v1/local-sync`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-pposh-scheduler-secret": secret },
        body: "{}"
      });
      const body = await response.text();
      if (response.ok && body.includes('"idle"')) {
        return;
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(3000);
  }
  throw new Error(`Edge function did not become ready (${last}).`);
}

const digestSql = `select count(*)::int as records,
  count(distinct source_run_id)::int as sources,
  min(source_run_id::text) as source,
  md5(coalesce(string_agg(repository_id || ':' || record::text, E'\\n' order by repository_id), '')) as md5
  from experiment.catalog_last_good`;
const lastGood = async (workdir) => (await query(workdir, digestSql))[0];

const runRow = async (workdir, runId) => (await query(workdir, `
  select status, attempts, failure, metrics,
    extract(epoch from completed_at - started_at)::int as seconds,
    (select count(*)::int from experiment.sync_run_records r where r.run_id = s.run_id) as records
  from experiment.sync_runs s where run_id = '${runId}'`))[0];

function regressed(run, runId, before, after) {
  if (run?.status === "succeeded") {
    return after.records !== run.records || after.sources !== 1 || after.source !== runId;
  }
  return after.md5 !== before.md5;
}

async function runSync({ workdir, env, secret, runNumber }) {
  const apiPort = portBase + 1;
  const anomalies = [];

  if (Number((await query(workdir, "select count(*)::int as n from experiment.settings"))[0].n) === 0) {
    experiment(workdir, ["import"], env);
    if (runNumber > 1 && !smoke) {
      anomalies.push("Baseline was imported again: the soak database had no history.");
    }
  }
  if (smoke) {
    command("supabase", ["db", "query", "--file", path.join(repositoryRoot, "supabase", "tests", "local_sync_acceptance.sql"), "--workdir", workdir]);
    progress("SQL acceptance fixture passed.");
    const advisors = command("supabase", ["db", "advisors", "--type", "all", "--level", "warn", "--workdir", workdir], { allowFailure: true });
    progress(`Advisors (warn+), exit ${advisors.status}: ${`${advisors.stdout}${advisors.stderr}`.trim().slice(-1500)}`);
  }

  const leftovers = await query(workdir, "select run_id, mode from experiment.sync_runs where status = 'running'");
  for (const leftover of leftovers) {
    anomalies.push(`Closed abandoned ${leftover.mode} run ${leftover.run_id} from an earlier invocation.`);
    await query(workdir, `select public.experiment_fail_run('${leftover.run_id}', 'soak: abandoned by earlier run')`);
  }

  experiment(workdir, ["set-scheduler-secret"], env);
  await waitForIdle(apiPort, secret);
  const known = new Set((await query(workdir, "select run_id from experiment.sync_runs where mode = 'edge'")).map((r) => r.run_id));
  const beforeEdge = await lastGood(workdir);
  const quotaBefore = await rateLimits(env.GITHUB_TOKEN);

  const armedAt = (await query(workdir, "select now()::text as now"))[0].now;
  experiment(workdir, ["schedule-edge"], env);
  experiment(workdir, ["arm-edge"], env);
  progress("Edge run armed; waiting for the scheduled sync.");

  let edgeId;
  let edge;
  const deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    await sleep(15_000);
    if (!edgeId) {
      edgeId = (await query(workdir, "select run_id from experiment.sync_runs where mode = 'edge'"))
        .map((r) => r.run_id).find((id) => !known.has(id));
    }
    if (edgeId) {
      edge = await runRow(workdir, edgeId);
      if (edge.status !== "running") {
        break;
      }
    }
  }

  let finalHttp = "not observed";
  if (edgeId && edge?.status !== "running") {
    for (let attempt = 0; attempt < 10 && finalHttp === "not observed"; attempt += 1) {
      const [response] = await query(workdir, `select status_code from net._http_response
        where content like '%${edgeId}%' and content like '%"result"%' order by id desc limit 1`);
      if (response) {
        finalHttp = String(response.status_code);
      } else {
        await sleep(3000);
      }
    }
  }
  const responses = await query(workdir, `select coalesce(status_code::text, 'error: ' || left(error_msg, 80)) as status,
    count(*)::int as n from net._http_response where created >= '${armedAt}' group by 1 order by 1`);
  experiment(workdir, ["unschedule-edge"], env);

  if (!edgeId) {
    anomalies.push("No Edge run was created by the scheduled job.");
  } else if (edge.status === "running") {
    anomalies.push(`Edge run did not finish within 20 minutes (attempts ${edge.attempts}).`);
  }
  if (edge?.failure) {
    anomalies.push(`Edge failure: ${edge.failure}`);
  }
  const afterEdge = await lastGood(workdir);
  const edgeRegressed = regressed(edge, edgeId, beforeEdge, afterEdge);

  progress("Running the external reference worker.");
  const external = experiment(workdir, ["external", `soak-run-${runNumber}`], env, { allowFailure: true, timeout: 900_000 });
  const externalId = `${external.stderr}`.match(/"event":"run_started","runId":"([0-9a-f-]{36})"/)?.[1];
  const reference = externalId ? await runRow(workdir, externalId) : undefined;
  if (!reference || reference.status !== "succeeded") {
    anomalies.push(`External failure: ${reference?.failure ?? (external.stderr.trim().slice(-600) || "no run recorded")}`);
  }
  const afterExternal = await lastGood(workdir);
  const externalRegressed = regressed(reference, externalId, afterEdge, afterExternal);

  let comparison;
  let differences = "not comparable (a run did not succeed)";
  if (edge?.status === "succeeded" && reference?.status === "succeeded") {
    const [row] = await query(workdir, `select public.experiment_compare_runs('${externalId}', '${edgeId}') as report`);
    comparison = typeof row.report === "string" ? JSON.parse(row.report) : row.report;
    differences = `missing ${comparison.missing.length}, extra ${comparison.extra.length}, stable-field differences ${comparison.stableDifferences.length}`;
    for (const [label, names] of [["Missing", comparison.missing], ["Extra", comparison.extra]]) {
      if (names.length > 0) {
        anomalies.push(`${label} in Edge: ${names.slice(0, 10).join(", ")}`);
      }
    }
    for (const name of comparison.stableDifferences.slice(0, 10)) {
      const safeName = name.replaceAll("'", "''");
      const [pair] = await query(workdir, `select
        (select record from experiment.sync_run_records where run_id = '${externalId}' and full_name = '${safeName}') as a,
        (select record from experiment.sync_run_records where run_id = '${edgeId}' and full_name = '${safeName}') as b`);
      const [a, b] = [pair.a, pair.b].map((value) => (typeof value === "string" ? JSON.parse(value) : value));
      delete a.watchers?.totalCount;
      delete b.watchers?.totalCount;
      const fields = Object.keys({ ...a, ...b })
        .filter((key) => !volatileKeys.has(key) && JSON.stringify(a[key]) !== JSON.stringify(b[key]));
      anomalies.push(`${name} differs in: ${fields.join(", ") || "key order only"}`);
    }
  }

  const edgeLogs = command("docker", ["logs", `supabase_edge_runtime_${projectId}`], { allowFailure: true });
  for (const [worker, text] of [["Edge", `${edgeLogs.stdout}\n${edgeLogs.stderr}`], ["External", external.stderr]]) {
    for (const [line] of text.matchAll(/\{"ts"[^\r\n]*"event":"graphql_rest_fallback"[^\r\n]*\}/g)) {
      const entry = JSON.parse(line);
      anomalies.push(`${worker} REST fallback (${entry.reason}, batch ${entry.batchIndex}, ${entry.repositories.length} repositories): `
        + `${entry.status ?? ""} ${entry.error ?? "no error"}`);
    }
  }

  if (reference?.metrics?.patPolicyFailures > 0) {
    anomalies.push(`Skipped by organization token policy (external worker): ${reference.metrics.patPolicyFailureNames.join(", ")}`);
  }

  const health = await query(workdir, "select * from experiment.sync_health order by mode");
  const stuck = health.reduce((sum, row) => sum + Number(row.stuck_runs) + Number(row.running_runs), 0);
  const matches = comparison !== undefined && comparison.missing.length + comparison.extra.length + comparison.stableDifferences.length === 0;
  const safe = edge !== undefined && edge.status !== "running" && !edgeRegressed && !externalRegressed && stuck === 0;

  let outcome = "fail";
  if (safe && edge.status === "succeeded" && finalHttp === "200" && matches) {
    outcome = "pass";
  } else if (safe && edge.status === "failed" && (reference === undefined || reference.status !== "running")) {
    outcome = "pass (failed safely)";
  }

  const describe = (run) => (run
    ? `${run.status}, ${run.records} records, ${run.seconds ?? "?"} s, ${run.attempts} attempts, ${run.metrics?.detailFailures ?? "?"} detail failures`
    : "no run");
  return {
    outcome,
    fields: {
      "Run IDs": `edge \`${edgeId ?? "none"}\`, external \`${externalId ?? "none"}\``,
      "Edge (Cron → pg_net)": describe(edge),
      "External reference": describe(reference),
      "pg_net": `final HTTP ${finalHttp}; all responses ${responses.map((r) => `${r.status}×${r.n}`).join(", ") || "none"}`,
      "Differences": differences,
      "Last-good": `${afterExternal.records} records; regressed: ${edgeRegressed || externalRegressed ? "YES" : "no"}; stuck or running runs: ${stuck}`,
      "GitHub rate limit remaining": `${quotaBefore} → ${await rateLimits(env.GITHUB_TOKEN)}`,
      "Anomalies and causes": anomalies.length === 0 ? "none" : anomalies.map((a) => `\n  - ${a.replace(/\s+/g, " ")}`).join(""),
      "Sync health": health.map((row) => {
        const trend = typeof row.record_count_trend === "string" ? JSON.parse(row.record_count_trend) : row.record_count_trend;
        return `\n  - ${row.mode}: ${row.succeeded_runs}/${row.total_runs} succeeded, ${row.failed_runs_7d} failed (7d), `
          + `${row.stuck_runs} stuck, ${row.expired_lease_runs} expired leases, last success ${row.last_success_records ?? "n/a"} records `
          + `(delta ${row.success_record_delta ?? "n/a"}), avg ${row.avg_success_duration_seconds ?? "n/a"} s, `
          + `trend ${trend?.map((t) => t.records).join(" → ") || "n/a"}`;
      }).join("")
    }
  };
}

async function main() {
  const runNumber = await chooseRunNumber();
  if (!smoke) {
    await noteMissedRuns(runNumber);
  }
  const slot = slots[runNumber - 1]?.replace("T", " ") ?? "unscheduled";
  const slotLabel = runNumber === 1 ? "2026-12-28 (tonight)" : slot;

  let token = smoke ? "" : readUserToken();
  let fixture;
  if (!smoke && !token) {
    await writeEntry(runNumber, "blocked: token missing", {
      "Scheduled slot": slotLabel,
      "Anomalies and causes": "The user-level environment variable `PPOSH_SOAK_GITHUB_TOKEN` is not set. No stack was started and no sync ran.",
      "Edge runtime log": "not captured; stack was not started"
    });
    progress("blocked: token missing");
    process.exitCode = 2;
    return;
  }

  let workdir;
  let stackStarted = false;
  let env;
  let result;
  let edgeLog = "not captured; stack was not started";
  const cleanup = [];
  try {
    if (smoke) {
      fixture = await startFixture();
      token = fixture.token;
    }
    const secret = randomBytes(32).toString("hex");
    secrets.push(token, secret);
    env = { ...process.env, GITHUB_TOKEN: token, PPOSH_SCHEDULER_SECRET: secret };
    delete env.PPOSH_SOAK_GITHUB_TOKEN;
    delete env.GITHUB_API_BASE_URL;
    if (smoke) {
      env.GITHUB_API_BASE_URL = `http://host.docker.internal:${fixture.port}`;
    }

    ensureDocker();
    const hadHistory = projectVolumes().length > 0;
    workdir = await prepareWorkdir(!smoke);
    progress(`Starting isolated stack ${projectId} (${hadHistory ? "existing" : "new"} volumes).`);
    stackStarted = true;
    command("supabase", [
      "start", "-x", "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,logflare,vector,supavisor",
      "--workdir", workdir
    ], { env, timeout: 900_000 });
    if (!projectVolumes().includes(`supabase_db_${projectId}`)) {
      throw new Error("The database volume does not carry the soak project label; refusing to migrate.");
    }
    command("supabase", ["migration", "up", "--workdir", workdir], { env });
    if (smoke) {
      env.GITHUB_API_BASE_URL = `http://127.0.0.1:${fixture.port}`;
    }
    result = await runSync({ workdir, env, secret, runNumber });
  } catch (error) {
    result = {
      outcome: "blocked: run could not complete",
      fields: { "Anomalies and causes": error.message.replace(/\s+/g, " ").slice(0, 1500) }
    };
  } finally {
    if (stackStarted) {
      for (const action of ["unschedule-edge", "clear-scheduler-secret"]) {
        const done = experiment(workdir, [action], env, { allowFailure: true });
        if (done.status !== 0) {
          cleanup.push(`${action} failed`);
        }
      }
      try {
        edgeLog = await saveEdgeLog(runNumber);
      } catch {
        edgeLog = "capture failed; runtime log unavailable";
        progress("Edge runtime log capture failed.");
      }
      if (command("supabase", ["stop", "--workdir", workdir], { env, allowFailure: true }).status !== 0) {
        cleanup.push("supabase stop failed");
      }
    }
    if (fixture) {
      fixture.child.kill();
    }
    if (workdir) {
      await rm(workdir, { recursive: true, force: true }).catch(() => cleanup.push("temporary workdir not removed"));
    }
  }

  await writeEntry(runNumber, result.outcome, {
    "Scheduled slot": slotLabel,
    ...result.fields,
    "Edge runtime log": edgeLog,
    "Cleanup": cleanup.length !== 0 ? cleanup.join("; ") : stackStarted
      ? "cron unscheduled, Vault secret cleared, stack stopped (volumes kept); Docker Desktop left running"
      : "soak stack was not started; cron and Vault were not changed by this attempt; Docker Desktop left as-is"
  });
  progress(`Run ${runNumber}: ${result.outcome}. Journal: ${journalPath}`);
  process.exitCode = result.outcome.startsWith("pass") && cleanup.length === 0 ? 0 : 1;
}

async function saveEdgeLog(runNumber) {
  const logs = command("docker", ["logs", `supabase_edge_runtime_${projectId}`], { allowFailure: true });
  if (logs.error || logs.status !== 0) {
    throw new Error("Unable to capture complete Edge Runtime logs.");
  }
  await mkdir(logDirectory, { recursive: true });
  const file = path.join(logDirectory, `pposh-soak-run-${runNumber}-edge.log`);
  await writeFile(file, redact(`${logs.stdout ?? ""}\n${logs.stderr ?? ""}`), { mode: 0o600 });
  return smoke ? file : path.relative(repositoryRoot, file);
}

main().catch((error) => {
  console.error(redact(error.message));
  process.exitCode = 1;
});
