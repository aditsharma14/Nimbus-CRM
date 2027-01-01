// The brief's next step, done in one click. If it is about an open task, finish that task; if not, save it as one.
// Nothing is created or changed until the rep presses the button.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Phone, Plus } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { useSession } from '../../context/useSession.js'
import { canModifyRecord, hasPermission } from '../../lib/constants.js'
import { telHref } from '../../lib/tel.js'
import { formatDate } from '../../lib/utils.js'

// A step that says it is finishing a task; what follows is the task's name.
const COMPLETES = /^(complete|finish)( the)?( open)? task:\s*/i

/**
 * The task the step is about, decided by its name alone: finishing the wrong task is worse than offering none. A task
 * the step merely cites, or whose title is only part of the step, never gets a "Mark done". The citations only choose
 * between two tasks of the same name.
 * @returns {{ task?: any, sameName?: number }}
 */
function taskFor({ action }, citations, history) {
  const name = action.replace(COMPLETES, '').replace(/\.$/, '').trim().toLowerCase()
  const named = history.filter((h) => h.kind === 'task' && (h.title ?? '').trim().toLowerCase() === name)
  const open = named.filter((h) => h.status === 'open')
  if (open.length === 1) return { task: open[0] }
  if (open.length > 1) {
    const cited = citations.filter((c) => c.claim === action).flatMap((c) => c.sourceIds)
    const one = open.filter((h) => cited.includes(h.id))
    return one.length === 1 ? { task: one[0] } : { sameName: open.length }
  }
  // Already finished: only a step that says it completes that task reads as done, so a recurring one can be added again.
  return COMPLETES.test(action) ? { task: named[0] } : {}
}

export function NextStep({ leadId, nextAction, citations, history, historyReady, phone }) {
  const { user } = useSession()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['activities'] })
  const { task, sameName } = taskFor(nextAction, citations, history)
  // One key for this step, kept across retries: a lost answer is replayed, not added a second time.
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const complete = useMutation({
    // The status, not the toggle: a second tap, or a task someone else just finished, must not reopen it.
    mutationFn: async (id) => (await api.patch(`/activities/${id}`, { status: 'done' })).data.data,
    onSuccess: refresh,
  })
  const add = useMutation({
    mutationFn: () =>
      api.post(
        '/activities',
        {
          type: 'task',
          title: nextAction.action,
          dueDate: nextAction.dueDate,
          linkedTo: { entityType: 'lead', entityId: leadId },
        },
        { headers: { 'Idempotency-Key': idempotencyKey } },
      ),
    onSuccess: refresh,
  })
  const canWrite = hasPermission(user?.role, 'crm', 'write')

  return (
    <div className="rounded-md border border-primary/40 bg-primary-50 p-3">
      <h3 className="text-xs font-semibold text-muted">Next step · by {formatDate(nextAction.dueDate)}</h3>
      <p className="mt-0.5 text-base font-medium">{nextAction.action}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {complete.isSuccess || add.isSuccess || task?.status === 'done' ? (
          <p role="status" className="flex items-center gap-1 font-medium text-success">
            <Check size={15} aria-hidden="true" /> {add.isSuccess ? 'Task added' : 'Done'}
          </p>
        ) : sameName ? (
          <p className="text-sm text-muted">{sameName} open tasks have this name. Finish the right one in Tasks.</p>
        ) : task ? (
          canModifyRecord(user, task, 'assigneeId') && (
            <Button
              aria-label={`Mark "${task.title}" done`}
              loading={complete.isPending}
              onClick={() => complete.mutate(task.id)}
            >
              <Check size={15} aria-hidden="true" /> Mark done
            </Button>
          )
        ) : (
          canWrite && (
            <Button loading={add.isPending} disabled={!historyReady} onClick={() => add.mutate()}>
              <Plus size={15} aria-hidden="true" /> Add as task
            </Button>
          )
        )}
        {phone && /\bcall\b/i.test(nextAction.action) && (
          <a
            href={telHref(phone)}
            className="inline-flex min-h-touch items-center gap-1.5 rounded-md border border-border-strong px-3 text-sm font-medium hover:bg-text/5 md:min-h-9"
          >
            <Phone size={15} aria-hidden="true" /> Call {phone}
          </a>
        )}
      </div>
      <ErrorAlert error={complete.error ?? add.error} className="mb-0 mt-2" />
    </div>
  )
}
