import { createGitHubClient } from "../../../Pipeline/dist/githubClient.js";
import { deduplicateByFullName, isRecentlyUpdated, normalizeRepositoryRecord, sortByPopularity } from "../../../Pipeline/dist/normalization.js";
import { OctokitRepositoryProvider } from "../../../Pipeline/dist/providers.js";
import { createSchemaValidatorFromSchemas } from "../../../Pipeline/dist/schema-validation.js";
import { isMissingAliasError, isPatPolicyError } from "../../../Pipeline/dist/types.js";
import { constantTimeSecretEqual } from "../../../Pipeline/dist/scheduler-secret.js";
import generatedSchema from "../../../Configuration/Schemas/GitHubRepositoriesDetails.schema.json" with { type: "json" };
import definitionsSchema from "../../../Configuration/Schemas/GitHubRepositoryDefinitions.schema.json" with { type: "json" };
import type { CandidateProvider, RepositoryRecord, SearchRepository } from "../../../Pipeline/dist/types.js";

type WorkItem = {
  run_id: string;
  phase: "search" | "hydrate" | "finalize";
  criterion_index: number;
  started_at: string;
  criteria: Array<{ topic: string; searchLimit: number; minStars?: number }>;
};

const apiUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const githubToken = Deno.env.get("GITHUB_TOKEN");
const githubApiBaseUrl = Deno.env.get("GITHUB_API_BASE_URL");
const schedulerSecret = Deno.env.get("PPOSH_SCHEDULER_SECRET");

if (!apiUrl || !serviceRoleKey || !schedulerSecret) {
  throw new Error("Supabase local function environment is missing its API URL, service key, or scheduler secret.");
}
if (!githubToken) {
  throw new Error("Set GITHUB_TOKEN in the local function process environment before arming an Edge run.");
}
if (!/^[a-f0-9]{64}$/i.test(schedulerSecret)) {
  throw new Error("PPOSH_SCHEDULER_SECRET must be a 32-byte hexadecimal value.");
}

function redact(message: string): string {
  return [serviceRoleKey, githubToken, schedulerSecret].reduce<string>(
    (value, secret) => (secret ? value.replaceAll(secret, "[redacted]") : value),
    message
  ).slice(0, 1500);
}

function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), source: "edge", event, ...fields }));
}

function getLocalGitHubApiBaseUrl(): string | undefined {
  if (!githubApiBaseUrl) {
    return undefined;
  }
  const target = new URL(githubApiBaseUrl);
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

const provider: CandidateProvider = new OctokitRepositoryProvider(
  createGitHubClient(githubToken, getLocalGitHubApiBaseUrl())
);
const validateRecords = createSchemaValidatorFromSchemas(generatedSchema, definitionsSchema, "GitHubRepositoriesDetails.schema.json");

async function isValidUserJwt(request: Request): Promise<boolean> {
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
    return false;
  }
  const response = await fetch(`${apiUrl}/auth/v1/user`, {
    headers: {
      apikey: serviceRoleKey,
      authorization
    }
  });
  return response.ok;
}

