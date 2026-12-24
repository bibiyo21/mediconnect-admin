'use client';

/**
 * Console primitives (docs/design-system.md §8), styled with the shared tokens
 * in globals.css. Reuse these; do not create per-page variants.
 */
import { useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

/**
 * `loading` disables the button. `pending` shows the same spinner and ignores presses but keeps the button
 * focusable, for a control the keyboard user is still on (paging, "Apply filters").
 */
export function Button({ variant = 'primary', loading = false, pending = false, children, disabled, onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; pending?: boolean }) {
  const inactive = disabled || loading;
  const busy = loading || pending;
  return (
    <button {...rest} className={`btn btn--${variant}`} disabled={inactive} aria-disabled={inactive || pending || undefined} aria-busy={busy || undefined}
      onClick={pending ? (event) => event.preventDefault() : onClick}>
      {busy ? <span className="spinner" aria-hidden /> : null}
      <span className={busy ? 'btn__label--loading' : undefined}>{children}</span>
    </button>
  );
}

export function TextField({ label, hint, error, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      <input id={id} className="field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : hint ? <p id={`${id}-hint`} className="field__hint">{hint}</p> : null}
    </div>
  );
}

export function SelectField({ label, error, children, ...select }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; error?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{label}</label>
      <select id={id} className="field__input" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} {...select}>{children}</select>
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'success' | 'warning' | 'error'; children: ReactNode }) {
  return (
    <div className={`notice notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info'; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description ? <p className="muted">{description}</p> : null}
      </div>
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </header>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="card" aria-label={title}>
      {title ? <h2 className="card__title">{title}</h2> : null}
      {children}
    </section>
  );
}

/** `busy`: the next rows are loading (`useLoad`'s `stale`). The pressed button shows it. */
export function Pagination({ page, lastPage, total, onPage, busy = false }: { page: number; lastPage: number; total: number; onPage: (page: number) => void; busy?: boolean }) {
  const [pressed, setPressed] = useState<-1 | 1 | null>(null);
  if (!busy && pressed !== null) setPressed(null);
  const button = (step: -1 | 1, atEnd: boolean, label: string) => (
    <Button variant="secondary" pending={busy && pressed === step} disabled={busy ? pressed !== step : atEnd} onClick={() => { setPressed(step); onPage(page + step); }}>{label}</Button>
  );
  return (
    <nav className="pagination" aria-label="Pagination">
      <span className="muted">{total} total · page {page} of {Math.max(lastPage, 1)}</span>
      <div className="pagination__buttons">
        {button(-1, page <= 1, 'Previous')}
        {button(1, page >= lastPage, 'Next')}
      </div>
    </nav>
  );
}

/**
 * The rows of a filtered or paged list. While the next ones load (`useLoad`'s `stale`), the old ones stay
 * visible but cannot be used: `inert` blocks pointer and keyboard. Keep the filters and `Pagination` outside.
 */
export function Results({ stale, children }: { stale: boolean; children: ReactNode }) {
  return (
    <div className="results">
      <div className="results__status muted" role="status">{stale ? <><span className="spinner" aria-hidden /> Updating the list. These results are from before your change.</> : null}</div>
      <div className="results__body" inert={stale} aria-busy={stale || undefined}>{children}</div>
    </div>
  );
}

export function StateMessage({ state, message, onRetry }: { state: 'loading' | 'empty' | 'error'; message: string; onRetry?: () => void }) {
  return (
    <div className={`state state--${state}`} role={state === 'error' ? 'alert' : 'status'} aria-live="polite">
      {state === 'loading' ? <span className="spinner" aria-hidden /> : null}
      <p>{message}</p>
      {onRetry ? <Button variant="secondary" onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}
