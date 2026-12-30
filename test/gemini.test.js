import test from 'node:test';
import assert from 'node:assert/strict';
import { gemini } from '../server/gemini.js';
import { TOOLS, compare } from '../src/agent.js';
import { createCase } from '../src/ledger.js';

// Use a recognizable dummy key to check where credentials appear.
const fake = { GEMINI_API_KEY: 'test-only-no-network' };
// Start with separate system and user messages to test Gemini's role mapping.
const start = [
  { role: 'system', content: '核验' },
  { role: 'user', content: '贷款 A' },
];
// Supply all tool schemas here to cover the adapter's handling of parameterless calls.
const required = { tools: TOOLS, mode: 'required' };
// Build a Gemini-shaped response with predictable usage and a configurable stop reason.
const answer = (parts, finishReason = 'STOP') =>
  Response.json({
    candidates: [{ content: { role: 'model', parts }, finishReason }],
    usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, thoughtsTokenCount: 2 },
  });

// Send two tool results back in reverse order to expose incorrect positional matching.
test('Gemini maps required functions, restores signed parallel and sequential calls, then disables tools', async (t) => {
  // Preserve the original model parts, including a signature and a call without an ID.
  const signed = [
    { thought: true, text: 'private summary' },
    {
      functionCall: { id: 'c1', name: 'trace_drawdown', args: { application_id: 'R-629' } },
      thoughtSignature: 'opaque1',
    },
    { functionCall: { name: 'reconcile_principal' } },
  ];
  // Follow the parallel calls with a signed lookup in a separate turn.
  const next = [
    {
      functionCall: { id: 'c3', name: 'read_loan_document', args: { document_id: 'M05' } },
      thoughtSignature: 'opaque2',
    },
  ];
  // Capture each outgoing body and check that all requests reuse the caller's signal.
  const requests = [];
  // Check that the provider forwards the original cancellation signal to fetch.
  const signal = new AbortController().signal;
  // Intercept the POSTs and return two tool selections followed by a split text answer.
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
  // Create the adapter and a mutable conversation for all three provider turns.
  const api = gemini(fake);
  // Extend a copy of the opening conversation with the tool selection and replies.
  const messages = [...start];
  // Inspect the first translation from required tool mode to Gemini's ANY mode.
  const first = await api.complete({ messages, signal, ...required });
  assert.equal(api.name, 'Gemini');
  assert.equal(requests[0].generationConfig.maxOutputTokens, 2048);
  assert.deepEqual(requests[0].systemInstruction, { parts: [{ text: '核验' }] });
  assert.deepEqual(requests[0].contents, [{ role: 'user', parts: [{ text: '贷款 A' }] }]);
  assert.equal(requests[0].toolConfig.functionCallingConfig.mode, 'ANY');
  // Compare the schemas for a parameterized search and a parameterless calculation.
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
  // The adapter must reconstruct responses in the original call order using their IDs.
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
  // Disable new tools while retaining the earlier calls and their evidence.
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

// Trace which private metadata crosses the adapter boundary in a full comparison.
test('paired experiment keeps signed Gemini metadata and credentials out of public output', async (t) => {
  // Count the intercepted provider turns and inspect their contents in memory.
  const mock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    // Use declarations and history length to distinguish selection, direct reply and follow-up.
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
  // Run the comparison with a prefixed model name and inspect the public result.
  const api = gemini({ ...fake, GEMINI_MODEL: 'models/gemini-3.8-flash' });
  // Inspect the complete paired run for leaked provider-only metadata.
  const result = await compare(api, createCase());
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.direct.answer, '直接回答');
  assert.equal(result.harness.answer, '待核');
  assert.equal(mock.mock.callCount(), 3);
  assert.doesNotMatch(JSON.stringify(result), /geminiParts|opaque|test-only-no-network/);
});

// Local validation should reject bad configuration or unpaired tool results immediately.
test('invalid configuration, cancellation or mismatched tool history fail before fetch', async (t) => {
  // Fail on any attempted network request, including one with an invalid model name.
  const mock = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  assert.throws(() => gemini({ ...fake, GEMINI_MODEL: 'bad?model' }), /模型名称/);
  await assert.rejects(gemini({}).complete({ messages: start, mode: 'none' }), /GEMINI_API_KEY/);
  // Use valid settings to isolate cancellation and history errors.
  const api = gemini(fake);
  await assert.rejects(api.complete({ messages: start, mode: 'none', signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  // Supply a signed request with a known ID, then omit or mismatch its result.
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

// Distinguish an HTTP failure from unreadable, blocked and truncated model output.
test('Gemini hides upstream errors, refuses incomplete responses and does not retry', async (t) => {
  // Queue one response for each failure so an unexpected retry shifts the sequence.
  const replies = [
    new Response('sensitive upstream text', { status: 429 }),
    new Response('not json'),
    Response.json({ promptFeedback: { blockReason: 'SAFETY' } }),
    answer([{ text: 'partial' }], 'MAX_TOKENS'),
  ];
  // Return exactly one queued response per intercepted request.
  const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  // Repeat the same answer-only call to isolate the effect of each response.
  const complete = () => gemini(fake).complete({ messages: start, mode: 'none' });
  await assert.rejects(complete(), { status: 429, message: 'Gemini HTTP 429' });
  await assert.rejects(complete(), /无效的 Gemini 响应/);
  await assert.rejects(complete(), /完整答复/);
  await assert.rejects(complete(), /完整答复/);
  assert.equal(mock.mock.callCount(), 4);
});
