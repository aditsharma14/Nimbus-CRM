// "Needs you today": what is overdue, what is due today, new leads, deals gone quiet and the week ahead.
import { Check, Mail, Phone } from 'lucide-react'
import { Link } from 'react-router-dom'

import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { Skeleton } from '../../components/ui/Skeleton.jsx'
import { usePipelineStages } from '../../hooks.js'
import { telHref } from '../../lib/tel.js'
import { apiErrorMessage, formatCurrency, formatDate } from '../../lib/utils.js'
import { ActionLink, TodayRow, TodaySection } from './TodayRow.jsx'
import { useCompleteActivity, useToday } from './useToday.js'

const LINKED = {
  lead: { label: 'Open lead', to: (id) => `/leads/${id}` },
  deal: { label: 'Open deal', to: (id) => `/deals?open=${id}` },
  contact: { label: 'Open contact', to: (id) => `/contacts?open=${id}` },
  company: { label: 'Open company', to: (id) => `/companies?open=${id}` },
}
const KINDS = { task: 'Task', call: 'Call', meeting: 'Meeting', event: 'Event' }
const LINK_CLASS = 'inline-flex min-h-touch items-center hover:underline md:min-h-0'

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

function whenOf({ days, at, record }) {
  if (days < 0) return { when: `${plural(-days, 'day')} late`, tone: 'late' }
  // A task is due some time that day; a meeting starts at an hour.
  const time = record.type === 'task' ? null : formatDate(at, { timeStyle: 'short' })
  if (days === 0) return { when: time ? `Today ${time}` : 'Due today', tone: 'today' }
  const day = formatDate(at, { weekday: 'short', day: 'numeric', month: 'short' })
  return { when: time ? `${day}, ${time}` : day, tone: 'calm' }
}

function ActivityRow({ item }) {
  // Its own mutation: one row's save never re-enables or blames another's button.
  const complete = useCompleteActivity()
  const { record } = item
  const link = LINKED[record.linkedTo?.entityType]
  return (
    <TodayRow
      {...whenOf(item)}
      title={record.title}
      meta={
        <span className="flex flex-wrap items-center gap-x-2">
          {complete.isError && (
            <span role="alert" className="w-full font-semibold text-danger">
              {apiErrorMessage(complete.error)}
            </span>
          )}
          <span>{KINDS[record.type]}</span>
          {record.priority === 'high' && <span className="font-semibold text-danger">High priority</span>}
          {link && (
            <Link to={link.to(record.linkedTo.entityId)} className={`${LINK_CLASS} font-medium text-primary`}>
              {link.label}
            </Link>
          )}
        </span>
      }
    >
      {(item.days <= 0 || record.type === 'task') && (
        <Button
          variant={item.days <= 0 ? 'primary' : 'secondary'}
          size="sm"
          loading={complete.isPending}
          disabled={complete.isSuccess}
          aria-label={`Mark "${record.title}" done`}
          onClick={() => complete.mutate(record._id)}
        >
          <Check size={15} strokeWidth={2} aria-hidden="true" />
          Done
        </Button>
      )}
    </TodayRow>
  )
}

function LeadRow({ item: { record, days } }) {
  return (
    <TodayRow
      when={days === 0 ? 'New today' : `Waiting ${plural(days, 'day')}`}
      tone={days >= 2 ? 'late' : 'today'}
      title={
        <Link to={`/leads/${record._id}`} className={LINK_CLASS}>
          {record.name}
        </Link>
      }
      meta={[record.source && `From ${record.source}`, record.phone].filter(Boolean).join(' · ')}
    >
      {record.phone && (
        <ActionLink href={telHref(record.phone)} label={`Call ${record.name}`} icon={Phone}>
          Call
        </ActionLink>
      )}
      {record.email && (
        <ActionLink href={`mailto:${record.email}`} label={`Email ${record.name}`} icon={Mail}>
          Email
        </ActionLink>
      )}
    </TodayRow>
  )
}

function DealRow({ item: { record, days }, stage }) {
  return (
    <li className="px-3 py-2 sm:px-4">
      <div className="flex items-baseline justify-between gap-3">
        <Link to={`/deals?open=${record._id}`} className={`${LINK_CLASS} min-w-0 break-words text-base font-medium`}>
          {record.title}
        </Link>
        <span className="shrink-0 text-base font-semibold">{formatCurrency(record.value, record.currency)}</span>
      </div>
      <p className="text-xs text-muted">
        {stage} · no activity for {days} days
      </p>
    </li>
  )
}

export function TodayPanel() {
  const today = useToday()
  const { labelFor } = usePipelineStages()

  if (today.isLoading) {
    return (
      <div role="status" aria-label="Loading today" className="space-y-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    )
  }
  // "Nothing due" would be a lie if a list failed to load.
  if (today.error) return <ErrorAlert error={today.error} onRetry={today.refetch} />

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          <TodaySection title="Overdue" count={today.overdue.length} empty="Nothing is overdue.">
            {today.overdue.map((item) => (
              <ActivityRow key={item.record._id} item={item} />
            ))}
          </TodaySection>
          <TodaySection title="Due today" count={today.today.length} empty="Nothing is due today.">
            {today.today.map((item) => (
              <ActivityRow key={item.record._id} item={item} />
            ))}
          </TodaySection>
          <TodaySection title="New leads to contact" count={today.leads.length} empty="No new leads are waiting.">
            {today.leads.map((item) => (
              <LeadRow key={item.record._id} item={item} />
            ))}
          </TodaySection>
          <TodaySection title="Next 7 days" count={today.upcoming.length} empty="Nothing scheduled yet.">
            {today.upcoming.map((item) => (
              <ActivityRow key={item.record._id} item={item} />
            ))}
          </TodaySection>
        </div>
        <div className="flex flex-col gap-4">
          <TodaySection
            title={`No activity on this deal for ${today.quietDays} days`}
            count={today.quietTotal}
            empty="No deals: each open one has had something recently."
            note={
              <>
                <p>
                  Notes, edits to the deal, and finished calls, meetings and tasks on it count. Unfinished meetings, and
                  activity on its contact or company, don't.
                </p>
                {today.quietPartial && (
                  <p className="mt-1 font-semibold text-warning">
                    List cut short: only the 500 longest-unedited open deals were checked.
                  </p>
                )}
              </>
            }
          >
            {today.quiet.map((item) => (
              <DealRow key={item.record._id} item={item} stage={labelFor(item.record.stageKey)} />
            ))}
            {today.quietTotal > today.quiet.length && (
              <li className="px-3 py-2 text-xs text-muted sm:px-4">
                {today.quietTotal - today.quiet.length} more, quiet for less long.
              </li>
            )}
          </TodaySection>
        </div>
      </div>
      {today.truncated && (
        <p className="text-xs text-muted">Showing the first 100 of each list. Open the list pages to see the rest.</p>
      )}
    </div>
  )
}
