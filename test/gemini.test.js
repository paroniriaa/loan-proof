import test from 'node:test';
import assert from 'node:assert/strict';
import { gemini } from '../server/gemini.js';
import { TOOLS, compare } from '../src/agent.js';
import { createCase } from '../src/ledger.js';

const fake = { GEMINI_API_KEY: 'test-only-no-network' };
const start = [
  { role: 'system', content: '核验' },
  { role: 'user', content: '贷款 A' },
];
const required = { tools: TOOLS, mode: 'required' };
const answer = (parts, finishReason = 'STOP') =>
  Response.json({
    candidates: [{ content: { role: 'model', parts }, finishReason }],
    usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, thoughtsTokenCount: 2 },
  });

test('Gemini maps required functions, restores signed parallel and sequential calls, then disables tools', async (t) => {
  const signed = [
    { thought: true, text: 'private summary' },
    {
      functionCall: { id: 'c1', name: 'trace_drawdown', args: { application_id: 'R-629' } },
      thoughtSignature: 'opaque1',
    },
    { functionCall: { name: 'reconcile_principal' } },
  ];
  const next = [
    {
      functionCall: { id: 'c3', name: 'read_loan_document', args: { document_id: 'M05' } },
      thoughtSignature: 'opaque2',
    },
  ];
  const requests = [];
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(
      url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['x-goog-api-key'], fake.GEMINI_API_KEY);
    assert.equal(options.signal, signal);
    assert.ok(!options.body.includes(fake.GEMINI_API_KEY));
    requests.push(JSON.parse(options.body));
    return answer(
      [signed, next, [{ text: '金额' }, { text: '待核', thoughtSignature: 'opaque3' }]][
        requests.length - 1
      ],
    );
  });
  const api = gemini(fake);
  const messages = [...start];
  const first = await api.complete({ messages, signal, ...required });
  assert.equal(api.name, 'Gemini');
  assert.equal(requests[0].generationConfig.maxOutputTokens, 2048);
  assert.deepEqual(requests[0].systemInstruction, { parts: [{ text: '核验' }] });
  assert.deepEqual(requests[0].contents, [{ role: 'user', parts: [{ text: '贷款 A' }] }]);
  assert.equal(requests[0].toolConfig.functionCallingConfig.mode, 'ANY');
  const declarations = requests[0].tools[0].functionDeclarations;
  assert.deepEqual(declarations[0].parametersJsonSchema, TOOLS[0].function.parameters);
  assert.equal(declarations[2].parametersJsonSchema, undefined);
  assert.equal(first.content, '');
  assert.deepEqual(first.tool_calls[0], {
    id: 'c1',
    type: 'function',
    function: { name: 'trace_drawdown', arguments: '{"application_id":"R-629"}' },
  });
  assert.equal(first.tool_calls[1].function.arguments, '{}');
  assert.ok(first.tool_calls[1].id);
  messages.push(
    { ...first, role: 'assistant' },
    { role: 'tool', tool_call_id: first.tool_calls[1].id, content: '{"gap":500}' },
    { role: 'tool', tool_call_id: 'c1', content: '{"matches":[]}' },
  );
  const second = await api.complete({ messages, signal, ...required });
  assert.deepEqual(requests[1].contents.slice(1), [
    { role: 'model', parts: signed },
    {
      role: 'user',
      parts: [
        { functionResponse: { id: 'c1', name: 'trace_drawdown', response: { matches: [] } } },
        { functionResponse: { name: 'reconcile_principal', response: { gap: 500 } } },
      ],
    },
  ]);
  messages.push(
    { ...second, role: 'assistant' },
    { role: 'tool', tool_call_id: 'c3', content: '原件文字' },
    { role: 'user', content: '请作答' },
  );
  const final = await api.complete({ messages, signal, mode: 'none' });
  assert.equal(requests[2].tools, undefined);
  assert.equal(requests[2].toolConfig, undefined);
  assert.deepEqual(requests[2].contents.slice(0, 3), requests[1].contents);
  assert.deepEqual(requests[2].contents.slice(3), [
    { role: 'model', parts: next },
    {
      role: 'user',
      parts: [
        {
          functionResponse: { id: 'c3', name: 'read_loan_document', response: { result: '原件文字' } },
        },
        { text: '请作答' },
      ],
    },
  ]);
  assert.deepEqual(final.usage, { prompt_tokens: 50, completion_tokens: 10 });
  assert.equal(final.content, '金额待核');
  assert.equal(final.tool_calls, undefined);
});

test('paired experiment keeps signed Gemini metadata and credentials out of public output', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { tools, contents } = JSON.parse(options.body);
    if (tools)
      return answer([
        {
          functionCall: { name: 'trace_drawdown', args: { application_id: 'R-629' } },
          thoughtSignature: 'opaque',
        },
      ]);
    if (contents.length === 1) return answer([{ text: '直接回答' }]);
    assert.equal(contents[1].parts[0].thoughtSignature, 'opaque');
    assert.equal(contents[2].parts[0].functionResponse.response.application, 'R-629');
    return answer([{ text: '待核' }]);
  });
  const api = gemini({ ...fake, GEMINI_MODEL: 'models/gemini-3.8-flash' });
  const result = await compare(api, createCase());
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.direct.answer, '直接回答');
  assert.equal(result.harness.answer, '待核');
  assert.equal(mock.mock.callCount(), 3);
  assert.doesNotMatch(JSON.stringify(result), /geminiParts|opaque|test-only-no-network/);
});

test('invalid configuration, cancellation or mismatched tool history fail before fetch', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  assert.throws(() => gemini({ ...fake, GEMINI_MODEL: 'bad?model' }), /模型名称/);
  await assert.rejects(gemini({}).complete({ messages: start, mode: 'none' }), /GEMINI_API_KEY/);
  const api = gemini(fake);
  await assert.rejects(api.complete({ messages: start, mode: 'none', signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  const signed = {
    role: 'assistant',
    geminiParts: [{ functionCall: { name: 'x', id: 'c' }, thoughtSignature: 's' }],
    tool_calls: [{ id: 'c', function: { name: 'x' } }],
  };
  await assert.rejects(api.complete({ messages: [...start, signed], mode: 'none' }), /数量不符/);
  await assert.rejects(
    api.complete({
      messages: [...start, signed, { role: 'tool', tool_call_id: 'other', content: '{}' }],
      mode: 'none',
    }),
    /请求不符/,
  );
  assert.equal(mock.mock.callCount(), 0);
});

test('Gemini hides upstream errors, refuses incomplete responses and does not retry', async (t) => {
  const replies = [
    new Response('sensitive upstream text', { status: 429 }),
    new Response('not json'),
    Response.json({ promptFeedback: { blockReason: 'SAFETY' } }),
    answer([{ text: 'partial' }], 'MAX_TOKENS'),
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  const complete = () => gemini(fake).complete({ messages: start, mode: 'none' });
  await assert.rejects(complete(), { status: 429, message: 'Gemini HTTP 429' });
  await assert.rejects(complete(), /无效的 Gemini 响应/);
  await assert.rejects(complete(), /完整答复/);
  await assert.rejects(complete(), /完整答复/);
  assert.equal(mock.mock.callCount(), 4);
});
