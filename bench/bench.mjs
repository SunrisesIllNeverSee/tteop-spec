#!/usr/bin/env node
/**
 * bench/bench.mjs — CodSpeed benchmarks for the tteop-spec library and
 * conformance surfaces: envelope validation, building, replay and the
 * conformance runner. Inputs are the repository's own examples and fixtures.
 *
 * Run locally:  npm run bench
 * Run in CI:    CodSpeedHQ/action runs the same command (.github/workflows/codspeed.yml)
 *
 * Not part of the published package (see "files" in package.json).
 *
 * License: Apache-2.0
 */

import { readFileSync, readdirSync } from "node:fs";
import { Bench } from "tinybench";
import { withCodSpeed } from "@codspeed/tinybench-plugin";

import { validateEnvelope } from "../lib/envelope-validator.mjs";
import { buildEnvelope } from "../lib/envelope-builder.mjs";
import { recordTrace, replayBatch } from "../lib/replay.mjs";

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// ─── Inputs ─────────────────────────────────────────────────────────────────

const COMPLETE = readJson("../examples/complete-valid.json");
const MINIMAL = readJson("../examples/minimal-valid.json");
const NEGATIVE = readdirSync(new URL("../examples/negative/", import.meta.url))
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => readJson(`../examples/negative/${name}`));

const TELEMETRY = { ...COMPLETE.telemetry };
const BUILD_OPTIONS = {
  tool: "claude-code",
  provider: "anthropic",
  model: "claude-sonnet-4",
  operator_key: "op_bench_01",
};

const TRACES = Array.from({ length: 50 }, (_, i) => {
  const envelope = buildEnvelope(
    { input: 1000 + i, output: 2000 + i, cache_write: 3000 + i, cache_read: i % 5 ? 40000 + i : null },
    BUILD_OPTIONS,
  );
  return recordTrace(envelope, validateEnvelope(envelope), { source: "bench" });
});

// The runner is a script: it runs on import and ends with process.exit().
// Each call imports a fresh copy with exit and console output stubbed, so the
// runner itself stays untouched.
let runnerImports = 0;
async function runConformanceSuite() {
  const { exit } = process;
  const { log } = console;
  let exitCode = null;
  process.exit = (code) => {
    exitCode ??= code;
  };
  console.log = () => {};
  try {
    await import(`../conformance/tteop-runner.mjs?run=${runnerImports++}`);
  } finally {
    process.exit = exit;
    console.log = log;
  }
  if (exitCode !== 0) {
    throw new Error(`conformance runner exited with ${exitCode}`);
  }
}

// ─── Sanity checks: fail loudly instead of benchmarking an error path ───────

for (const envelope of [COMPLETE, MINIMAL]) {
  if (!validateEnvelope(envelope).valid) throw new Error("benchmark envelope must be valid");
}
if (NEGATIVE.length === 0 || NEGATIVE.some((envelope) => validateEnvelope(envelope).valid)) {
  throw new Error("every negative fixture must be rejected");
}
if (!replayBatch(TRACES).allDeterministic) throw new Error("replay must be deterministic");
await runConformanceSuite();

// ─── Benchmarks ─────────────────────────────────────────────────────────────

const bench = withCodSpeed(new Bench());

bench
  .add("validateEnvelope: complete envelope", () => {
    validateEnvelope(COMPLETE);
  })
  .add("validateEnvelope: minimal envelope", () => {
    validateEnvelope(MINIMAL);
  })
  .add("validateEnvelope: all negative fixtures", () => {
    for (const envelope of NEGATIVE) validateEnvelope(envelope);
  })
  .add("buildEnvelope: four pillars", () => {
    buildEnvelope(TELEMETRY, BUILD_OPTIONS);
  })
  .add("buildEnvelope: cache values missing", () => {
    buildEnvelope({ input: TELEMETRY.input, output: TELEMETRY.output }, BUILD_OPTIONS);
  })
  .add("replayBatch: 50 traces", () => {
    replayBatch(TRACES);
  })
  .add("conformance runner: full suite", runConformanceSuite);

await bench.run();
console.table(bench.table());
