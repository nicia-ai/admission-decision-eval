#!/usr/bin/env node
// Refreshes models.json from Countercheck, which owns it.
//   npm run sync-models                              from Countercheck's main branch
//   npm run sync-models -- ../countercheck/eval/models.json   from a local file
import { readFileSync, writeFileSync } from "node:fs";

const SOURCE = "https://raw.githubusercontent.com/nicia-ai/countercheck/main/eval/models.json";
const local = process.argv[2];

async function read() {
  if (local) return readFileSync(local, "utf8");
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`Could not fetch ${SOURCE}: HTTP ${response.status}`);
  return response.text();
}

const text = await read();
const { schemaVersion, models } = JSON.parse(text);
if (schemaVersion !== 1 || !Array.isArray(models)) throw new Error("Unrecognized models.json schema");
writeFileSync(new URL("./models.json", import.meta.url), text);
console.log(`models.json: ${models.length} models from ${local ?? SOURCE}`);
