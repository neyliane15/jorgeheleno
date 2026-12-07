// Leitura de nota fiscal com o Claude (SDK oficial @anthropic-ai/sdk). Ver ESPECIFICACAO §6.
import Anthropic from '@anthropic-ai/sdk';
import { ApiError } from './errors.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

// Junta o texto, tira cercas ``` e extrai do primeiro "{" ao último "}".
export function parseAiJson(text) {
  const s = String(text ?? '')
    .replace(/```[a-zA-Z0-9_-]*\s*/g, '')
    .replace(/```/g, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new ApiError(502, 'bad_ai_output', 'A IA não devolveu JSON válido.');
  try {
    const v = JSON.parse(s.slice(a, b + 1));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('não é objeto');
    return v;
  } catch {
    throw new ApiError(502, 'bad_ai_output', 'A IA não devolveu JSON válido.');
  }
}

// Converte erros tipados do SDK em ApiError (mais específico primeiro).
export function mapAnthropicError(e) {
  if (e instanceof ApiError) return e;
  if (e instanceof Anthropic.APIConnectionTimeoutError)
    return new ApiError(504, 'timeout', 'A leitura da nota demorou demais. Tente de novo.');
  if (e instanceof Anthropic.APIConnectionError)
    return new ApiError(502, 'upstream', 'Não foi possível falar com o serviço de leitura.');
  if (e instanceof Anthropic.RateLimitError)
    return new ApiError(429, 'TOO_MANY_ATTEMPTS_TRY_LATER', 'Muitas leituras agora. Aguarde um pouco.');
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new ApiError(503, 'unavailable', 'Leitura automática indisponível (credencial). Lance manualmente.');
  if (e instanceof Anthropic.BadRequestError || e instanceof Anthropic.ContentTooLargeError)
    return new ApiError(400, 'invalid-argument', 'Imagem ou pedido recusado pelo serviço de leitura.');
  if (e instanceof Anthropic.OverloadedError)
    return new ApiError(503, 'unavailable', 'Serviço de leitura sobrecarregado. Tente de novo em instantes.');
  if (e instanceof Anthropic.APIError)
    return new ApiError(502, 'upstream', 'Falha no serviço de leitura.');
  return null; // erro desconhecido → 500 no handler
}

// apiKey ausente → enabled=false (o handler responde 503 unavailable).
// client: injete um fake nos testes ({beta:{messages:{create}}}); nunca chamamos a API de verdade nos testes.
export function createNota({ apiKey, model, client } = {}) {
  const enabled = Boolean(apiKey || client);
  let c = client || null;
  return {
    enabled,
    async read({ prompt, images = [] }) {
      if (!enabled) throw new ApiError(503, 'unavailable', 'Leitura automática indisponível. Lance manualmente.');
      // maxDuration da função é 60 s: sem novas tentativas e com folga para responder.
      if (!c) c = new Anthropic({ apiKey, timeout: 55_000, maxRetries: 0 });
      let msg;
      try {
        msg = await c.beta.messages.create({
          model: model || DEFAULT_MODEL,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium' },
          messages: [
            {
              role: 'user',
              content: [
                ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })),
                { type: 'text', text: prompt },
              ],
            },
          ],
        });
      } catch (e) {
        const m = mapAnthropicError(e);
        if (m) throw m;
        throw e;
      }
      if (msg.stop_reason === 'refusal') {
        throw new ApiError(502, 'refused', 'A IA recusou ler esta imagem. Lance os preços manualmente.');
      }
      const text = (msg.content || [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      return parseAiJson(text);
    },
  };
}
