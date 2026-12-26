import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "../../..");
const generatedDirectory = path.join(repositoryRoot, "Data", "GeneratedRepositories");
const token = process.env.FIXTURE_TOKEN;
const port = Number(process.env.FIXTURE_PORT ?? 0);

if (!token) {
  throw new Error("FIXTURE_TOKEN is required.");
}

async function readRecords(directory) {
  const records = [];
  async function visit(currentDirectory) {
    for (const entry of await readdir(currentDirectory, { withFileTypes: true })) {
      const entryPath = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        const parsed = JSON.parse(await readFile(entryPath, "utf8"));
        records.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      }
    }
  }
  await visit(directory);
  return records;
}

const records = await readRecords(generatedDirectory);
const recordsByName = new Map(records.map((record) => [record.fullName, record]));
const counters = { searchRequests: 0, graphQlRequests: 0, transientFailures: 0, authFailures: 0 };
let scenario = process.env.FIXTURE_SCENARIO ?? "success";
let failureInjected = false;

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

function searchItem(record) {
  return {
    id: record.repositoryId,
    full_name: record.fullName,
    name: record.name,
    owner: {
      id: record.owner?.id,
      login: record.owner?.login,
      type: record.owner?.type,
      html_url: record.owner?.url
    },
    html_url: record.url,
    created_at: record.createdAt,
    updated_at: new Date().toISOString(),
    description: scenario === "invalid-schema" ? 123 : record.description,
    has_issues: record.hasIssues,
    homepage: record.homepage,
    archived: record.isArchived,
    language: record.language,
    license: record.license,
    open_issues_count: record.openIssuesCount
  };
}

function graphQlNode(record) {
  return {
    forkCount: record.forkCount,
    stargazerCount: record.stargazerCount,
    watchers: record.watchers,
    primaryLanguage: record.primaryLanguage,
    isTemplate: record.isTemplate,
    hasIssuesEnabled: record.hasIssues,
    latestRelease: record.latestRelease,
    repositoryTopics: { nodes: (record.topics ?? []).map((name) => ({ topic: { name } })) },
    languages: { nodes: (record.languages ?? []).map((name) => ({ name })) },
    codeOfConduct: record.codeOfConduct,
    securityPolicyUrl: record.securityPolicyUrl,
    fundingLinks: record.fundingLinks ?? [],
    goodFirstIssues: { totalCount: record.openedGoodFirstIssues ?? 0 },
    helpWanted: { totalCount: record.openedHelpWantedIssues ?? 0 }
  };
}

function shouldInjectFailure(kind) {
  if (failureInjected) {
    return false;
  }
  if (scenario === `retry-${kind}-once`) {
    failureInjected = true;
    return "retry";
  }
  if (scenario === `rate-limit-${kind}-once`) {
    failureInjected = true;
    return "rate-limit";
  }
  return false;
}

const server = createServer(async (request, response) => {
  if (request.headers.authorization !== `token ${token}`) {
    counters.authFailures += 1;
    sendJson(response, 401, { message: "Bad credentials from local fixture." });
    return;
  }

  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/__stats" && request.method === "GET") {
    sendJson(response, 200, { scenario, ...counters });
    return;
  }
  if (url.pathname === "/__shutdown" && request.method === "POST") {
    sendJson(response, 200, { stopped: true });
    setTimeout(() => server.close(), 10);
    return;
  }
  if (url.pathname === "/__control" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const control = JSON.parse(body);
    if (!["success", "retry-search-once", "retry-graphql-once", "rate-limit-search-once", "rate-limit-graphql-once", "terminal-auth", "invalid-schema", "partial-graphql-once"].includes(control.scenario)) {
      sendJson(response, 400, { message: "Unsupported fixture scenario." });
      return;
    }
    scenario = control.scenario;
    failureInjected = false;
    sendJson(response, 200, { scenario });
    return;
  }
  if (scenario === "terminal-auth") {
    counters.authFailures += 1;
    sendJson(response, 401, { message: "Bad credentials from local fixture." });
    return;
  }

  if (url.pathname === "/search/repositories" && request.method === "GET") {
    counters.searchRequests += 1;
    const failure = shouldInjectFailure("search");
    if (failure) {
      counters.transientFailures += 1;
      const headers = failure === "rate-limit"
        ? { "retry-after": "0", "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000)) }
        : {};
      sendJson(response, failure === "rate-limit" ? 403 : 502, { message: "Deterministic local fixture failure." }, headers);
      return;
    }
    const perPage = Number(url.searchParams.get("per_page") ?? 30);
    const page = Number(url.searchParams.get("page") ?? 1);
    const offset = (page - 1) * perPage;
    sendJson(response, 200, {
      total_count: records.length,
      items: records.slice(offset, offset + perPage).map(searchItem)
    });
    return;
  }

  if (url.pathname === "/graphql" && request.method === "POST") {
    counters.graphQlRequests += 1;
    const failure = shouldInjectFailure("graphql");
    if (failure) {
      counters.transientFailures += 1;
      const headers = failure === "rate-limit"
        ? { "retry-after": "0", "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000)) }
        : {};
      sendJson(response, failure === "rate-limit" ? 403 : 502, { message: "Deterministic local fixture failure." }, headers);
      return;
    }
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const query = JSON.parse(body).query;
    const data = { rateLimit: { remaining: 5000, resetAt: new Date(Date.now() + 60_000).toISOString() } };
    const aliasPattern = /repo(\d+):\s*repository\(owner:\s*"([^"]+)",\s*name:\s*"([^"]+)"\)/g;
    for (const match of query.matchAll(aliasPattern)) {
      const record = recordsByName.get(`${match[2]}/${match[3]}`);
      data[`repo${match[1]}`] = record === undefined ? null : graphQlNode(record);
    }
    if (scenario === "partial-graphql-once" && !failureInjected) {
      failureInjected = true;
      sendJson(response, 200, {
        data,
        errors: [{ message: "Deterministic local partial GraphQL failure.", path: ["repo0", "stargazerCount"] }]
      });
      return;
    }
    sendJson(response, 200, { data });
    return;
  }

  sendJson(response, 404, { message: "Unknown local GitHub fixture route." });
});

server.listen(port, "0.0.0.0", () => {
  const address = server.address();
  console.log(JSON.stringify({ ready: true, port: typeof address === "object" ? address.port : port, repositories: records.length }));
});

server.on("clientError", (_error, socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
