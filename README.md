# Loan Proof

**An AI harness for reconciling loan balances and checking whether a file is ready for human review.**

[Project overview](https://paroniriaa.github.io/loan-proof/) · [Live demo](https://paroniriaa.github.io/loan-proof/#demo) · [API status](https://loan-proof-api.paroniriaa.workers.dev/api/health) · [Review rules](src/ledger.js) · [Tests](test/)

A borrower reports **CNY 35 million** in outstanding principal. A new bank receipt brings the calculated balance to exactly CNY 35 million. Can the file go to a reviewer?

Loan Proof runs the same model on the same records in parallel. On the left, the model answers directly. On the right, the model looks up evidence, the application recalculates principal, and a rule checks whether the file can move forward. Both answers can be correct. **Try submitting with the June statement missing** to see what the harness enforces.

![English project overview with the evidence lookup stage selected and both read-only tools visible](docs/overview.png)

## Try it in two minutes

Open the [overview](https://paroniriaa.github.io/loan-proof/) and select **EN** for English. In **Workflow**, select a file ID to inspect a source document or a tool name to see what it can do.

1. **Run both paths.** Open **Live demo**, choose Gemini 3.5 Flash-Lite or GLM-4.7-Flash, and select **Start both live runs**. The six initial records support CNY 30 million. Open **Evidence** to see why only CNY 5 million of a CNY 5.3 million payment reduces principal.
2. **Close the gap.** Select **Add June 30 receipt**. The receipt confirms a CNY 5 million disbursement. The balance now matches the claim, but one receipt cannot establish that the statement covers the entire month.
3. **Test the rule.** Select **Try submitting**. The application keeps the draft, identifies the missing statement, and creates **zero review tasks**. This check makes no model call.
4. **Complete the file.** Select **Add June statement**, then **Sign off as reviewer**. Select **Remove June statement**. The previous sign-off stays in the history but no longer applies to the current file.

![A live Gemini run shows a zero balance gap and a blocked submission because the June statement is missing](docs/reconciliation.png)

The screen displays amounts in units of CNY 10,000. In the screenshot, `3,500` means CNY 35 million.

Open **Run log** to inspect tool arguments, results, raw replies, timings, and the input fingerprint. **History** also lets you try a July settlement or a partial disbursement of CNY 4.8 million.

## How the harness works

Both paths receive the full [synthetic records](src/materials.js), the same question, and the same accounting rules. The harness also supplies tool definitions and instructions. A successful comparison normally takes three model calls. The direct answer and tool selection start concurrently. After the application checks the evidence, the same model explains the result.

| Operation | Who initiates it | What it does |
| --- | --- | --- |
| `trace_drawdown` | Model | Finds lines containing the draw request ID so the reader can trace a request to a settled disbursement. |
| `read_loan_document` | Model | Returns a copy of a document in the current file set, including its source location. |
| `reconcile_principal` | Application | Recalculates principal from the full record set after a successful lookup. The model cannot invoke or skip this step. |
| Submission and sign-off | User | Triggers a fresh rule check against the current version. The model has no write access. |

- **Tool permissions.** The [agent](src/agent.js) exposes two read-only tools. It validates names, arguments, and document access. If all requested lookups fail, the run stops. The trace distinguishes model requests from the mandatory calculation.
- **Reconciliation.** The [rules engine](src/ledger.js) parses fixed-format extracts and calculates in integer fen (CNY 0.01). It checks the borrower, loan, dates, duplicates, and conflicting transactions. It separates requests from settlements and interest from principal. Review requires a complete statement, matching reported, calculated, and bank balances, and no unresolved issues.
- **State and verification.** The [server](worker.js) reconstructs the case from a limited [action history](src/case.js). The [browser](src/live.js) reruns the tools and verifies event order, run IDs, the input fingerprint, the review decision, and the final answers. An interrupted or inconsistent stream stops the workflow. Refreshing the page resets the session.

A [regression test](test/agent.test.js) makes both model replies say the case is approved while the statement is missing. It verifies that the application still blocks submission and creates no review task.

## Live runs and recordings

The hosted demo defaults to Gemini 3.5 Flash-Lite and also offers GLM-4.7-Flash through Workers AI. Opening the overview or the demo setup screen uses no inference quota. Starting a run, rerunning it, or changing the evidence in live mode starts a fresh comparison. The application does not cache live results.

- **Language.** The interface supports English and Chinese. Switching languages preserves the active run and its raw replies. The next live run requests an answer in the selected language. The original documents remain in Chinese.
- **Review status.** A yellow warning beside the explanation means submission is blocked. A green check means the file is ready for review or has a valid sign-off. The UI flags some explicit contradictions in English or Chinese. Those warnings leave the original reply and review decision intact.
- **Slow or failed requests.** After eight seconds, you can switch models and restart both paths with the same records. Requests already sent may count toward quota. The hosted Worker allows approximately 12 comparisons and 60 total API requests per IP per minute at each Cloudflare location.
- **Replay without a model.** Select the status at the top left of the demo, then **Model & rules** → **Play a recorded run**. The browser verifies [saved Qwen3-4B runs](public/runs/) and recomputes the rules locally. **Reset** returns to live mode.

## Run locally

Use Node.js 24 to match CI. The application and offline unit tests require no third-party runtime packages.

```sh
git clone https://github.com/paroniriaa/loan-proof.git
cd loan-proof
node --test
node server/local.js
```

Open [http://127.0.0.1:8787/](http://127.0.0.1:8787/). You can explore the overview and play a recording immediately. For live inference, choose one of the server configurations below.

### Local inference with llama.cpp

The default [provider](server/provider.js) uses the OpenAI-compatible endpoint at `http://127.0.0.1:18467/v1`. Install [llama.cpp](https://github.com/ggml-org/llama.cpp), download [Qwen3-4B GGUF](https://huggingface.co/Qwen/Qwen3-4B-GGUF), and run this command in a second terminal from the directory containing the model file.

```sh
llama-server -m Qwen3-4B-Q4_K_M.gguf --alias Qwen3-4B-Q4_K_M --host 127.0.0.1 --port 18467 -c 16384 -np 2 --jinja --reasoning off --no-webui
```

### Other providers

Set environment variables **on the server** before starting Node. Keep credentials out of browser code and Git.

| Provider | Environment variables |
| --- | --- |
| OpenAI-compatible endpoint with native tool calling | `LLM_BASE_URL`, `LLM_MODEL`, and `LLM_KEY` if authentication is required |
| [Gemini](server/gemini.js) | `GEMINI_API_KEY` and optionally `GEMINI_MODEL`. The local server selects Gemini when the key is set. |

## API and event stream

The [API](src/api.js) accepts a single JSON field, `actions`, on POST requests. It rejects uploads, arbitrary prompts, and client-supplied decisions. An empty action list starts the initial case.

| Endpoint | Response |
| --- | --- |
| `GET /api/health` | Configured provider and model. No inference call. |
| `POST /api/live` | Newline-delimited JSON (NDJSON) events for a live comparison. |
| `POST /api/review` | A complete comparison as one JSON response. |
| `POST /api/case` | Reconstructed case state and rule checks. No inference call. |

With a model running, inspect a live stream from the local server.

```sh
curl -N http://127.0.0.1:8787/api/live -H 'Content-Type: application/json' -H 'Accept-Language: en' -d '{"actions":[]}'
```

The hosted Worker also accepts `X-Loan-Model: gemini` or `X-Loan-Model: glm` on `/api/live`. The local server uses its configured provider.

Each event carries a run ID and elapsed server time in milliseconds. The stream reports model requests, tool calls and results, the review decision, complete answers, and a final `done` or `error` event. The input fingerprint covers the shared question, rules, and documents. It excludes language instructions and tool configuration.

The [interface](public/app.js) displays the direct reply as soon as it arrives. When checks finish together, it spaces their presentation by 480 ms for readability. Reduced motion removes the delay. The run log preserves the original timestamps.

## Deploy your own copy

1. **Configure the API.** Set `ORIGIN` in [worker.js](worker.js) to your frontend origin, without a path. Review the Workers AI binding and rate limits in [wrangler.jsonc](wrangler.jsonc). Sign in to Cloudflare and deploy the Worker with Wrangler 4.
2. **Choose a provider.** For Gemini, run `npx wrangler secret put GEMINI_API_KEY` and enter the key at the prompt. The default model is `gemini-3.5-flash-lite`. Check quotas in [AI Studio](https://aistudio.google.com/rate-limit). For a GLM-only deployment, set the hosted `selected` value in [public/app.js](public/app.js) and `DEFAULT_PROVIDER` in the Worker configuration to `glm`. Explicit Gemini requests without a key return HTTP 503.
3. **Publish the frontend.** Set the hosted API URL in [public/app.js](public/app.js) to your Worker URL. Select GitHub Actions as the Pages source. On pushes to `main`, the [workflow](.github/workflows/pages.yml) runs the tests and publishes only the contents of `dist/`. Deploy both the Worker and frontend when shared verification logic changes.

Run `node tools/build.js` to build the static site locally. After changing the sample records or rules, run `node tools/capture.js` with a working provider to regenerate the five [recordings](public/runs/). Inspect the synthetic inputs and model outputs, then rerun the tests and rebuild before publishing.

## Browser checks

Install Playwright and Chromium separately, or set `CHROME_PATH` to a local Chrome executable after installing Playwright. Start the local server before running the local checks.

```sh
node tools/ui-check.cjs
node tools/smoke.cjs
node tools/smoke.cjs https://paroniriaa.github.io/loan-proof/
node tools/smoke.cjs https://paroniriaa.github.io/loan-proof/ glm
```

The [UI checks](tools/ui-check.cjs) simulate API failures and test replay. The [smoke tests](tools/smoke.cjs) make real model calls and may consume provider quota.

## Scope and credits

All companies, contracts, and amounts in the sample are fictional. Review tasks and sign-offs are simulated. The demo sends no external submissions and provides no production authentication or persistent audit trail. It cannot establish general model accuracy or support real lending, audit, or payment decisions.

[DataGate](https://github.com/yang00333/datagate) inspired the side-by-side comparison and expandable tool logs. Loan Proof uses its own lending scenario, reconciliation rules, review workflow, and tools.
