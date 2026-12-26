'use client';

import { useRef, useState } from 'react';
import { SummaryOutput } from '@/components/SummaryOutput';
import { SAMPLE_TRANSCRIPTS } from '@/lib/samples';
import { MAX_TRANSCRIPT_CHARS, type MeetingSummary } from '@/lib/schema';

type Status = 'idle' | 'loading' | 'success' | 'error';

function formatForClipboard(data: MeetingSummary): string {
  const lines = ['Резюме встречи', data.summary, '', 'Задачи'];
  if (data.tasks.length === 0) {
    lines.push('На этой встрече конкретных задач не обсуждалось.');
  } else {
    for (const task of data.tasks) {
      const details = [task.assignee, task.deadline ? `срок: ${task.deadline}` : null]
        .filter(Boolean)
        .join(', ');
      lines.push(details ? `- ${task.title} (${details})` : `- ${task.title}`);
    }
  }
  return lines.join('\n');
}

export function Workspace() {
  const [transcript, setTranscript] = useState('');
  const [sampleId, setSampleId] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [result, setResult] = useState<MeetingSummary | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [checkedTasks, setCheckedTasks] = useState<Record<number, boolean>>({});
  const [copied, setCopied] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const trimmedLength = transcript.trim().length;
  const charCount = transcript.length;

  function validateTranscript(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) {
      return 'Введите текст встречи перед запуском обработки. Пустой текст или одни пробелы не отправляются на сервер.';
    }
    if (trimmed.length > MAX_TRANSCRIPT_CHARS) {
      return `Текст длиннее ${MAX_TRANSCRIPT_CHARS.toLocaleString('ru-RU')} символов. Сократите расшифровку и попробуйте снова.`;
    }
    return null;
  }

  async function runAnalysis() {
    const err = validateTranscript(transcript);
    if (err) {
      setValidationError(err);
      textareaRef.current?.focus();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setValidationError(null);
    setServerError(null);
    setStatus('loading');
    setCopied(false);

    try {
      const response = await fetch('/api/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript }),
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        summary?: string;
        tasks?: MeetingSummary['tasks'];
        error?: string;
      };
      if (!response.ok || !payload.summary || !Array.isArray(payload.tasks)) {
        throw new Error(payload.error || 'Не удалось получить результат от сервера.');
      }
      setResult({ summary: payload.summary, tasks: payload.tasks });
      setCheckedTasks({});
      setStatus('success');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      const msg =
        error instanceof Error && error.message
          ? error.message
          : 'Ошибка сети при обращении к серверу. Проверьте соединение.';
      setServerError(msg);
      setStatus('error');
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void runAnalysis();
  }

  function handleClear() {
    abortRef.current?.abort();
    setTranscript('');
    setSampleId('');
    setValidationError(null);
    setServerError(null);
    setResult(null);
    setStatus('idle');
    setCheckedTasks({});
    setCopied(false);
    textareaRef.current?.focus();
  }

  function handleSelectSample(nextId: string) {
    setSampleId(nextId);
    const chosen = SAMPLE_TRANSCRIPTS.find((s) => s.id === nextId);
    if (!chosen) return;
    setTranscript(chosen.text);
    setValidationError(null);
    setServerError(null);
  }

  async function handleCopy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(formatForClipboard(result));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="wordmark">
            <svg className="wordmark-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="2.5" y="3.5" width="19" height="17" rx="4" stroke="#2247d8" strokeWidth="2" />
              <path d="M7 9h10M7 13h7M7 16.5h4" stroke="#111827" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <span>Сводка</span>
          </div>
          <label className="sample-control">
            <span>Пример встречи</span>
            <select
              className="sample-select"
              value={sampleId}
              onChange={(e) => handleSelectSample(e.target.value)}
            >
              <option value="">Выбрать шаблон...</option>
              {SAMPLE_TRANSCRIPTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <main className="workspace-main">
        <div className="page-intro">
          <h1>Резюме и задачи по итогам встречи</h1>
          <p>
            Вставьте текстовую расшифровку разговора, чтобы быстро получить список договорённостей и поручений без перечитывания всего текста.
          </p>
        </div>

        <div className="split-grid">
          <form className="pane input-pane" onSubmit={handleSubmit} noValidate>
            <div className="pane-head">
              <label htmlFor="transcriptField" className="pane-label">
                Текст встречи
              </label>
              <span className={charCount > MAX_TRANSCRIPT_CHARS ? 'char-counter is-over' : 'char-counter'}>
                {charCount.toLocaleString('ru-RU')} / {MAX_TRANSCRIPT_CHARS.toLocaleString('ru-RU')}
              </span>
            </div>
            <textarea
              ref={textareaRef}
              id="transcriptField"
              name="transcript"
              className="transcript-input"
              placeholder="Вставьте расшифровку звонка или заметки встречи..."
              value={transcript}
              aria-invalid={validationError ? 'true' : 'false'}
              aria-describedby={validationError ? 'transcriptError' : undefined}
              onChange={(e) => {
                setTranscript(e.target.value);
                if (validationError && e.target.value.trim().length > 0) setValidationError(null);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && status !== 'loading') {
                  e.preventDefault();
                  void runAnalysis();
                }
              }}
            />
            {validationError && (
              <p id="transcriptError" className="field-error" role="alert">
                {validationError}
              </p>
            )}
            <div className="input-actions">
              <span className="input-meta-hint">
                {trimmedLength > 0 ? 'Ctrl+Enter для быстрого запуска' : 'Поддерживается любой формат заметок'}
              </span>
              <div className="action-group">
                {transcript.length > 0 && (
                  <button type="button" className="btn-text" onClick={handleClear} disabled={status === 'loading'}>
                    Очистить
                  </button>
                )}
                <button type="submit" className="btn-primary" disabled={status === 'loading'}>
                  {status === 'loading' ? 'Обрабатываем...' : 'Сформировать итоги'}
                </button>
              </div>
            </div>
          </form>

          <SummaryOutput
            status={status}
            result={result}
            errorMessage={serverError}
            checkedTasks={checkedTasks}
            copied={copied}
            onToggleTask={(idx) => setCheckedTasks((prev) => ({ ...prev, [idx]: !prev[idx] }))}
            onCopy={() => void handleCopy()}
            onRetry={() => void runAnalysis()}
          />
        </div>
      </main>
    </div>
  );
}
