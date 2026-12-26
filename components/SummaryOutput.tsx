'use client';

import type { MeetingSummary } from '@/lib/schema';

interface SummaryOutputProps {
  status: 'idle' | 'loading' | 'success' | 'error';
  result: MeetingSummary | null;
  errorMessage: string | null;
  checkedTasks: Record<number, boolean>;
  copied: boolean;
  onToggleTask: (index: number) => void;
  onCopy: () => void;
  onRetry: () => void;
}

export function SummaryOutput({
  status,
  result,
  errorMessage,
  checkedTasks,
  copied,
  onToggleTask,
  onCopy,
  onRetry,
}: SummaryOutputProps) {
  if (status === 'loading') {
    return (
      <section className="pane output-pane" aria-live="polite" aria-busy="true">
        <div className="output-status-row" role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="output-status-text">Разбираем расшифровку и выделяем задачи...</span>
        </div>
        <div className="skeleton-group" aria-hidden="true">
          <div className="skeleton-line short" />
          <div className="skeleton-line full" />
          <div className="skeleton-line wide" />
          <div className="skeleton-divider" />
          <div className="skeleton-line short" />
          <div className="skeleton-line mid" />
          <div className="skeleton-line wide" />
        </div>
      </section>
    );
  }

  if (status === 'error') {
    return (
      <section className="pane output-pane" role="alert">
        <div className="error-panel">
          <h2>Не удалось обработать встречу</h2>
          <p>{errorMessage || 'Произошла ошибка при обращении к серверу.'}</p>
          <p className="error-note">
            Введённый текст сохранён в поле слева, можно сразу повторить попытку.
          </p>
          <button type="button" className="btn-primary" onClick={onRetry}>
            Повторить запрос
          </button>
        </div>
      </section>
    );
  }

  if (status === 'success' && result) {
    return (
      <section className="pane output-pane" aria-live="polite">
        <div className="output-head">
          <h2>Резюме встречи</h2>
          <button type="button" className="btn-text" onClick={onCopy}>
            {copied ? 'Скопировано' : 'Скопировать итоги'}
          </button>
        </div>
        <p className="summary-text">{result.summary}</p>

        <hr className="section-divider" />

        <div className="tasks-head">
          <h2>Список задач</h2>
          <span className="tasks-count">{result.tasks.length}</span>
        </div>

        {result.tasks.length === 0 ? (
          <p className="empty-tasks-msg">На этой встрече конкретных задач не обсуждалось.</p>
        ) : (
          <ul className="task-list">
            {result.tasks.map((task, idx) => {
              const done = Boolean(checkedTasks[idx]);
              const metaParts = [
                task.assignee ? `Ответственный: ${task.assignee}` : null,
                task.deadline ? `Срок: ${task.deadline}` : null,
              ].filter(Boolean);
              return (
                <li key={`${idx}-${task.title}`} className={done ? 'task-item is-done' : 'task-item'}>
                  <label className="task-label">
                    <input type="checkbox" checked={done} onChange={() => onToggleTask(idx)} />
                    <span className="task-body">
                      <span className="task-title">{task.title}</span>
                      {metaParts.length > 0 && (
                        <span className="task-meta">{metaParts.join(' · ')}</span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  }

  return (
    <section className="pane output-pane is-empty" aria-label="Результат обработки">
      <h2>Итоги появятся здесь</h2>
      <p className="empty-hint">
        После запуска сервис разделит расшифровку на два блока: краткое резюме договорённостей и список конкретных задач.
      </p>
      <ul className="guide-list">
        <li>Ответственные и сроки указываются только если они прямо названы в тексте.</li>
        <li>Общая дата релиза попадает в резюме и не подставляется в отдельные поручения.</li>
        <li>Если на встрече не ставили задач, приложение прямо сообщит об этом.</li>
      </ul>
    </section>
  );
}
