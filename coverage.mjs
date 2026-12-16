#!/usr/bin/env node
// Lists current models from models.json with the date of their latest committed run.
import { readdirSync, readFileSync } from "node:fs";

const results = new URL("./results/", import.meta.url);
const latest = new Map();
for (const file of readdirSync(results, { recursive: true })) {
  if (!file.endsWith(".json")) continue;
  const { ranAt, report } = JSON.parse(readFileSync(new URL(file, results), "utf8"));
  if (!Array.isArray(report)) continue;
  for (const { model } of report) {
    if (typeof ranAt !== "string" || (latest.get(model) ?? "") > ranAt) continue;
    latest.set(model, ranAt);
  }
}

const { models } = JSON.parse(readFileSync(new URL("./models.json", import.meta.url), "utf8"));
const current = models.filter((entry) => entry.status === "current");
const width = Math.max(...current.map((entry) => entry.id.length));
let missing = 0;
for (const { id } of current) {
  const ranAt = latest.get(id);
  if (!ranAt) missing++;
  console.log(`${id.padEnd(width)}  ${ranAt ? `last run ${ranAt.slice(0, 10)}` : "no results"}`);
}
console.log(`\n${current.length} current models, ${missing} with no results.`);
