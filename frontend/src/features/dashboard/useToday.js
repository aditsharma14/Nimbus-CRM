// The dashboard's four reads (my tasks, my meetings, my new leads, my quiet deals) and the one-click "done".
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { useSession } from '../../context/useSession.js'
import { useCrudQuery } from '../../hooks.js'
import { buildToday, todayRange } from './todayModel.js'

const PAGE = 100

export function useToday() {
  const me = useSession().user?.id
  // Fixed for this visit: a moving "now" would change the query keys on every render.
  const [now] = useState(() => new Date())
  const { from, to } = todayRange(now)
  const activities = useCrudQuery('activities')
  const mine = { status: 'open', assigneeId: me, limit: PAGE }

  // Tasks have no dateFrom: everything still open and overdue has to come back.
  const tasks = activities.useList({ ...mine, type: 'task', dateTo: to })
  const events = activities.useList({ ...mine, dateFrom: from, dateTo: to })
  const leads = useCrudQuery('leads').useList({ status: 'new', ownerId: me, sort: 'createdAt', limit: PAGE })
  // Under 'deals', so a deal write refreshes it. staleTime 0: a note or call elsewhere changes it too.
  const deals = useQuery({
    queryKey: ['deals', 'quiet', me],
    queryFn: async () => (await api.get('/deals/quiet', { params: { ownerId: me } })).data.data,
    staleTime: 0,
  })

  const all = [tasks, events, leads, deals]
  return {
    isLoading: all.some((q) => q.isLoading),
    error: all.find((q) => q.isError)?.error ?? null,
    refetch: () => all.forEach((q) => q.refetch()),
    // A page that is full: say so rather than let a count look complete.
    truncated: [tasks, events, leads].some((q) => q.data?.meta?.hasMore),
    quietDays: deals.data?.quietDays ?? 14,
    quietTotal: deals.data?.total ?? 0,
    quietPartial: deals.data?.truncated ?? false,
    ...buildToday(
      { tasks: tasks.data?.data, events: events.data?.data, leads: leads.data?.data, quiet: deals.data?.deals },
      now,
    ),
  }
}

export function useCompleteActivity() {
  const queryClient = useQueryClient()
  return useMutation({
    // The status, not the toggle: sent twice, or for a task someone else just finished, it stays done.
    mutationFn: async (/** @type {string} */ id) =>
      (await api.patch(`/activities/${id}`, { status: 'done' })).data.data,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['activities'] }),
        queryClient.invalidateQueries({ queryKey: ['deals', 'quiet'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]),
  })
}
