// One day of the month grid. The "new event" button fills the cell; the events lie over it as buttons of their own
// (a button inside a button can't be reached by keyboard). Below md (`compact`) a cell is too narrow for titles: one
// "N events" button opens the day's list, and the strip above it stays clear for the day itself. Both are 44 px targets.
import { cn } from '../../lib/utils.js'

const SHOWN = 3
const TARGET = 'pointer-events-auto w-full min-w-0 rounded'

const countOf = (events) => `${events.length} ${events.length === 1 ? 'event' : 'events'}`

export function DayCell({ day, events, compact, inMonth, isToday, lastColumn, onCreate, onOpen, onShowAll }) {
  const date = day.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
  return (
    <div
      className={cn(
        'relative flex min-h-16 min-w-0 flex-col border-b border-r border-border sm:min-h-24',
        lastColumn && 'border-r-0',
        !inMonth && 'bg-text/[0.02]',
      )}
    >
      <button
        type="button"
        onClick={() => onCreate(day)}
        aria-label={`${day.getDate()}, new event on ${date}`}
        className="absolute inset-0 flex items-start p-1 hover:bg-text/[0.02] sm:p-2"
      >
        <span
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded-full text-xs',
            isToday ? 'bg-primary font-semibold text-primary-fg' : inMonth ? 'text-text' : 'text-muted',
          )}
        >
          {day.getDate()}
        </span>
      </button>
      {/* Clicks between the events fall through to the day button. */}
      <div className="pointer-events-none relative mt-11 flex min-w-0 flex-col gap-0.5 pb-1 sm:px-2 sm:pb-2 md:mt-9">
        {compact && events.length > 0 && (
          <button
            type="button"
            onClick={() => onShowAll(day)}
            aria-label={`${countOf(events)} on ${date}`}
            className={cn(TARGET, 'min-h-touch bg-primary-50 text-center text-[10px] leading-tight text-primary')}
          >
            {countOf(events)}
          </button>
        )}
        {!compact &&
          events.slice(0, SHOWN).map((event) => (
            <button
              key={event._id}
              type="button"
              onClick={() => onOpen(event)}
              className={cn(TARGET, 'truncate bg-primary-50 px-1.5 py-0.5 text-left text-xs text-primary')}
            >
              {event.title}
            </button>
          ))}
        {!compact && events.length > SHOWN && (
          <button
            type="button"
            onClick={() => onShowAll(day)}
            aria-label={`+${events.length - SHOWN} more events on ${date}`}
            className={cn(TARGET, 'text-left text-xs text-muted hover:text-text')}
          >
            +{events.length - SHOWN} more
          </button>
        )}
      </div>
    </div>
  )
}
