import assert from "node:assert/strict";
import test from "node:test";
import { redactSoakLog } from "../../Pipeline/scripts/soak-log-redaction.mjs";

test("redacts known and recognizable credentials while preserving runtime diagnostics", () => {
  const secret = 'fixture"value';
  const raw = [
    `known=${secret} escaped=${JSON.stringify(secret)} encoded=${encodeURIComponent(secret)}`,
    '{"authorization":"Bearer opaque-credential","apikey":"opaque-api-key","event":"worker_error"}',
    '{"GITHUB_TOKEN":"unknown\\"secret","SUPABASE_SERVICE_ROLE_KEY":"opaque-service-key"}',
    "x-pposh-scheduler-secret: scheduler-value",
    "GITHUB_TOKEN=unknown-env-value",
    "Authorization: Basic dXNlcjpwYXNz",
    "postgres://testuser:testpass@localhost/db",
    "worker terminated: execution timeout"
  ].join("\n");
  const result = redactSoakLog(raw, [secret]);
  for (const value of [secret, "opaque-credential", "opaque-api-key", "unknown", "opaque-service-key", "scheduler-value", "dXNlcjpwYXNz", "testuser:testpass"]) {
    assert.ok(!result.includes(value), `sensitive value remained: ${value}`);
  }
  assert.ok(result.includes('"event":"worker_error"'));
  assert.ok(result.includes("worker terminated: execution timeout"));
  assert.ok(!result.includes(encodeURIComponent(secret)));
});

test("redacts recognizable token formats even when not supplied as known secrets", () => {
  const synthetic = ["ghp_" + "a".repeat(36), "github_pat_" + "b".repeat(30), "eyJ" + "c".repeat(20) + ".payload.signature", "sb_secret_" + "d".repeat(24)];
  const result = redactSoakLog(synthetic.join(" "));
  for (const value of synthetic) assert.ok(!result.includes(value));
});
