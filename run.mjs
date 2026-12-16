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

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const TIMEOUT_MS = 2500; // production fails a write closed (to review) past this
const EVAL_CALL_TIMEOUT_MS = 60_000; // slow answers are still graded; latency is scored separately
const THRESHOLDS = { yesAtLeast: 0.5, noBelow: 0.2 };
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

/** A response that names a different model must not be published under this one. */
function assertReportedModel(json, expected) {
  if (json?.model !== expected) throw new BackendError(`expected served model ${expected}`);
}

function failureOf(error) {
  if (error instanceof BackendError) return error.message;
  if (error?.name === "TimeoutError") return "timeout";
  if (error instanceof SyntaxError) return "invalid JSON response";
  return "request failed";
}

const workersAi = (model) => ({
  model,
  needs: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
  url: (env) =>
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/cloudflare/${model}`,
  token: (env) => env.CLOUDFLARE_API_TOKEN,
  unwrap: (json) => json.result, // the REST envelope; the Workers binding returns the body bare
});

// `reports` is omitted only for a floating alias, which has no fixed identity to check.
const typesafe = (model, reports = model) => ({
  model,
  needs: ["TYPESAFE_API_KEY"],
  url: () => "https://api.typesafe.ai/v1/systemone",
  token: (env) => env.TYPESAFE_API_KEY,
  unwrap: (json) => {
    if (reports !== null) assertReportedModel(json, reports);
    return json;
  },
});

// OpenRouter's Decisions API speaks the System One shape for every model it hosts.
const openRouter = (model, reports) => ({
  model,
  reports,
  needs: ["OPENROUTER_API_KEY"],
  url: () => "https://openrouter.ai/api/alpha/decisions",
  token: (env) => env.OPENROUTER_API_KEY,
  unwrap: (json, request) => {
    if (reports !== undefined) assertReportedModel(json, reports);
    return { ...json, answers: openrouterAnswers(request, json?.answers) };
  },
});

// Drex uses the shared System One payload. Pin served IDs and reject forwards,
// as Countercheck's Nace adapter does, so retired aliases cannot skew comparisons.
const nace = (model) => ({
  model,
  needs: ["NACE_API_KEY"],
  url: () => "https://console.nace.ai/v1/systemone",
  token: (env) => env.NACE_API_KEY,
  redirect: "manual",
  unwrap: (json, request) => {
    assertReportedModel(json, model);
    return { ...json, answers: openrouterAnswers(request, json?.answers) };
  },
});

// A self-hosted Kev server (github.com/jaredpalmer/kev) serves one model, so
// the backend name is a label for whichever one KEV_URL points at.
const kev = () => ({
  model: "kev-latest",
  needs: ["KEV_URL"],
  url: (env) => `${env.KEV_URL.replace(/\/$/, "")}/v1/systemone`,
  token: (env) => env.KEV_API_KEY ?? "local",
  unwrap: (json) => json,
});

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
    for (const entry of answer.probabilities) {
      if (!labels.includes(entry?.value) || Object.hasOwn(probabilities, entry.value) ||
          !Number.isFinite(entry.probability) ||
          entry.probability < 0 || entry.probability > 1) return undefined;
      probabilities[entry.value] = entry.probability;
    }
    normalized[answer.name] = { probabilities };
  }
  return normalized;
}

/** OpenRouter returns System One-style answers keyed by question name. */
export function openrouterAnswers(request, answers) {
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

export const BACKENDS = {
  "microsoft-decision-1": openRouter("microsoft/microsoft-decision-1"),
  "openai-decisions": {
    model: "gpt-6-luna",
    needs: ["OPENAI_API_KEY"],
    url: () => "https://api.openai.com/v1/decisions",
    token: (env) => env.OPENAI_API_KEY,
    requestBody: decisionsRequestBody,
    unwrap: (json, request) => ({
      ...json,
      answers: decisionsAnswers(request, json?.answers),
    }),
  },
  jev: typesafe("jev-1.14.0"),
  "jev-1.16": typesafe("jev-1.16.0"),
  "jev-preview": typesafe("jev-preview", null),
  clef: workersAi("clef"),
  "clef-flash": workersAi("clef-flash"),
  "clef-omni": workersAi("clef-omni"),
  "decision-1": openRouter("microsoft/microsoft-decision-1.1", "microsoft/microsoft-decision-1.1-20261117"),
  "microsoft-decision-1.1": openRouter("microsoft/microsoft-decision-1.1", "microsoft/microsoft-decision-1.1-20261117"),
  "gemini-decision-1": openRouter("google/gemini-decision-1", "google/gemini-decision-1-20261111"),
  "drex-v2.0": nace("drex-v2.0"),
  "drex-max-v1.1": nace("drex-max-v1.1"),
  "drex-max-finance": nace("drex-max-finance"),
  "liquid-d1.2": openRouter("liquid/d1.2", "liquid/d1.2-20261116"),
  "liquid-d1.2-ultra": openRouter("liquid/d1.2-ultra", "liquid/d1.2-ultra-20261116"),
  "pplx-decider": openRouter("perplexity/pplx-decider-v1.3:free", "perplexity/pplx-decider-v1.3-20261112"),
  "pplx-decider-flash": openRouter("perplexity/pplx-decider-flash-v1.3:free", "perplexity/pplx-decider-flash-v1.3-20261112"),
  "pplx-decider-v1.2": openRouter("perplexity/pplx-decider-v1.2", "perplexity/pplx-decider-v1.2-20261016"),
  "pplx-decider-flash-v1.2": openRouter("perplexity/pplx-decider-flash-v1.2", "perplexity/pplx-decider-flash-v1.2-20261016"),
  "pplx-decider-v1.3": openRouter("perplexity/pplx-decider-v1.3:free", "perplexity/pplx-decider-v1.3-20261112"),
  "pplx-decider-flash-v1.3": openRouter("perplexity/pplx-decider-flash-v1.3:free", "perplexity/pplx-decider-flash-v1.3-20261112"),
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
      ...(backend.redirect && { redirect: backend.redirect }),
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

if (import.meta.url === `file://${process.argv[1]}`) await main();
