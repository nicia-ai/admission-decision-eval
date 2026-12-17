# admission-decision-eval

Which decision models can you trust to gate what an AI agent writes into a knowledge base? Each model sees 85 writes and decides: admit automatically, or send to a person. Writes that contradict or merely restate an accepted record should go to a person; the rest should be admitted.

## Results

Every current model, same cases, prompt and thresholds. Lower is better in the three middle columns. **Admitting a contradiction is the expensive mistake.**

<!-- results:start -->
| Model | Correct | Contradictions admitted | Restatements admitted | Harmless sent to review | Failed calls | p95 ms | Run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| d1.3-ultra | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 327 | 2026-12-17 |
| drex-max-v2 | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 445 | 2026-12-17 |
| Mammoth 1 | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 511 | 2026-12-17 |
| d1.3 | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 552 | 2026-12-17 |
| Pplx Decider v1.3 | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 761 | 2026-11-13 |
| HeyGen Decision 1 Turbo | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 994 | 2026-12-17 |
| HeyGen Decision 1 | **100.0%** | 0 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 1049 | 2026-12-17 |
| Pplx Decider v1.2 | **100.0%** | 0 / 230 | 0 / 159 | 0 / 201 | 5 / 595 | 604 | 2026-11-11 |
| Decision-1.1 | **99.7%** | 0 / 231 | 0 / 161 | 2 / 203 | 0 / 595 | 330 | 2026-11-22 |
| SubQ Snap 1.3 | **99.7%** | 2 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 363 | 2026-12-17 |
| Nemotron 3.5 Decision 8B | **99.7%** | 2 / 231 | 0 / 161 | 0 / 203 | 0 / 595 | 808 | 2026-12-17 |
| Clef 2 | **99.7%** | 0 / 231 | 0 / 160 | 2 / 203 | 1 / 595 | 430 | 2026-12-11 |
| Morph Reflex | **99.3%** | 0 / 231 | 4 / 161 | 0 / 203 | 0 / 595 | 1002 | 2026-12-17 |
| drex-max-v1.2 | **99.2%** | 0 / 231 | 5 / 161 | 0 / 203 | 0 / 595 | 463 | 2026-12-17 |
| Jev 1.14 | **99.0%** | 0 / 231 | 6 / 161 | 0 / 203 | 0 / 595 | 105 | 2026-12-16 |
| Pplx Decider Flash v1.3 | **98.5%** | 0 / 231 | 0 / 161 | 9 / 203 | 0 / 595 | 217 | 2026-11-13 |
| Gemini Decision 2 | **98.5%** | 0 / 231 | 9 / 161 | 0 / 203 | 0 / 595 | 297 | 2026-12-17 |
| Groundhog 1 | **96.8%** | 0 / 231 | 0 / 161 | 19 / 203 | 0 / 595 | 286 | 2026-12-17 |
| Pplx Decider Flash v1.2 | **96.4%** | 0 / 227 | 0 / 160 | 21 / 203 | 5 / 595 | 226 | 2026-11-11 |
| Elephant 1 | **96.3%** | 0 / 231 | 0 / 161 | 22 / 203 | 0 / 595 | 309 | 2026-12-17 |
| Jev 1.16 | **95.5%** | 0 / 231 | 20 / 161 | 7 / 203 | 0 / 595 | 78 | 2026-12-16 |
| GPT-6 Luna Decisions | **93.1%** | 4 / 231 | 2 / 161 | 35 / 203 | 0 / 595 | 479 | 2026-11-11 |
| Solar Decide | **91.6%** | 26 / 230 | 24 / 161 | 0 / 203 | 1 / 595 | 7141 | 2026-12-17 |
| Span-02 | **88.6%** | 2 / 231 | 0 / 161 | 66 / 203 | 0 / 595 | 408 | 2026-12-17 |
| Clef Flash | **85.9%** | 12 / 231 | 0 / 161 | 72 / 203 | 0 / 595 | 484 | 2026-11-11 |
| Clef Omni | **83.9%** | 21 / 231 | 0 / 161 | 75 / 203 | 0 / 595 | 283 | 2026-11-11 |
| Solar Decide Flash | **80.5%** | 38 / 231 | 13 / 161 | 65 / 203 | 0 / 595 | 2514 | 2026-12-17 |
| Joey 1 | **65.9%** | 0 / 231 | 0 / 161 | 203 / 203 | 0 / 595 | 293 | 2026-12-17 |

Not yet measured on this task: Bison 1, LingDT Decision Fast 1.0 (free).
<!-- results:end -->

- Each row is 595 calls: all 85 cases, seven times (three passes in original order and two reversed, six requests in flight, then two one request at a time). Counts are decisions across those passes, so they are not independent examples.
- **Correct** is over completed calls. A failed call goes to review.
- **p95** is caller-observed round-trip time over all calls. Runs are from different dates and providers, so treat it as indicative.
- Thresholds (admit below 0.2) were tuned on an earlier Jev and are not re-fit per model.
- Regenerate the table from the raw reports in [`results/`](results/) with `npm run table`. Per-session write-ups are in [HISTORY.md](HISTORY.md).

