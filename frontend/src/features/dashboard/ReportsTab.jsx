// Reports tab: win rate, and won against lost by month.
import { useQuery } from '@tanstack/react-query'
import { Kanban, Percent } from 'lucide-react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Card, StatCard } from '../../components/ui/Card.jsx'
import { EmptyState } from '../../components/ui/EmptyState.jsx'
import { Loader } from '../../components/ui/Loader.jsx'
import { cn, formatCurrency } from '../../lib/utils.js'
import { orderTotals, useOrgCurrency } from './currency.js'

function useDashboardReports() {
  return useQuery({
    queryKey: ['dashboard', 'reports'],
    queryFn: async () => (await api.get('/dashboard/reports')).data.data,
    staleTime: 0,
  })
}

export function ReportsTab() {
  const { data, isLoading, isError, error, refetch } = useDashboardReports()
  const orgCurrency = useOrgCurrency()

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader className="h-6 w-6" />
      </div>
    )
  }
  // Zeros would look like real numbers.
  if (isError) return <ErrorAlert error={error} onRetry={refetch} />

  // The API returns one row per (year, month, won|lost) combination — group
  // them into one row per month so they can be drawn as a single bar pair.
  const monthKey = (row) => `${row._id.year}-${String(row._id.month).padStart(2, '0')}`
  const monthLabel = (row) =>
    new Date(row._id.year, row._id.month - 1, 1).toLocaleDateString(undefined, { month: 'short', year: '2-digit' })

  // One chart per currency: bars of different currencies can't share a scale. Only the currencies that have a closed
  // deal get one, the org's first.
  const byCurrency = new Map()
  for (const row of data?.wonLostByMonth ?? []) {
    for (const { currency, value } of row.totals) {
      const months = byCurrency.get(currency) ?? new Map()
      const key = monthKey(row)
      const entry = months.get(key) ?? { label: monthLabel(row), won: 0, lost: 0 }
      entry[row._id.status] = value
      months.set(key, entry)
      byCurrency.set(currency, months)
    }
  }
  const charts = orderTotals(
    [...byCurrency.keys()].map((currency) => ({ currency })),
    orgCurrency,
  ).map(({ currency }) => ({ currency, months: [...byCurrency.get(currency).values()] }))

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          icon={Percent}
          label="Win rate"
          value={data?.winRate == null ? '—' : `${Math.round(data.winRate * 100)}%`}
          tone="success"
        />
        <StatCard icon={Kanban} label="Deals won" value={data?.won ?? 0} tone="success" />
        <StatCard icon={Kanban} label="Deals lost" value={data?.lost ?? 0} tone="danger" />
      </div>

      {charts.length === 0 ? (
        <Card className="p-4 sm:p-5">
          <h2 className="mb-4 font-serif text-lg font-semibold">Won vs. lost, by month</h2>
          <EmptyState title="No closed deals yet" description="Win or lose a deal and this chart fills in." />
        </Card>
      ) : (
        charts.map(({ currency, months }) => {
          const maxValue = Math.max(1, ...months.flatMap((m) => [m.won, m.lost]))
          const money = (value) => formatCurrency(value, currency)
          return (
            <Card key={currency} data-currency={currency} className="p-4 sm:p-5">
              <h2 className="mb-4 font-serif text-lg font-semibold">
                Won vs. lost, by month{charts.length > 1 ? ` (${currency})` : ''}
              </h2>
              {/* Twelve months don't fit in 360px: the chart scrolls inside its card, never the page. tabIndex: a
                  scrollable area must be reachable by keyboard. */}
              <div
                role="region"
                aria-label={`Won vs. lost by month${charts.length > 1 ? ` (${currency})` : ''}`}
                tabIndex={0}
                className="overflow-x-auto"
              >
                <div className="flex min-w-max items-end gap-4" style={{ height: 160 }}>
                  {months.map((m) => (
                    <div key={m.label} className="flex flex-1 flex-col items-center gap-2">
                      <div className="flex h-32 items-end gap-1">
                        <div
                          className={cn('w-3 rounded-t', m.won === 0 ? 'bg-border' : 'bg-success')}
                          style={{ height: `${Math.max(4, (m.won / maxValue) * 100)}%` }}
                          title={`Won: ${money(m.won)}`}
                        />
                        <div
                          className={cn('w-3 rounded-t', m.lost === 0 ? 'bg-border' : 'bg-danger')}
                          style={{ height: `${Math.max(4, (m.lost / maxValue) * 100)}%` }}
                          title={`Lost: ${money(m.lost)}`}
                        />
                      </div>
                      <span className="text-xs text-muted">{m.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          )
        })
      )}
    </div>
  )
}
