import { buildUserPrompt, SYSTEM_PROMPT } from './prompt';
import { MeetingSummarySchema, normalizeSummary, type MeetingSummary } from './schema';

export type ProviderId = 'openai' | 'deepseek' | 'anthropic' | 'cloudflare' | 'groq' | 'nvidia';

interface ResolvedConfig {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModels?: string[];
}

export class LlmServiceError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status = 502, retryable = true) {
    super(message);
    this.name = 'LlmServiceError';
    this.status = status;
    this.retryable = retryable;
  }
}

const DEFAULTS: Record<ProviderId, { baseUrl: string; model: string; fallbackModels?: string[] }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
  cloudflare: {
    baseUrl: '',
    model: '@cf/openai/gpt-oss-120b',
    fallbackModels: ['@cf/openai/gpt-oss-20b'],
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    fallbackModels: ['openai/gpt-oss-20b'],
  },
  nvidia: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'deepseek-ai/deepseek-v4.1-flash',
    fallbackModels: ['deepseek-ai/deepseek-v3.2'],
  },
};

function resolveConfig(): ResolvedConfig {
  const explicit = (process.env.LLM_PROVIDER || '').trim().toLowerCase() as ProviderId | '';
  let provider: ProviderId =
    explicit && explicit in DEFAULTS
      ? explicit
      : process.env.OPENAI_API_KEY
        ? 'openai'
        : process.env.DEEPSEEK_API_KEY
          ? 'deepseek'
          : process.env.ANTHROPIC_API_KEY
            ? 'anthropic'
            : process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_API_TOKEN
              ? 'cloudflare'
              : process.env.NVIDIA_API_KEY
                ? 'nvidia'
                : 'groq';

  const apiKey = (
    process.env.LLM_API_KEY ||
    (provider === 'openai' ? process.env.OPENAI_API_KEY : '') ||
    (provider === 'deepseek' ? process.env.DEEPSEEK_API_KEY : '') ||
    (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : '') ||
    (provider === 'cloudflare' ? process.env.CLOUDFLARE_API_TOKEN : '') ||
    (provider === 'groq' ? process.env.GROQ_API_KEY : '') ||
    (provider === 'nvidia' ? process.env.NVIDIA_API_KEY : '') ||
    ''
  ).trim();

  if (!apiKey) {
    throw new LlmServiceError(
      'Сервер не настроен: не задан API-ключ языковой модели (LLM_API_KEY).',
      503,
      false,
    );
  }

  const preset = DEFAULTS[provider];
  let baseUrl = (process.env.LLM_BASE_URL || preset.baseUrl).trim().replace(/\/+$/, '');
  if (provider === 'cloudflare' && !baseUrl) {
    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    if (!accountId) {
      throw new LlmServiceError(
        'Сервер не настроен: для Cloudflare Workers AI нужен CLOUDFLARE_ACCOUNT_ID.',
        503,
        false,
      );
    }
    baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
  }
  return {
    provider,
    apiKey,
    baseUrl,
    model: (process.env.LLM_MODEL || preset.model).trim(),
    fallbackModels: process.env.LLM_MODEL ? undefined : preset.fallbackModels,
  };
}

function extractJsonObject(raw: string): unknown {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const slice = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(slice);
}

async function callProvider(cfg: ResolvedConfig, model: string, transcript: string): Promise<string> {
  const userPrompt = buildUserPrompt(transcript);

  if (cfg.provider === 'anthropic') {
    const resp = await fetch(`${cfg.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1600,
        temperature: 0.1,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!resp.ok) {
      throw new LlmServiceError(
        resp.status === 429
          ? 'Превышен лимит запросов к языковой модели. Подождите немного и повторите.'
          : 'Языковая модель временно недоступна. Попробуйте повторить запрос.',
        resp.status === 429 ? 429 : 502,
      );
    }
    const data = (await resp.json()) as { content?: Array<{ type?: string; text?: string }> };
    const text = data.content?.find((b) => b.type === 'text')?.text;
    if (!text) throw new LlmServiceError('Модель вернула пустой ответ. Попробуйте ещё раз.', 502);
    return text;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
  };

  const body: Record<string, unknown> = {
    model,
    temperature: 0.1,
    max_tokens: 2800,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  };
  if (
    cfg.provider === 'openai' ||
    cfg.provider === 'deepseek' ||
    cfg.provider === 'cloudflare' ||
    cfg.provider === 'groq'
  ) {
    body.response_format = { type: 'json_object' };
  }
  if (cfg.provider === 'cloudflare') {
    body.reasoning_effort = 'low';
  }

  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const respText = await resp.text();
  if (!resp.ok) {
    console.error('[llm] upstream error', { provider: cfg.provider, model, status: resp.status, body: respText.slice(0, 300) });
    throw new LlmServiceError(
      resp.status === 429
        ? 'Превышен лимит запросов к языковой модели. Подождите немного и повторите.'
        : 'Не удалось получить ответ от языковой модели. Попробуйте повторить запрос.',
      resp.status === 429 ? 429 : 502,
    );
  }
  let data: { choices?: Array<{ message?: { content?: string } }> };
  try {
    data = JSON.parse(respText) as { choices?: Array<{ message?: { content?: string } }> };
  } catch {
    console.error('[llm] non-JSON response', { provider: cfg.provider, model, ct: resp.headers.get('content-type'), body: respText.slice(0, 200) });
    throw new LlmServiceError('Сервис модели вернул некорректный ответ. Попробуйте повторить запрос.', 502);
  }
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new LlmServiceError('Модель вернула пустой ответ. Попробуйте ещё раз.', 502);
  return text;
}

export async function summarizeTranscript(
  transcript: string,
): Promise<{ result: MeetingSummary; model: string }> {
  const cfg = resolveConfig();
  const modelsToTry = cfg.fallbackModels ? [cfg.model, ...cfg.fallbackModels] : [cfg.model];
  let lastError: unknown = null;

  for (const model of modelsToTry) {
    try {
      const rawText = await callProvider(cfg, model, transcript);
      const parsedJson = extractJsonObject(rawText);
      const validated = MeetingSummarySchema.safeParse(parsedJson);
      if (!validated.success) {
        console.error('[llm] schema mismatch', { model, issues: validated.error.issues });
        throw new LlmServiceError(
          'Модель вернула ответ в неожиданном формате. Попробуйте повторить запрос.',
          502,
          true,
        );
      }
      return { result: normalizeSummary(validated.data), model };
    } catch (err) {
      console.error('[llm] attempt failed', { provider: cfg.provider, model, err: err instanceof Error ? err.message : String(err) });
      lastError = err;
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        lastError = new LlmServiceError(
          'Превышено время ожидания ответа модели. Попробуйте повторить запрос.',
          504,
          true,
        );
      }
      const isLast = model === modelsToTry[modelsToTry.length - 1];
      if (isLast) break;
    }
  }

  if (lastError instanceof LlmServiceError) throw lastError;
  throw new LlmServiceError(
    'Не удалось обработать текст встречи. Проверьте соединение и повторите запрос.',
    502,
    true,
  );
}