function rpc(name: string, args?: Record<string, unknown>): Promise<void>;
function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T>;
async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T | void> {
  const response = await fetch(`${apiUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(args)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1500);
    throw new Error(`Local database RPC '${name}' failed (${response.status}): ${detail}`);
  }
  if (response.status === 204) {
    return;
  }
  const body = await response.text();
  if (!body) {
    throw new Error(`Local database RPC '${name}' returned an empty response (${response.status}).`);
  }
  return JSON.parse(body) as T;
}

async function stepSearch(item: WorkItem): Promise<void> {
  const criterion = item.criteria[item.criterion_index];
  if (!criterion) {
    throw new Error("The current search criterion is missing.");
  }
  const repositories = await provider.searchRepositories(criterion);
  await rpc("experiment_save_search_chunk", {
    p_run_id: item.run_id,
    p_criterion_index: item.criterion_index,
    p_results: repositories,
    p_saturated: repositories.length >= criterion.searchLimit
  });
}

async function stepHydrate(item: WorkItem, candidates: SearchRepository[]): Promise<void> {
  const now = new Date(item.started_at);
  const active = deduplicateByFullName(candidates).filter(
    (repository) => !repository.isArchived && isRecentlyUpdated(repository, now, 6)
  );
  if (!provider.batchGetRepositoryDetails) {
    throw new Error("The shared GitHub provider does not support batch detail hydration.");
  }
  const results = await provider.batchGetRepositoryDetails(active);
  const records: RepositoryRecord[] = [];
  let detailFailures = 0;
  let missingRepoSkips = 0;
  const provenance = { generatedAt: now.toISOString(), workflowRunId: "local-edge-experiment" };

  for (const repository of active) {
    const result = results.get(repository.fullName);
    if (result === undefined) {
      detailFailures += 1;
      log("detail_failed", { runId: item.run_id, repository: repository.fullName, error: "No result returned." });
    } else if (result instanceof Error) {
      if (isMissingAliasError(result)) {
        missingRepoSkips += 1;
      } else if (isPatPolicyError(result)) {
        // Matches the generator: organization token policies are a skip, not a failure.
        log("pat_policy_skipped", { runId: item.run_id, repository: repository.fullName });
      } else {
        detailFailures += 1;
        log("detail_failed", { runId: item.run_id, repository: repository.fullName, error: redact(result.message) });
      }
    } else {
      const record = normalizeRepositoryRecord(repository, result, provenance);
      if (record.stargazerCount >= 10 || record.watchers.totalCount >= 10) {
        records.push(record);
      }
    }
  }
  const sortedRecords = sortByPopularity(records);
  await rpc("experiment_save_hydration_batch", {
    p_run_id: item.run_id,
    p_processed_full_names: candidates.map((repository) => repository.fullName),
    p_records: sortedRecords,
    p_request_count: active.length,
    p_detail_failures: detailFailures,
    p_missing_repo_skips: missingRepoSkips
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  let work: WorkItem | null = null;
  try {
    const presentedSchedulerSecret = request.headers.get("x-pposh-scheduler-secret") ?? "";
    const schedulerAuthorized = constantTimeSecretEqual(presentedSchedulerSecret, schedulerSecret);
    if (!schedulerAuthorized && !(await isValidUserJwt(request))) {
      log("unauthorized");
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    work = await rpc<WorkItem | null>("experiment_claim_work");
    if (!work) {
      return Response.json({ status: "idle" });
    }
    log("work_claimed", { runId: work.run_id, phase: work.phase, criterionIndex: work.criterion_index });
    if (work.phase === "search") {
      await stepSearch(work);
    } else if (work.phase === "hydrate") {
      const batch = await rpc<SearchRepository[]>("experiment_get_hydration_batch", { p_run_id: work.run_id });
      if (batch.length === 0) {
        await rpc("experiment_mark_ready", { p_run_id: work.run_id });
      } else {
        await stepHydrate(work, batch);
      }
    } else if (work.phase === "finalize") {
      const candidate = await rpc<RepositoryRecord[]>("experiment_get_candidate_records", { p_run_id: work.run_id });
      validateRecords(candidate, "Generated data");
      const result = await rpc<Record<string, unknown>>("experiment_finalize_run", { p_run_id: work.run_id });
      log("run_finalized", { runId: work.run_id, status: result.status, count: result.count, failure: result.failure });
      return Response.json({ runId: work.run_id, result });
    } else {
      throw new Error(`Unsupported run phase '${work.phase}'.`);
    }
    log("checkpointed", { runId: work.run_id, phase: work.phase });
    return Response.json({ runId: work.run_id, phase: work.phase, status: "checkpointed" });
  } catch (error) {
    if (work?.run_id) {
      await rpc("experiment_fail_run", {
        p_run_id: work.run_id,
        p_message: error instanceof Error ? error.message : "Edge worker failed."
      }).catch(() => undefined);
    }
    log("work_failed", {
      runId: work?.run_id,
      phase: work?.phase,
      error: redact(error instanceof Error ? error.message : "Local Edge worker failed.")
    });
    return Response.json({ status: "failed" }, { status: 500 });
  }
});