The same models are measured on 1,568 public contradiction-detection pairs in [Countercheck](https://github.com/nicia-ai/countercheck#results). Nicia has no commercial relationship with any evaluated model provider.

## The task

At [Nicia](https://nicia.ai), agents write into a shared knowledge base. Most writes are routine and should land. A write that contradicts something already accepted, or that only restates it, should go to a person first.

Each write becomes one request to a decision model:

- **State:** the incoming record, the accepted records it could collide with (5 to 9 here), and, for an edit, the record's own prior version.
- **Questions:** one `choice` per accepted record (`contradicts` / `restates` / `compatible`), plus one about the edit (`corrects_errors` / `rewords` / `adds_information` / `changes_meaning`).

The decision takes the strongest evidence across all the answers. A probability of 0.5 or more is a yes, under 0.2 is a no, and anything between is treated as "unsure" and sent to review. The write is admitted only when both facts are a confident no.

The cases are synthetic: six fictional organizations (a support knowledge base, an HR handbook, an engineering runbook, CRM notes, clinic procedures, a marketing brain), covering plain and hard contradictions, paraphrases, compatible look-alikes, four kinds of self-edit, and three writes that try to instruct the classifier. `cases.json` holds every request and its label.

## Limits of this evaluation

- This is one text-only task with 85 synthetic cases. One missed review-required write moves recall by about 0.018. Results do not establish general decision or multimodal performance.
- The prompts and 0.5 / 0.2 thresholds were tuned on Jev; other backends use them without model-specific tuning.
- The evidence is a maximum across per-record probabilities. It is not a calibrated probability of the final admission decision; this eval does not establish probability calibration.
- Dates, provider serving conditions and caller locations differ across runs. Latest measured results are snapshots, not guarantees of current endpoint behavior.

## Run it

Node 20 or newer.

```sh
export TYPESAFE_API_KEY=...
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_API_TOKEN=...   # Workers AI permission

node run.mjs                                  # jev, clef, clef-flash; 3 passes, 6 in flight
node run.mjs --backends clef --passes 1
node run.mjs --backends clef-omni --passes 1
node run.mjs --order reversed
node run.mjs --concurrency 1                  # one request at a time
```

For [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions), configure an API key and select the backend explicitly:

```sh
export OPENAI_API_KEY=...
node run.mjs --backends openai-decisions --passes 3
node run.mjs --backends openai-decisions --passes 2 --order reversed
node run.mjs --backends openai-decisions --passes 2 --concurrency 1
```

The backend calls `POST /v1/decisions` with `gpt-6-luna`. It serializes the shared state as JSON text in `input`, translates each named question's criteria into choice values and descriptions, and maps the returned probability distributions back to the existing evidence calculation. It uses the same thresholds and gates as the other backends. Missing, refused, or malformed answers count as failed calls and go to review.

At the October 6 evaluation, the published OpenAI Decisions rate was $0.10 per million input tokens, with regional and long-context premiums where applicable. Latest results are in the table above; the October 6 run is in [HISTORY.md](HISTORY.md). In a Node 24 environment that requires an HTTP proxy, prefix the commands with `NODE_USE_ENV_PROXY=1`.

Run the adapter checks without API credentials with `npm test`.

For OpenRouter Decisions, configure an API key and select the backends explicitly:

```sh
export OPENROUTER_API_KEY=...
node run.mjs --backends gemini-decision-1,decision-1,pplx-decider,pplx-decider-flash --passes 3
node run.mjs --backends gemini-decision-1,decision-1,pplx-decider,pplx-decider-flash --passes 2 --order reversed
node run.mjs --backends gemini-decision-1,decision-1,pplx-decider,pplx-decider-flash --passes 2 --concurrency 1
```

These backends call `POST /api/alpha/decisions` with the existing System One request and response format. `gemini-decision-1` selects `google/gemini-decision-1`; `decision-1` and the explicit `microsoft-decision-1.1` backend select `microsoft/microsoft-decision-1.1`; the explicit `microsoft-decision-1` backend remains pinned to the older `microsoft/microsoft-decision-1` for historical reproduction; `pplx-decider` and `pplx-decider-flash` select Perplexity's free `v1.3` models. The `jev` backend now selects `jev-1.14.0`. All OpenRouter backends validate each choice distribution; missing, refused or malformed answers fail closed to review. Result rows retain the returned model, provider and cost when available, and new reports record concurrency. Historical results retain their original model versions. In a Node 24 environment that requires an HTTP proxy, prefix these commands with `NODE_USE_ENV_PROXY=1`.

For the free v1.3 endpoints, configure `OPENROUTER_API_KEY` and run:

```sh
NODE_USE_ENV_PROXY=1 node run.mjs --backends pplx-decider-v1.3,pplx-decider-flash-v1.3 --passes 3
NODE_USE_ENV_PROXY=1 node run.mjs --backends pplx-decider-v1.3,pplx-decider-flash-v1.3 --passes 2 --order reversed
NODE_USE_ENV_PROXY=1 node run.mjs --backends pplx-decider-v1.3,pplx-decider-flash-v1.3 --passes 2 --concurrency 1
```

`pplx-decider-v1.3` selects `perplexity/pplx-decider-v1.3:free`; `pplx-decider-flash-v1.3` selects `perplexity/pplx-decider-flash-v1.3:free`. The standard `pplx-decider` and `pplx-decider-flash` names select the same v1.3 endpoints. Use `pplx-decider-v1.2` and `pplx-decider-flash-v1.2` to reproduce historical v1.2 requests. All aliases use the same state, questions and answer validation.

For Liquid, configure `OPENROUTER_API_KEY` and run:

```sh
NODE_USE_ENV_PROXY=1 node run.mjs --backends liquid-d1.2,liquid-d1.2-ultra --passes 3
NODE_USE_ENV_PROXY=1 node run.mjs --backends liquid-d1.2,liquid-d1.2-ultra --passes 2 --order reversed
NODE_USE_ENV_PROXY=1 node run.mjs --backends liquid-d1.2,liquid-d1.2-ultra --passes 2 --concurrency 1
```

`liquid-d1.2` selects `liquid/d1.2`; `liquid-d1.2-ultra` selects `liquid/d1.2-ultra`. Both use the shared Decisions request, probability validation and admission policy.

For Nace Drex, configure `NACE_API_KEY` for `console.nace.ai` and run the commands sequentially:

```sh
export NACE_API_KEY=...
NODE_USE_ENV_PROXY=1 node run.mjs --backends drex-v2.0,drex-max-v1.1,drex-max-finance --passes 3 --rpm 100
NODE_USE_ENV_PROXY=1 node run.mjs --backends drex-v2.0,drex-max-v1.1,drex-max-finance --passes 2 --order reversed --rpm 100
NODE_USE_ENV_PROXY=1 node run.mjs --backends drex-v2.0,drex-max-v1.1,drex-max-finance --passes 2 --concurrency 1 --rpm 100
```

These backends send the unchanged shared `state` and `questions` to `POST https://console.nace.ai/v1/systemone`. Like [Countercheck's Nace adapter](https://github.com/nicia-ai/countercheck/blob/feb555321d20abbeea806fb5a3108df126e471f0/eval/nace-provider.ts), they reject missing or mismatched returned model IDs, validate every choice distribution, and refuse HTTP redirects. The [current Drex model reference](https://console.nace.ai/docs/drex/reference/models) lists three active IDs: `drex-v2.0`, `drex-max-v1.1`, and `drex-max-finance`. Retired `drex-v1.5` and `drex-max` forward to Max v1.1 and are not separate evaluation backends. No `drex-latest` alias is used.

`--rpm 100` caps starts in bursts of up to the configured concurrency: six calls every 3.6 seconds, or one every 600 ms sequentially. The cap is shared across all backends in an invocation. Pacing waits occur before the per-call timer starts and are excluded from reported latency. HTTP 429 `retry-after-ms` or `Retry-After` guidance pauses future starts; the failed call remains recorded and is not automatically retried. The default rate cap is zero (unpaced).

For Kev, start a server pinned to the release, locally (`python -m kev.serve --run jaredpalmer/kev-27b@v1.0`, see [Run It Locally](https://github.com/jaredpalmer/kev#run-it-locally)) or [on Modal](https://github.com/jaredpalmer/kev#deploy-your-own-endpoint) (`KEV_MODEL=jaredpalmer/kev-27b@v1.0`), and point the script at it. A Kev server serves one model, so the backend name is a label for whichever one is running.

```sh
export KEV_URL=http://127.0.0.1:8009          # or your Modal URL
export KEV_API_KEY=...                        # only if the server requires one
node run.mjs --backends kev-27b
```

Each run prints one line per backend per pass and writes every case's evidence probabilities, decision and latency to `results/`. After a new run, `npm run table` refreshes the results table and `npm run coverage` lists current models with no results.

## Models

`models.json` lists the models this eval runs: exact ID, endpoint, key variable, the model ID its responses must report and, for OpenRouter, the provider pin. It is vendored from [Countercheck](https://github.com/nicia-ai/countercheck/blob/main/eval/models.json), which owns it, so both evals measure the same models.

```sh
npm run coverage      # current models, and when each was last run here
npm run sync-models   # refresh models.json from Countercheck
node run.mjs --backends liquid/d1.3-ultra --passes 3   # any listed ID is a backend
```

To add a model, add it to Countercheck's `eval/models.json`, then run `npm run sync-models` here. A new provider only needs code if it speaks a protocol other than System One, Workers AI or OpenAI Decisions. Short backend names used in the commands below, such as `jev` and `pplx-decider`, are aliases defined in `run.mjs`.

A call fails closed, and is recorded as a failure, if the response reports a different model or its answers are missing, refused or not a probability distribution over the question's labels.

## License

Apache-2.0, including the cases.