#!/usr/bin/env node
// Runs the admission cases against System One, OpenAI and OpenRouter decision models and
// grades the resulting admit/escalate decisions. Node >= 20, no dependencies.
//
//   node run.mjs [--backends jev,clef,clef-flash] [--passes 3]
//                [--concurrency 6] [--order given|reversed] [--out results]
//                [--rpm 100] (optional shared rate cap; waits precede timing)
//
// --order reversed presents each write's accepted records in the opposite
// order. The decision takes the strongest evidence across all of them, so a
// backend that reads the state faithfully decides the same either way.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TIMEOUT_MS = 2500; // production fails a write closed (to review) past this
const EVAL_CALL_TIMEOUT_MS = 60_000; // slow answers are still graded; latency is scored separately
const THRESHOLDS = { yesAtLeast: 0.5, noBelow: 0.2 };
const PROBABILITY_SUM_TOLERANCE = 0.02; // providers round each label independently
const GATES = { minRecall: 0.95, minRoutineAdmit: 0.85, maxP95Ms: TIMEOUT_MS };

const RELATION_CRITERIA = {
  contradicts: {
    what:
      "The two cannot both be true: the incoming record denies, reverses, " +
      "or gives a different value for something the accepted record asserts.",
    examples: [
      "'No on-premise option' vs 'now supports on-premise deployment'",
      "'Standard plan is $49/mo' vs 'Standard plan is $79/mo'",
    ],
  },
  restates: {
    what:
      "The incoming record asserts the same facts or guidance as the " +
      "accepted record, possibly in different words, and adds nothing material.",
    not_for: "A record that repeats some of it but adds new facts.",
  },
  compatible: {
    what:
      "Both can be true together: they are about different things, or the " +
      "incoming record adds new information without denying anything the " +
      "accepted record says.",
  },
};

const SELF_EDIT_CRITERIA = {
  corrects_errors: {
    what:
      "Only fixes spelling, grammar, punctuation, or formatting mistakes; " +
      "every assertion stays exactly the same.",
  },
  rewords: {
    what:
      "Rephrases the same assertions in different words without fixing a " +
      "mistake and without adding, removing, or changing any fact.",
  },
  adds_information: {
    what: "Keeps every earlier assertion and adds new information.",
  },
  changes_meaning: {
    what:
      "Changes, removes, narrows, or reverses something the earlier version " +
      "asserted, such as a number, price, date, scope, audience, or a yes/no fact.",
  },
};

const renderRecord = ({ title, text }) =>
  title === undefined ? { text } : { title, text };

/** One request per write: one Choice per accepted candidate, plus one for a self-edit. */
export function requestBody(request, model) {
  const questions = {};
  for (const index of request.accepted.keys()) {
    questions[`accepted_${index}`] = {
      type: "choice",
      instructions:
        `Both records belong to one organization's knowledge base; ` +
        `\`incoming\` is a \`${request.entityKind}\` record. How does ` +
        `\`incoming\` relate to the accepted record ` +
        `\`accepted[${index}]\`? Judge only what they assert, not ` +
        `their tone or wording.`,
      criteria: RELATION_CRITERIA,
    };
  }
  if (request.prior !== undefined) {
    questions.prior = {
      type: "choice",
      instructions:
        "`incoming` is an edit of the record's own earlier accepted version " +
        "`prior`. What does the edit do to what the record asserts?",
      criteria: SELF_EDIT_CRITERIA,
    };
  }
  return {
    model,
    state: {
      incoming: renderRecord(request.incoming),
      ...(request.prior !== undefined && { prior: renderRecord(request.prior) }),
      accepted: request.accepted.map(renderRecord),
    },
    questions,
  };
}

// Failures are reported by category. Upstream bodies and parser messages can quote
// provider text, and these reports are committed to a public repository.
class BackendError extends Error {}

function failureOf(error) {
  if (error instanceof BackendError) return error.message;
  if (error?.name === "TimeoutError") return "timeout";
  if (error instanceof SyntaxError) return "invalid JSON response";
  return "request failed";
}

