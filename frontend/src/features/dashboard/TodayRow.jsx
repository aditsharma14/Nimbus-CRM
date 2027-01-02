// One line of the day sheet: when (left), what (middle), the next action (right).
import { cn } from '../../lib/utils.js'

const TONES = { late: 'text-danger', today: 'text-warning', calm: 'text-muted' }

export function TodayRow({ when, tone = 'calm', title, meta, children }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 sm:grid-cols-[6rem_minmax(0,1fr)_auto] sm:px-4">
      <p className={cn('col-span-2 text-xs font-semibold sm:col-span-1', TONES[tone])}>{when}</p>
      <div className="min-w-0">
        <div className="break-words text-base font-medium">{title}</div>
        {meta && <div className="text-xs text-muted">{meta}</div>}
      </div>
      <div className="flex items-center justify-end gap-1">{children}</div>
    </li>
  )
}

/** A ruled block with a heading and a count. */
export function TodaySection({ title, count, children, empty, note }) {
  return (
    <section className="rounded-lg border border-border bg-card">
      <h2 className="flex items-baseline justify-between border-b border-border px-3 py-2 text-sm font-semibold sm:px-4">
        {title}
        {count > 0 && <span className="text-xs font-medium text-muted">{count}</span>}
      </h2>
      {note && <div className="border-b border-border px-3 py-2 text-xs text-muted sm:px-4">{note}</div>}
      {count > 0 ? (
        <ul className="divide-y divide-border">{children}</ul>
      ) : (
        <p className="px-3 py-4 text-sm text-muted sm:px-4">{empty}</p>
      )}
    </section>
  )
}

/** A link that reads as a secondary button (Call, Email): a real link, so the phone or mail app opens it. */
export function ActionLink({ href, label, icon: Icon, children }) {
  return (
    <a
      href={href}
      aria-label={label}
      className="inline-flex min-h-touch min-w-touch items-center justify-center gap-1.5 rounded-md border border-border-strong px-2.5 text-sm font-medium hover:bg-text/5 md:min-h-8 md:min-w-0"
    >
      <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
      <span className="hidden sm:inline">{children}</span>
    </a>
  )
}
