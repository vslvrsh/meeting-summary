import { NextResponse } from 'next/server';
import { LlmServiceError, summarizeTranscript } from '@/lib/llm';
import { SummarizeRequestSchema } from '@/lib/schema';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Некорректный формат запроса. Ожидался JSON.' },
      { status: 400 },
    );
  }

  const parsed = SummarizeRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstMessage =
      parsed.error.issues[0]?.message || 'Введите корректный текст встречи.';
    return NextResponse.json({ error: firstMessage }, { status: 400 });
  }

  const startedAt = Date.now();
  try {
    const { result, model } = await summarizeTranscript(parsed.data.transcript);
    return NextResponse.json({
      summary: result.summary,
      tasks: result.tasks,
      meta: {
        model,
        durationMs: Date.now() - startedAt,
      },
    });
  } catch (err) {
    if (err instanceof LlmServiceError) {
      return NextResponse.json(
        { error: err.message, retryable: err.retryable },
        { status: err.status },
      );
    }
    return NextResponse.json(
      { error: 'Внутренняя ошибка сервера. Попробуйте повторить запрос.', retryable: true },
      { status: 500 },
    );
  }
}
