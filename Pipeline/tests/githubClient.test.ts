import { createServer, type Server } from "node:http";

import { createGitHubClient } from "../src/githubClient.js";

describe("createGitHubClient retry and rate-limit handling", () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Local GitHub fixture server did not bind to a TCP port.");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  it("retries a transient 502 response", async () => {
    let attempts = 0;
    server.on("request", (_request, response) => {
      attempts += 1;
      response.setHeader("content-type", "application/json");
      if (attempts === 1) {
        response.statusCode = 502;
        response.end(JSON.stringify({ message: "temporary upstream error" }));
      } else {
        response.end(JSON.stringify({ ok: true }));
      }
    });

    const response = await createGitHubClient("fixture-token", baseUrl).request<{ ok: boolean }>("GET /", {});

    expect(response.data).toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it("retries a primary rate-limit response through the throttling plugin", async () => {
    let attempts = 0;
    server.on("request", (_request, response) => {
      attempts += 1;
      response.setHeader("content-type", "application/json");
      if (attempts === 1) {
        response.statusCode = 403;
        response.setHeader("x-ratelimit-remaining", "0");
        response.setHeader("x-ratelimit-reset", String(Math.floor(Date.now() / 1000)));
        response.setHeader("retry-after", "0");
        response.end(JSON.stringify({ message: "API rate limit exceeded" }));
      } else {
        response.end(JSON.stringify({ ok: true }));
      }
    });

    const response = await createGitHubClient("fixture-token", baseUrl).request<{ ok: boolean }>("GET /", {});

    expect(response.data).toEqual({ ok: true });
    expect(attempts).toBe(2);
  });
});
