// After a save: if the filters keep the task out of the list, say who it was saved for and offer to show it.
import { useState } from 'react'

import { idOf, useMemberNames } from '../../pickerData.js'

/**
 * @param {string} userId The signed-in member.
 * @param {ReturnType<typeof import('./useTaskFilters.js').useTaskFilters>} filters
 */
export function useHiddenTaskNotice(userId, filters) {
  const names = useMemberNames()
  const [hidden, setHidden] = useState(null)
  const { chosen, set } = filters

  const check = (task) => {
    const assigneeId = idOf(task.assigneeId)
    const listed = chosen.assignee === 'me' ? userId : chosen.assignee
    const byAssignee = chosen.assignee !== 'all' && assigneeId !== listed
    const byStatus = chosen.status !== 'all' && task.status !== chosen.status
    setHidden(byAssignee || byStatus ? { assigneeId, byStatus } : null)
  }
  const who = hidden && (hidden.assigneeId === userId ? 'you' : (names[hidden.assigneeId] ?? 'a colleague'))
  return {
    check,
    toast: {
      message: hidden ? `Task saved for ${who}` : null,
      action: {
        label: 'Show everyone’s tasks',
        onSelect: () => set({ assignee: 'all', ...(hidden?.byStatus && { status: 'all' }) }),
      },
      onDismiss: () => setHidden(null),
    },
  }
}
