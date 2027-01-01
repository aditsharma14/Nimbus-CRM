// The task list's filters, kept in the URL so a reload or a shared link keeps them. Without any: my open tasks.
import { useSearchParams } from 'react-router-dom'

const DEFAULTS = { status: 'open', assignee: 'me' }
const VALID = { status: /^(open|done|all)$/, assignee: /^(me|all|[a-f0-9]{24})$/i }

/**
 * @param {string} userId The signed-in member, who "me" stands for.
 * `chosen` is what the controls show; `query` is what the list request sends.
 */
export function useTaskFilters(userId) {
  const [params, setParams] = useSearchParams()
  const read = (name) => {
    const value = params.get(name)
    return value && VALID[name].test(value) ? value : DEFAULTS[name]
  }
  const chosen = { status: read('status'), assignee: read('assignee') }
  if (chosen.assignee === userId) chosen.assignee = 'me'
  // Several at once: two calls in a row would each start from the same URL, and the first would be lost.
  const set = (changes) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [name, value] of Object.entries(changes)) {
          if (value === DEFAULTS[name]) next.delete(name)
          else next.set(name, value)
        }
        return next
      },
      { replace: true },
    )
  const query = {
    status: chosen.status === 'all' ? undefined : chosen.status,
    assigneeId: chosen.assignee === 'all' ? undefined : chosen.assignee === 'me' ? userId : chosen.assignee,
  }
  return { chosen, query, set }
}