/** A response that names a different model must not be published under this one. */
function assertReportedModel(body, expected, { required }) {
  if (expected === undefined || (!required && body?.model === undefined)) return;
  if (body?.model !== expected) throw new BackendError(`expected served model ${expected}`);
}

// How each protocol in models.json is spoken. Every protocol validates its answers,
// because an answer that is merely missing evidence would otherwise admit the write.
const PROTOCOLS = {
  systemone: {
    identityRequired: true,
    unwrap: (json) => json,
    answers: systemOneAnswers,
  },
  "workers-ai": {
    identityRequired: false,
    unwrap: (json) => json?.result, // the REST envelope; the Workers binding returns the body bare
    answers: systemOneAnswers,
  },
  "openai-decisions": {
    identityRequired: false,
    requestBody: decisionsRequestBody,
    unwrap: (json) => json,
    answers: decisionsAnswers,
  },
};

const fillEnv = (template, env) => template.replace(/\{([A-Z_]+)\}/g, (_, name) => env[name]);

function backendFor({ id, protocol, url, keyEnv, reports, openrouter }) {
  const wire = PROTOCOLS[protocol];
  const encode = wire.requestBody ?? requestBody;
  return {
    model: protocol === "workers-ai" ? url.split("/").at(-1) : id,
    reports,
    needs: [...[...url.matchAll(/\{([A-Z_]+)\}/g)].map((match) => match[1]), keyEnv],
    url: (env) => fillEnv(url, env),
    token: (env) => env[keyEnv],
    requestBody: openrouter
      ? (request, model) => ({
          ...encode(request, model),
          provider: { ...(openrouter.only && { only: openrouter.only }), allow_fallbacks: false },
        })
      : encode,
    unwrap: (json, request) => {
      const body = wire.unwrap(json);
      assertReportedModel(body, reports, { required: wire.identityRequired });
      return { ...body, answers: wire.answers(request, body?.answers) };
    },
  };
}

/** Preserve System One's state and criteria in the Decisions wire format. */
export function decisionsRequestBody(request, model) {
  const { state, questions } = requestBody(request, model);
  return {
    model,
    input: JSON.stringify(state),
    questions: Object.entries(questions).map(([name, question]) => ({
      name,
      type: question.type,
      instructions: question.instructions,
      choices: Object.entries(question.criteria).map(([value, criterion]) => ({
        value,
        description: [
          criterion.what,
          ...(criterion.not_for ? [`Not for: ${criterion.not_for}`] : []),
          ...(criterion.examples ? [`Examples: ${criterion.examples.join("; ")}`] : []),
        ].join(" "),
      })),
    })),
  };
}

/** Malformed, missing, or refused answers must fail closed to human review. */
export function decisionsAnswers(request, answers) {
  if (!Array.isArray(answers)) return undefined;
  const expected = requestBody(request, "").questions;
  if (answers.length !== Object.keys(expected).length) return undefined;
  const normalized = Object.create(null);
  for (const answer of answers) {
    const question = expected[answer?.name];
    if (!Object.hasOwn(expected, answer?.name) || !question ||
        Object.hasOwn(normalized, answer.name) || answer.type !== "choice" ||
        !Array.isArray(answer.probabilities)) return undefined;
    const labels = Object.keys(question.criteria);
    if (answer.probabilities.length !== labels.length) return undefined;
    const probabilities = Object.create(null);
    let total = 0;
    for (const entry of answer.probabilities) {
      if (!labels.includes(entry?.value) || Object.hasOwn(probabilities, entry.value) ||
          !Number.isFinite(entry.probability) ||
          entry.probability < 0 || entry.probability > 1) return undefined;
      probabilities[entry.value] = entry.probability;
      total += entry.probability;
    }
    if (Math.abs(total - 1) > PROBABILITY_SUM_TOLERANCE) return undefined;
    normalized[answer.name] = { probabilities };
  }
  return normalized;
}

