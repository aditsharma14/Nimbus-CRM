// Every event of the month grid. The API gives at most 100 a page, so the pages are read one after another up to a
// ceiling; past it the page says so rather than leaving events out silently.
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client.js'

export const EVENT_CEILING = 1000
const PAGE_SIZE = 100

export function useRangeEvents(dateFrom, dateTo) {
  return useQuery({
    // Under 'activities', so a save or a delete loads it again.
    queryKey: ['activities', 'calendar', dateFrom, dateTo],
    queryFn: async ({ signal }) => {
      const events = []
      for (let page = 1; ; page += 1) {
        const params = { type: 'event', dateFrom, dateTo, page, limit: PAGE_SIZE }
        const { data, meta } = (await api.get('/activities', { params, signal })).data
        events.push(...data)
        if (!meta.hasMore || events.length >= EVENT_CEILING) return { events, total: meta.total }
      }
    },
  })
}
