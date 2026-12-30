import { resolveCase } from './case.js';
import { compare } from './agent.js';

// Translate failures into safe client messages without exposing the provider's error body.
function publicError(error, english = false) {
  if (error?.name === 'TimeoutError')
    return english ? 'The run timed out. Please retry.' : '推理超时，请重试';
  if (error?.name === 'AbortError') return english ? 'The run was cancelled.' : '本轮核验已取消。';
  return english
    ? 'The comparison did not finish. Retry or view a recorded run.'
    : '本轮模型调用未完成，请重试或查看已验证的实测记录';
}

// Stream one comparison as newline-delimited JSON while the two paths run in parallel.
function live(request, provider, state) {
  // Give every event in this pair the same ID and monotonic time origin.
  const runId = crypto.randomUUID();
  // Measure every event from this common monotonic start time.
  const started = performance.now();
  // Encode each complete event as UTF-8 before writing it to the response.
  const encoder = new TextEncoder();
  // Only the exact value "en" switches model instructions and errors to English.
  const english = request.headers.get('Accept-Language') === 'en';
  // Combine reader cancellation, client disconnects and the 85-second deadline.
  const disconnect = new AbortController();
  // Stop both paths on client disconnect, reader cancellation or timeout.
  const signal = AbortSignal.any([request.signal, disconnect.signal, AbortSignal.timeout(85000)]);
  // Ignore late callbacks once a terminal event or reader cancellation ends the stream.
  let closed = false;
  // Return the readable side immediately so progress can arrive before the final answers.
  const body = new ReadableStream({
    // Announce the selected provider and launch the comparison as soon as the stream opens.
    start(stream) {
      // Route aborts through the same error event as model failures.
      const abort = () => fail(signal.reason);
      // Write one event per line and close the stream after the first terminal event.
      function emit(type, data) {
        if (closed) return;
        // Report elapsed server time independently of any browser animation delays.
        const ms = Math.round(performance.now() - started);
        stream.enqueue(encoder.encode(JSON.stringify({ type, runId, ms, ...data }) + '\n'));
        if (type === 'error' || type === 'done') {
          closed = true;
          signal.removeEventListener('abort', abort);
          stream.close();
        }
      }
      // Distinguish an upstream quota error even after the HTTP response has started.
      function fail(error) {
        emit('error', {
          message: publicError(error, english),
          ...(error?.status === 429 ? { code: 'quota' } : {}),
        });
      }

      emit('start', { model: provider.model, provider: provider.name });
      if (signal.aborted) return abort();
      // Close even if a provider ignores the abort and never resolves.
      signal.addEventListener('abort', abort, { once: true });
      // Do not return the pending comparison from start. Consumers must be able
      // to read each event while the two provider requests are still in flight.
      compare(provider, state, signal, { runId, emit, english })
        // Only a successful pair produces a done event with the full run.
        .then((run) => emit('done', { run }))
        .catch(fail);
    },
    // Stop both model paths when the reader abandons the response.
    cancel() {
      closed = true;
      disconnect.abort();
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// Share case reconstruction and comparison routes between Node and the Worker.
export async function handle(request, provider) {
  // The health route reports configuration without making a model call.
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path === '/api/health')
    return Response.json({ ok: true, provider: provider.name, model: provider.model });
  if (request.method !== 'POST' || !['/api/case', '/api/review', '/api/live'].includes(path))
    return Response.json({ error: '不存在的接口' }, { status: 404 });
  // Rebuild the case and audit result on the server for each POST route.
  let snapshot;
  try {
    // Bound the decoded string length before parsing the action history.
    const raw = await request.text();
    if (raw.length > 1024) throw Error();
    // Accept only actions so callers cannot supply documents or approval decisions.
    const body = JSON.parse(raw);
    if (!Object.hasOwn(body, 'actions') || Object.keys(body).length !== 1) throw Error();
    snapshot = resolveCase(body.actions);
  } catch {
    return Response.json({ error: '不接受此操作或材料版本' }, { status: 400 });
  }
  // Case reads skip inference and live requests start streaming immediately.
  if (path === '/api/case') return Response.json(snapshot);
  if (path === '/api/live') return live(request, provider, snapshot.state);
  try {
    // The review route waits for both answers and can still return HTTP 502 on failure.
    const result = await compare(
      provider,
      snapshot.state,
      AbortSignal.any([request.signal, AbortSignal.timeout(85000)]),
    );
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: publicError(e) }, { status: 502 });
  }
}
