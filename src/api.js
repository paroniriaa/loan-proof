import { resolveCase } from './case.js';
import { compare } from './agent.js';

export async function handle(request, provider) {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path === '/api/health')
    return Response.json({ ok: true, provider: provider.name, model: provider.model });
  if (request.method !== 'POST' || !['/api/case', '/api/review'].includes(path))
    return Response.json({ error: '不存在的接口' }, { status: 404 });
  let snapshot;
  try {
    const raw = await request.text();
    if (raw.length > 1024) throw Error();
    const body = JSON.parse(raw);
    if (Object.keys(body).length !== 1) throw Error();
    snapshot = resolveCase(body.actions);
  } catch {
    return Response.json({ error: '不接受此操作或材料版本' }, { status: 400 });
  }
  if (path === '/api/case') return Response.json(snapshot);
  try {
    const result = await compare(
      provider,
      snapshot.state,
      AbortSignal.any([request.signal, AbortSignal.timeout(85000)]),
    );
    return Response.json(result);
  } catch (e) {
    const message =
      e.name === 'TimeoutError'
        ? '推理超时，请重试'
        : '本轮模型调用未完成，请重试或查看已验证的实测记录';
    console.warn(
      'review failed',
      e.name,
      e.status ?? '-',
      String(e.message)
        .slice(0, 120)
        .replace(/AIza[\w-]+/g, '[redacted]'),
    );
    return Response.json({ error: message }, { status: 502 });
  }
}
