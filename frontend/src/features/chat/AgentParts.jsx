// What the agent did in one answer: a chip per tool step, and a card per proposed change. A card is the only way a
// change happens: nothing is written until the person presses Confirm, and the server checks it again at that moment.
import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import { useState } from 'react'

import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { apiErrorMessage, cn } from '../../lib/utils.js'
import { confirmAction, rejectAction } from './agentApi.js'

// Per tool: [while it runs, once it has].
const LABELS = {
  search_records: ['Searching your records', 'Searched your records'],
  get_lead: ['Reading a lead', 'Read a lead'],
  get_deal: ['Reading a deal', 'Read a deal'],
  list_activities: ['Listing activities', 'Listed activities'],
  pipeline_summary: ['Reading the pipeline', 'Read the pipeline'],
  create_note: ['Preparing a note', 'Prepared a note'],
  create_activity: ['Preparing a task', 'Prepared a task'],
  list_deals: ['Listing deals', 'Listed deals'],
  move_deal_stage: ['Preparing a stage change', 'Prepared a stage change'],
}

function Step({ step }) {
  const running = step.status === 'running'
  const failed = step.ok === false || step.status === 'error'
  const [doing, did] = LABELS[step.name] ?? [step.name, step.name]
  const Icon = running ? Loader2 : failed ? CircleAlert : Check
  return (
    <li className={cn('flex items-start gap-1.5 text-xs', failed ? 'text-danger' : 'text-muted')}>
      <Icon
        size={13}
        strokeWidth={2}
        aria-hidden="true"
        className={cn('mt-0.5 shrink-0', running && 'motion-safe:animate-spin')}
      />
      <span>
        {running ? `${doing}…` : did}
        {failed && <span className="sr-only"> (failed)</span>}
        {failed && step.message && <span className="block">{step.message}</span>}
      </span>
    </li>
  )
}

export function AgentSteps({ steps }) {
  if (!steps?.length) return null
  return (
    <ul aria-label="Steps" className="mb-2 space-y-1 border-l-2 border-border pl-2">
      {steps.map((s) => (
        <Step key={s.id ?? s.name} step={s} />
      ))}
    </ul>
  )
}

const STATE_TEXT = {
  done: ['success', 'Done'],
  rejected: ['default', 'Rejected'],
  expired: ['warning', 'Expired'],
  failed: ['danger', 'Not applied'],
  confirming: ['default', 'Applying'],
  handled: ['default', 'Already answered'],
}

function ProposalCard({ proposal, onChange }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  const act = async (fn, next) => {
    setBusy(true)
    setProblem(null)
    try {
      await fn(proposal.id)
      onChange(proposal.id, { state: next })
    } catch (err) {
      const status = err?.response?.status
      const code = err?.response?.data?.error?.code
      if (code === 'ACTION_EXPIRED') onChange(proposal.id, { state: 'expired' })
      else if (code === 'ACTION_NOT_PENDING') onChange(proposal.id, { state: 'handled' })
      else {
        setProblem(apiErrorMessage(err))
        // Closed by the server: refused for good, so the buttons go.
        if (status === 403 || status === 404 || code === 'STAGE_CHANGED') onChange(proposal.id, { state: 'failed' })
      }
    } finally {
      setBusy(false)
    }
  }
  const [variant, label] = STATE_TEXT[proposal.state] ?? []
  return (
    <li
      className={cn(
        'rounded-md border bg-card px-3 py-2',
        proposal.state === 'pending' ? 'border-2 border-warning' : 'border-border',
      )}
    >
      {proposal.state === 'pending' && (
        <p className="text-xs font-semibold text-warning">Needs your OK. Nothing has changed yet.</p>
      )}
      <p className="text-sm font-medium">{proposal.summary}</p>
      {/* Every field the write will use, in full: a long note is scrolled, never cut (audit R1-01). */}
      {proposal.details?.length > 0 && (
        <dl className="mt-1 space-y-1 text-sm">
          {proposal.details.map((d) => (
            <div key={d.label}>
              <dt className="text-xs text-muted">{d.label}</dt>
              <dd
                aria-label={d.label}
                className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface px-2 py-1"
              >
                {d.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {proposal.state === 'pending' ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => act(confirmAction, 'done')} disabled={busy}>
            <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            Confirm
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act(rejectAction, 'rejected')} disabled={busy}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
            Reject
          </Button>
        </div>
      ) : (
        <p className="mt-1">
          <Badge variant={variant}>{label}</Badge>
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {problem}
        </p>
      )}
    </li>
  )
}

export function Proposals({ proposals, onChange }) {
  if (!proposals?.length) return null
  return (
    <ul aria-label="Proposed changes" className="mt-3 space-y-2">
      {proposals.map((p) => (
        <ProposalCard key={p.id} proposal={p} onChange={onChange} />
      ))}
    </ul>
  )
}
