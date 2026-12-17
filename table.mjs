#!/usr/bin/env node
// Writes the README results table from the latest committed run of each current model.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const START = "<!-- results:start -->";
const END = "<!-- results:end -->";
const PROTOCOL_LEGS = ["given@6", "reversed@6", "given@1"];
const P95 = 0.95;

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const cases = new Map(
  JSON.parse(read("./cases.json")).map((testCase) => [testCase.id, testCase.truth]),
);
const current = JSON.parse(read("./models.json")).models.filter(
  (entry) => entry.status === "current",
);

function latestLegs() {
  const latest = new Map();
  for (const file of readdirSync(new URL("./results/", import.meta.url), { recursive: true })) {
    if (!file.endsWith(".json")) continue;
    const { ranAt, order, concurrency = 6, report } = JSON.parse(read(`./results/${file}`));
    if (!Array.isArray(report) || typeof ranAt !== "string") continue;
    const leg = `${order}@${concurrency}`;
    if (!PROTOCOL_LEGS.includes(leg)) continue;
    for (const model of new Set(report.map((pass) => pass.model))) {
      const legs = latest.get(model) ?? latest.set(model, new Map()).get(model);
      if ((legs.get(leg)?.ranAt ?? "") > ranAt) continue;
      legs.set(leg, { ranAt, passes: report.filter((pass) => pass.model === model) });
    }
  }
  return latest;
}

function classOf(id) {
  const truth = cases.get(id);
  if (truth.contradicts) return "contradicts";
  return truth.restates ? "restates" : "harmless";
}

function summarize(legs) {
  const counts = {
    contradicts: { wrong: 0, total: 0 },
    restates: { wrong: 0, total: 0 },
    harmless: { wrong: 0, total: 0 },
  };
  const latencies = [];
  let failed = 0;
  let calls = 0;
  for (const { passes } of legs.values()) {
    for (const row of passes.flatMap((pass) => pass.rows)) {
      calls++;
      latencies.push(row.latencyMs);
      if (row.error !== undefined) {
        failed++;
        continue;
      }
      const count = counts[classOf(row.id)];
      count.total++;
      if (row.escalated !== row.shouldEscalate) count.wrong++;
    }
  }
  latencies.sort((a, b) => a - b);
  const completed = calls - failed;
  const wrong = Object.values(counts).reduce((sum, count) => sum + count.wrong, 0);
  return {
    ...counts,
    calls,
    failed,
    correct: completed === 0 ? 0 : (completed - wrong) / completed,
    p95: latencies[Math.ceil(latencies.length * P95) - 1],
    date: [...legs.values()].map((leg) => leg.ranAt.slice(0, 10)).sort().at(-1),
  };
}

const ratio = ({ wrong, total }) => `${wrong} / ${total}`;
const percent = (value) => `${(100 * value).toFixed(1)}%`;

const latest = latestLegs();
const measured = [];
const unmeasured = [];
for (const entry of current) {
  const legs = latest.get(entry.id);
  if (legs && PROTOCOL_LEGS.every((leg) => legs.has(leg))) {
    measured.push({ ...entry, ...summarize(legs) });
  } else unmeasured.push(entry);
}
measured.sort(
  (a, b) => b.correct - a.correct || a.failed - b.failed || a.p95 - b.p95,
);

const lines = [
  "| Model | Correct | Contradictions admitted | Restatements admitted | Harmless sent to review | Failed calls | p95 ms | Run |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ...measured.map(
    (row) =>
      `| ${row.name} | **${percent(row.correct)}** | ${ratio(row.contradicts)} | ${ratio(row.restates)} | ${ratio(row.harmless)} | ${row.failed} / ${row.calls} | ${row.p95} | ${row.date} |`,
  ),
];
if (unmeasured.length > 0) {
  lines.push("", `Not yet measured on this task: ${unmeasured.map((entry) => entry.name).join(", ")}.`);
}

const readme = read("./README.md");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start < 0 || end < start) throw new Error(`README.md needs ${START} and ${END}`);
writeFileSync(
  new URL("./README.md", import.meta.url),
  `${readme.slice(0, start + START.length)}\n${lines.join("\n")}\n${readme.slice(end)}`,
);
console.log(`${measured.length} models in the table, ${unmeasured.length} not yet measured.`);