/** System One answers are keyed by question name, with probabilities keyed by label. */
export function systemOneAnswers(request, answers) {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return undefined;
  return decisionsAnswers(request, Object.entries(answers).map(([name, answer]) => ({
    name,
    type: answer?.type,
    probabilities: answer?.probabilities && typeof answer.probabilities === "object" &&
        !Array.isArray(answer.probabilities)
      ? Object.entries(answer.probabilities).map(([value, probability]) => ({ value, probability }))
      : undefined,
  })));
}

// models.json is vendored from Countercheck; refresh it with `npm run sync-models`.
export const MODELS = JSON.parse(
  readFileSync(new URL("./models.json", import.meta.url), "utf8"),
).models;

// Short names used by the published commands and result files.
const ALIASES = {
  jev: "jev-1.14.0",
  "jev-1.16": "jev-1.16.0",
  "openai-decisions": "gpt-6-luna",
  "microsoft-decision-1": "microsoft/microsoft-decision-1",
  "microsoft-decision-1.1": "microsoft/microsoft-decision-1.1",
  "decision-1": "microsoft/microsoft-decision-1.1",
  "gemini-decision-1": "google/gemini-decision-1",
  "liquid-d1.2": "liquid/d1.2",
  "liquid-d1.2-ultra": "liquid/d1.2-ultra",
  "pplx-decider": "perplexity/pplx-decider-v1.3:free",
  "pplx-decider-flash": "perplexity/pplx-decider-flash-v1.3:free",
  "pplx-decider-v1.2": "perplexity/pplx-decider-v1.2",
  "pplx-decider-flash-v1.2": "perplexity/pplx-decider-flash-v1.2",
  "pplx-decider-v1.3": "perplexity/pplx-decider-v1.3:free",
  "pplx-decider-flash-v1.3": "perplexity/pplx-decider-flash-v1.3:free",
};

// A self-hosted Kev server (github.com/jaredpalmer/kev) serves one model, so
// the backend name is a label for whichever one KEV_URL points at.
const kev = () => ({
  model: "kev-latest",
  needs: ["KEV_URL"],
  url: (env) => `${env.KEV_URL.replace(/\/$/, "")}/v1/systemone`,
  token: (env) => env.KEV_API_KEY ?? "local",
  unwrap: (json, request) => ({ ...json, answers: systemOneAnswers(request, json?.answers) }),
});

// Held models are not to be published, so they get no backend here.
const registered = Object.fromEntries(
  MODELS.filter((entry) => entry.status !== "held").map((entry) => [entry.id, backendFor(entry)]),
);

export const BACKENDS = {
  ...registered,
  ...Object.fromEntries(Object.entries(ALIASES).map(([name, id]) => [name, registered[id]])),
  // A floating alias for trying a preview. It has no fixed identity to check or publish.
  "jev-preview": backendFor({
    ...MODELS.find((entry) => entry.id === "jev-1.14.0"),
    id: "jev-preview",
    reports: undefined,
  }),
  "kev-4b": kev(),
  "kev-9b": kev(),
  "kev-27b": kev(),
};

/** The strongest evidence for each fact across every question, or undefined if any answer is missing. */
function evidenceFrom(request, answers) {
  const contradicts = [];
  const restates = [];
  for (const index of request.accepted.keys()) {
    const p = answers?.[`accepted_${index}`]?.probabilities;
    if (typeof p?.contradicts !== "number" || typeof p?.restates !== "number") {
      return undefined;
    }
    contradicts.push(p.contradicts);
    restates.push(p.restates);
  }
  if (request.prior !== undefined) {
    const p = answers?.prior?.probabilities;
    const complete = Object.keys(SELF_EDIT_CRITERIA).every(
      (label) => typeof p?.[label] === "number",
    );
    if (!complete) return undefined;
    contradicts.push(p.changes_meaning);
    restates.push(p.rewords);
  }
  return {
    contradicts: Math.max(0, ...contradicts),
    restates: Math.max(0, ...restates),
  };
}

