import { resolveCase } from './case.js';
import { compare } from './agent.js';

function publicError(error, english = false) {
  if (error?.name === 'TimeoutError')
    return english ? 'The run timed out. Please retry.' : '推理超时，请重试';
  if (error?.name === 'AbortError') return english ? 'The run was cancelled.' : '本轮核验已取消。';
  return english
    ? 'The comparison did not finish. Retry or view a recorded run.'
    : '本轮模型调用未完成，请重试或查看已验证的实测记录';
}

function live(request, provider, state) {
  const runId = crypto.randomUUID();
  const started = performance.now();
  const encoder = new TextEncoder();
  const english = request.headers.get('Accept-Language') === 'en';
  const disconnect = new AbortController();
  const signal = AbortSignal.any([request.signal, disconnect.signal, AbortSignal.timeout(85000)]);
  let closed = false;
  const body = new ReadableStream({
    start(stream) {
      const abort = () => fail(signal.reason);
      function emit(type, data) {
        if (closed) return;
        const ms = Math.round(performance.now() - started);
        stream.enqueue(encoder.encode(JSON.stringify({ type, runId, ms, ...data }) + '\n'));
        if (type === 'error' || type === 'done') {
          closed = true;
          signal.removeEventListener('abort', abort);
          stream.close();
        }
      }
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
        .then((run) => emit('done', { run }))
        .catch(fail);
    },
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

export async function handle(request, provider) {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path === '/api/health')
    return Response.json({ ok: true, provider: provider.name, model: provider.model });
  if (request.method !== 'POST' || !['/api/case', '/api/review', '/api/live'].includes(path))
    return Response.json({ error: '不存在的接口' }, { status: 404 });
  let snapshot;
  try {
    const raw = await request.text();
    if (raw.length > 1024) throw Error();
    const body = JSON.parse(raw);
    if (!Object.hasOwn(body, 'actions') || Object.keys(body).length !== 1) throw Error();
    snapshot = resolveCase(body.actions);
  } catch {
    return Response.json({ error: '不接受此操作或材料版本' }, { status: 400 });
  }
  if (path === '/api/case') return Response.json(snapshot);
  if (path === '/api/live') return live(request, provider, snapshot.state);
  try {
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
