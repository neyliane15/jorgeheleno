import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createNota, parseAiJson, mapAnthropicError, DEFAULT_MODEL } from '../lib/nota.js';
import { ApiError } from '../lib/errors.js';

// Cliente falso no formato do SDK: c.beta.messages.create(params). Nunca chama a API de verdade.
function fakeClient(respond) {
  const calls = [];
  return {
    calls,
    beta: { messages: { create: async (params) => { calls.push(params); return respond(params); } } },
  };
}
const msg = (texts, stop_reason = 'end_turn') => ({
  stop_reason,
  content: texts.map((t) => (typeof t === 'string' ? { type: 'text', text: t } : t)),
});
const img = { media_type: 'image/png', data: 'iVBORw0KGgo=' };

describe('parseAiJson', () => {
  test('cercas de código, texto em volta, blocos juntados', () => {
    assert.deepEqual(parseAiJson('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseAiJson('```\n{"a":{"b":[1,2]}}\n```'), { a: { b: [1, 2] } });
    assert.deepEqual(parseAiJson('Aqui está:\n```JSON\n{"itens":[]}\n``` pronto.'), { itens: [] });
    assert.deepEqual(parseAiJson('  {"x":"}"}  '), { x: '}' });
  });
  test('falhas → ApiError 502 bad_ai_output', () => {
    for (const t of ['', 'sem json', '{quebrado', '```json\n{"a":}\n```', '[1,2]', null]) {
      assert.throws(() => parseAiJson(t), (e) => e instanceof ApiError && e.status === 502 && e.code === 'bad_ai_output', String(t));
    }
  });
});

describe('createNota', () => {
  test('sem apiKey → enabled=false e read lança 503', async () => {
    const n = createNota({});
    assert.equal(n.enabled, false);
    await assert.rejects(n.read({ prompt: 'x' }), (e) => e.status === 503 && e.code === 'unavailable');
  });

  test('monta a requisição exatamente como a especificação', async () => {
    const c = fakeClient(() => msg(['```json\n{"fornecedor":', '"X","itens":[]}\n```']));
    const n = createNota({ apiKey: 'sk-test', client: c });
    assert.equal(n.enabled, true);
    const out = await n.read({ prompt: 'leia', images: [img, { media_type: 'image/jpeg', data: 'AAAA' }] });
    assert.deepEqual(out, { fornecedor: 'X', itens: [] });
    const p = c.calls[0];
    assert.equal(p.model, DEFAULT_MODEL);
    assert.equal(DEFAULT_MODEL, 'claude-opus-5-5');
    assert.equal(p.max_tokens, 16000);
    assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(p.fallbacks, 'default');
    assert.deepEqual(p.output_config, { effort: 'medium' });
    assert.ok(!('thinking' in p) && !('temperature' in p));
    assert.deepEqual(p.messages, [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.data } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
        { type: 'text', text: 'leia' },
      ],
    }]);
  });

  test('modelo vem de ANTHROPIC_MODEL quando informado', async () => {
    const c = fakeClient(() => msg(['{"a":1}']));
    await createNota({ apiKey: 'k', model: 'claude-sonnet-5-5', client: c }).read({ prompt: 'x' });
    assert.equal(c.calls[0].model, 'claude-sonnet-5-5');
  });

  test('ignora blocos que não são texto (thinking, fallback)', async () => {
    const c = fakeClient(() => msg([{ type: 'thinking', thinking: '' }, { type: 'fallback' }, '{"ok":', 'true}']));
    assert.deepEqual(await createNota({ apiKey: 'k', client: c }).read({ prompt: 'x' }), { ok: true });
  });

  test('refusal → 502 refused (antes de ler o conteúdo)', async () => {
    const c = fakeClient(() => msg(['{"a":1}'], 'refusal'));
    await assert.rejects(createNota({ apiKey: 'k', client: c }).read({ prompt: 'x' }), (e) => e.status === 502 && e.code === 'refused');
  });

  test('saída sem JSON → 502 bad_ai_output', async () => {
    const c = fakeClient(() => msg(['não li nada']));
    await assert.rejects(createNota({ apiKey: 'k', client: c }).read({ prompt: 'x' }), (e) => e.code === 'bad_ai_output');
  });

  test('erros tipados do SDK são mapeados', async () => {
    const H = new Headers();
    const cases = [
      [new Anthropic.RateLimitError(429, undefined, 'rl', H), 429, 'TOO_MANY_ATTEMPTS_TRY_LATER'],
      [new Anthropic.AuthenticationError(401, undefined, 'auth', H), 503, 'unavailable'],
      [new Anthropic.PermissionDeniedError(403, undefined, 'perm', H), 503, 'unavailable'],
      [new Anthropic.BadRequestError(400, undefined, 'bad', H), 400, 'invalid-argument'],
      [new Anthropic.OverloadedError(529, undefined, 'over', H), 503, 'unavailable'],
      [new Anthropic.InternalServerError(500, undefined, 'ise', H), 502, 'upstream'],
      [new Anthropic.APIConnectionTimeoutError(), 504, 'timeout'],
      [new Anthropic.APIConnectionError({ message: 'net' }), 502, 'upstream'],
    ];
    for (const [err, status, code] of cases) {
      const c = fakeClient(() => { throw err; });
      await assert.rejects(createNota({ apiKey: 'k', client: c }).read({ prompt: 'x' }), (e) => e.status === status && e.code === code, err.constructor.name);
    }
    assert.equal(mapAnthropicError(new Error('outro')), null);
    const c = fakeClient(() => { throw new TypeError('bug'); });
    await assert.rejects(createNota({ apiKey: 'k', client: c }).read({ prompt: 'x' }), TypeError);
  });
});
