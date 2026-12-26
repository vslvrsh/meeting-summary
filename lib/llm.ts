import { buildUserPrompt, SYSTEM_PROMPT } from './prompt';
import { MeetingSummarySchema, normalizeSummary, type MeetingSummary } from './schema';

export type ProviderId = 'openai' | 'deepseek' | 'anthropic' | 'github';

interface ResolvedConfig {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  fallbackModel?: string;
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

const DEFAULTS: Record<ProviderId, { baseUrl: string; model: string; fallbackModel?: string }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
  github: {
    baseUrl: 'https://models.github.ai/inference',
    model: 'openai/gpt-4.1',
    fallbackModel: 'deepseek/DeepSeek-V3-0324',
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
            : 'github';

  const apiKey = (
    process.env.LLM_API_KEY ||
    (provider === 'openai' ? process.env.OPENAI_API_KEY : '') ||
    (provider === 'deepseek' ? process.env.DEEPSEEK_API_KEY : '') ||
    (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : '') ||
    process.env.GITHUB_MODELS_TOKEN ||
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
  return {
    provider,
    apiKey,
    baseUrl: (process.env.LLM_BASE_URL || preset.baseUrl).trim().replace(/\/+$/, ''),
    model: (process.env.LLM_MODEL || preset.model).trim(),
    fallbackModel: process.env.LLM_MODEL ? undefined : preset.fallbackModel,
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
    Authorization: `Bearer ${cfg.apiKey}`,
  };
  if (cfg.provider === 'github') headers.Accept = 'application/vnd.github+json';

  const body: Record<string, unknown> = {
    model,
    temperature: 0.1,
    max_tokens: 1600,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  };
  if (cfg.provider === 'openai' || cfg.provider === 'deepseek' || model.startsWith('openai/')) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (!resp.ok) {
    throw new LlmServiceError(
      resp.status === 429
        ? 'Превышен лимит запросов к языковой модели. Подождите немного и повторите.'
        : 'Не удалось получить ответ от языковой модели. Попробуйте повторить запрос.',
      resp.status === 429 ? 429 : 502,
    );
  }
  const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new LlmServiceError('Модель вернула пустой ответ. Попробуйте ещё раз.', 502);
  return text;
}

export async function summarizeTranscript(
  transcript: string,
): Promise<{ result: MeetingSummary; model: string }> {
  const cfg = resolveConfig();
  const modelsToTry = cfg.fallbackModel ? [cfg.model, cfg.fallbackModel] : [cfg.model];
  let lastError: unknown = null;

  for (const model of modelsToTry) {
    try {
      const rawText = await callProvider(cfg, model, transcript);
      const parsedJson = extractJsonObject(rawText);
      const validated = MeetingSummarySchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new LlmServiceError(
          'Модель вернула ответ в неожиданном формате. Попробуйте повторить запрос.',
          502,
          true,
        );
      }
      return { result: normalizeSummary(validated.data), model };
    } catch (err) {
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