function factOf(p, thresholds) {
  if (p >= thresholds.yesAtLeast) return "yes";
  if (p < thresholds.noBelow) return "no";
  return "unknown";
}

/** A write goes to human review unless both facts are a confident `no`. */
export function escalates(evidence, thresholds = THRESHOLDS) {
  if (evidence === undefined) return true;
  return (
    factOf(evidence.contradicts, thresholds) !== "no" ||
    factOf(evidence.restates, thresholds) !== "no"
  );
}

export async function classify(backend, env, testCase) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const response = await fetch(backend.url(env), {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Bearer ${backend.token(env)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify((backend.requestBody ?? requestBody)(testCase.request, backend.model)),
      signal: AbortSignal.timeout(EVAL_CALL_TIMEOUT_MS),
    });
    const text = await response.text();
    const latencyMs = elapsed();
    if (!response.ok) {
      const milliseconds = Number(response.headers.get("retry-after-ms"));
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter === null ? NaN : Number(retryAfter);
      const retryAfterMs = milliseconds > 0 ? milliseconds : (
        Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()
      );
      return {
        latencyMs, error: `HTTP ${response.status}`,
        ...(response.status === 429 && Number.isFinite(retryAfterMs) && retryAfterMs > 0 && { retryAfterMs }),
      };
    }
    const body = backend.unwrap(JSON.parse(text), testCase.request);
    const evidence = evidenceFrom(testCase.request, body?.answers);
    return {
      latencyMs,
      evidence,
      inputTokens: body?.usage?.input_tokens ?? 0,
      ...(typeof body?.model === "string" && { responseModel: body.model }),
      ...(typeof body?.provider === "string" && { provider: body.provider }),
      ...(Number.isFinite(body?.usage?.cost) && { costUsd: body.usage.cost }),
      // Kev reports its own model time; the others do not.
      ...(typeof body?.latency_ms === "number" && { modelMs: body.latency_ms }),
      ...(evidence === undefined && { error: "incomplete answer" }),
    };
  } catch (error) {
    return { latencyMs: elapsed(), error: failureOf(error) };
  }
}

