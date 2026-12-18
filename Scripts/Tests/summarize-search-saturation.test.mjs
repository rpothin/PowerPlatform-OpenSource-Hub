import assert from "node:assert/strict";
import test from "node:test";

import { summarizeSearchSaturation } from "../summarize-search-saturation.mjs";

test("summarizes each saturated search and escapes table delimiters", () => {
  const summary = summarizeSearchSaturation([
    { topic: "powerplatform", searchLimit: 3, returnedCount: 3 },
    { topic: "a|b", searchLimit: 2, returnedCount: 4 }
  ]);
  assert.match(summary, /Advisory/);
  assert.match(summary, /\| powerplatform \| 3 \| 3 \|/);
  assert.match(summary, /\| a&#124;b \| 2 \| 4 \|/);
});

test("reports when no search is saturated", () => {
  const summary = summarizeSearchSaturation([]);
  assert.match(summary, /No searches reached their configured limit\./);
  assert.doesNotMatch(summary, /\| Topic \|/);
});
