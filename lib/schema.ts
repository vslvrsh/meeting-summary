import { z } from 'zod';

export const MAX_TRANSCRIPT_CHARS = 40_000;

export const SummarizeRequestSchema = z.object({
  transcript: z
    .string({ required_error: 'Введите текст встречи перед обработкой.' })
    .transform((s) => s.trim())
    .refine((s) => s.length > 0, {
      message: 'Поле пустое — вставьте текст или расшифровку встречи.',
    })
    .refine((s) => s.length <= MAX_TRANSCRIPT_CHARS, {
      message: `Текст превышает лимит ${MAX_TRANSCRIPT_CHARS.toLocaleString('ru-RU')} символов. Сократите расшифровку или разбейте её на части.`,
    }),
});

export const MeetingTaskSchema = z.object({
  title: z.string().trim().min(1),
  assignee: z.string().trim().nullable().optional().default(null),
  deadline: z.string().trim().nullable().optional().default(null),
});

export const MeetingSummarySchema = z.object({
  summary: z.string().trim().min(1),
  tasks: z.array(MeetingTaskSchema).default([]),
});

export type MeetingTask = z.infer<typeof MeetingTaskSchema>;
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;

const EMPTY_PLACEHOLDER_RE = /^(?:—|-|–|нет|не\s+указан[аоы]?|неизвестно|none|null|n\/a)$/i;

function cleanOptionalField(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || EMPTY_PLACEHOLDER_RE.test(trimmed)) return null;
  return trimmed;
}

export function normalizeSummary(raw: MeetingSummary): MeetingSummary {
  return {
    summary: raw.summary.trim(),
    tasks: raw.tasks
      .map((t) => ({
        title: t.title.trim(),
        assignee: cleanOptionalField(t.assignee),
        deadline: cleanOptionalField(t.deadline),
      }))
      .filter((t) => t.title.length > 0),
  };
}