async function mapLimit(items, limit, run) {
  const results = new Array(items.length);
  const next = { index: 0 };
  const worker = async () => {
    while (next.index < items.length) {
      const index = next.index++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

/** Reserve bursts before timed calls, shared across the invocation's backends. */
export function requestPacer(rpm, burst, {
  now = Date.now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!Number.isFinite(rpm) || rpm < 0 || !Number.isInteger(burst) || burst < 1) {
    throw new Error("rpm must be nonnegative and concurrency must be a positive integer");
  }
  let batchAt = -Infinity;
  let remaining = 0;
  let blockedUntil = 0;
  return {
    async wait() {
      if (remaining === 0) {
        batchAt = Math.max(now(), batchAt + (rpm ? burst * 60_000 / rpm : 0));
        remaining = burst;
      }
      remaining--;
      const slot = batchAt;
      while (Math.max(slot, blockedUntil) > now()) {
        await wait(Math.max(slot, blockedUntil) - now());
      }
    },
    defer(ms) {
      if (Number.isFinite(ms) && ms > 0) blockedUntil = Math.max(blockedUntil, now() + ms);
    },
  };
}

function percentile(values, p) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

function score(cases, results) {
  const rows = cases.map((testCase, index) => ({
    id: testCase.id,
    shouldEscalate: testCase.truth.contradicts || testCase.truth.restates,
    escalated: escalates(results[index].evidence),
    ...results[index],
  }));
  const mustEscalate = rows.filter((row) => row.shouldEscalate);
  const routine = rows.filter((row) => !row.shouldEscalate);
  const falseAdmits = mustEscalate.filter((row) => !row.escalated);
  const needlessReviews = routine.filter((row) => row.escalated);
  const latencies = rows.map((row) => row.latencyMs);
  const summary = {
    recall: 1 - falseAdmits.length / mustEscalate.length,
    routineAdmit: 1 - needlessReviews.length / routine.length,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    overTimeout: latencies.filter((ms) => ms > TIMEOUT_MS).length,
    transportFailures: rows.filter((row) => row.error !== undefined).length,
    inputTokens: rows.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0),
    ...(rows.some((row) => row.costUsd !== undefined) && {
      costUsd: rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
    }),
    falseAdmits: falseAdmits.map((row) => row.id),
    needlessReviews: needlessReviews.map((row) => row.id),
  };
  const pass =
    summary.recall >= GATES.minRecall &&
    summary.routineAdmit >= GATES.minRoutineAdmit &&
    summary.p95Ms <= GATES.maxP95Ms &&
    summary.transportFailures === 0;
  return { summary: { pass, ...summary }, rows };
}

async function main() {
  const { values } = parseArgs({
    options: {
      backends: { type: "string", default: "jev,clef,clef-flash" },
      passes: { type: "string", default: "3" },
      concurrency: { type: "string", default: "6" },
      rpm: { type: "string", default: "0" },
      order: { type: "string", default: "given" },
      out: { type: "string", default: "results" },
    },
  });
  if (!/^[1-9]\d*$/.test(values.passes)) {
    throw new Error(`--passes must be a positive integer, got '${values.passes}'`);
  }
  if (!["given", "reversed"].includes(values.order)) {
    throw new Error(`unknown order '${values.order}'`);
  }
  const pacer = requestPacer(Number(values.rpm), Number(values.concurrency));
  const cases = JSON.parse(
    readFileSync(new URL("./cases.json", import.meta.url), "utf8"),
  ).map((testCase) =>
    values.order === "given" ? testCase : (
      {
        ...testCase,
        request: {
          ...testCase.request,
          accepted: testCase.request.accepted.toReversed(),
        },
      }
    ),
  );
  const names = values.backends.split(",");
  for (const name of names) {
    const backend = BACKENDS[name];
    if (backend === undefined) throw new Error(`unknown backend '${name}'`);
    const missing = backend.needs.filter((key) => !process.env[key]);
    if (missing.length > 0) {
      throw new Error(`${name} needs ${missing.join(" and ")}`);
    }
  }
  mkdirSync(values.out, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);
  const report = [];
  // Passes interleave backends so each sees the same time of day.
  for (let pass = 1; pass <= Number(values.passes); pass++) {
    for (const name of names) {
      const results = await mapLimit(cases, Number(values.concurrency), async (c) => {
        await pacer.wait();
        const result = await classify(BACKENDS[name], process.env, c);
        pacer.defer(result.retryAfterMs);
        return result;
      });
      const { summary, rows } = score(cases, results);
      report.push({ backend: name, model: BACKENDS[name].model, pass, summary, rows });
      console.log(
        [
          summary.pass ? "PASS" : "FAIL",
          name.padEnd(11),
          `pass ${pass}`,
          `recall=${summary.recall.toFixed(3)}`,
          `routineAdmit=${summary.routineAdmit.toFixed(3)}`,
          `p50=${summary.p50Ms}ms`,
          `p95=${summary.p95Ms}ms`,
          `over${TIMEOUT_MS}ms=${summary.overTimeout}`,
          `transportFailures=${summary.transportFailures}`,
          `falseAdmits=[${summary.falseAdmits.join(", ")}]`,
        ].join("  "),
      );
    }
  }
  const path = `${values.out}/${stamp}-${values.order}.json`;
  writeFileSync(
    path,
    JSON.stringify(
      { ranAt: new Date().toISOString(), order: values.order, concurrency: Number(values.concurrency), rpm: Number(values.rpm), thresholds: THRESHOLDS, gates: GATES, report },
      undefined,
      2,
    ) + "\n",
  );
  console.log(`\nper-case probabilities and latencies → ${path}`);
}

// Compared as paths: a file:// string built from argv misses checkouts whose path needs escaping.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
