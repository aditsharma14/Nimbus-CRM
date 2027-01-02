// Overview tab, below "today": the team's headline numbers, leads and deals by stage, and recent activity.
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { Card } from '../../components/ui/Card.jsx'
import { EmptyState } from '../../components/ui/EmptyState.jsx'
import { Loader } from '../../components/ui/Loader.jsx'
import { usePipelineStages } from '../../hooks.js'
import { cn, formatDateTime } from '../../lib/utils.js'
import { useOrgCurrency } from './currency.js'
import { MoneyLines } from './MoneyLines.jsx'

// The default staleTime (see lib/queryClient.js) is 30s, which is right for
// most lists but wrong here: these numbers are a *summary of everything
// else* (leads, deals...), and creating a lead elsewhere has no way to know
// it should invalidate a totally separate ['dashboard'] query. staleTime: 0
// means "always treat this as stale," so it refetches every time you land
// on the page — the simple, honest fix for a summary view.
function useDashboardOverview() {
  return useQuery({
    queryKey: ['dashboard', 'overview'],
    queryFn: async () => (await api.get('/dashboard/overview')).data.data,
    staleTime: 0,
  })
}

/** One headline number. A named group, so assistive tech (and tests) can find "the Total leads figure". */
function Figure({ label, className, children }) {
  return (
    <div role="group" aria-label={label} className={cn('px-4 py-3', className)}>
      <p className="text-xs text-muted">{label}</p>
      <div className="text-lg font-semibold">{children}</div>
    </div>
  )
}

/**
 * A horizontal bar list — e.g. "12 leads are 'new', 4 are 'qualified'…".
 * `rows` is [{ label, value, formattedValue }]; bar width is each row's
 * value relative to the largest value in the list.
 */
function BreakdownBars({ rows, emptyLabel }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">{emptyLabel}</p>
  }
  return (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <div key={row.label}>
          <div className="mb-1 flex items-center justify-between text-sm">
            <span className="capitalize">{row.label}</span>
            <span className="font-medium">{row.formattedValue ?? row.value}</span>
          </div>
          <div className="h-1.5 rounded-full bg-border">
            <div className="h-1.5 rounded-full bg-primary" style={{ width: `${(row.value / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function OverviewTab() {
  const { data, isLoading, isError, error, refetch } = useDashboardOverview()
  const { labelFor, positionOf } = usePipelineStages()
  const orgCurrency = useOrgCurrency()
  const [showAll, setShowAll] = useState(false)

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader className="h-6 w-6" />
      </div>
    )
  }
  // Zeros would look like real numbers.
  if (isError) return <ErrorAlert error={error} onRetry={refetch} />

  const leadsByStatus = data?.leadsByStatus ?? {}
  const totalLeads = Object.values(leadsByStatus).reduce((sum, n) => sum + n, 0)
  // A funnel reads top to bottom in pipeline order, not aggregation order.
  const dealsByStage = [...(data?.dealsByStage ?? [])].sort((a, b) => positionOf(a.stageKey) - positionOf(b.stageKey))
  const totalDeals = dealsByStage.reduce((sum, s) => sum + s.count, 0)
  const recentActivity = data?.recentActivity ?? []

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-sm font-semibold text-muted">Whole team</h2>
      <div className="-mt-2 grid grid-cols-2 divide-border rounded-lg border border-border bg-card sm:grid-cols-3 sm:divide-x">
        <Figure className="col-span-2 sm:col-span-1" label="Open pipeline value">
          <MoneyLines totals={data?.openPipelineTotals ?? []} orgCurrency={orgCurrency} />
        </Figure>
        <Figure label="Total leads">{totalLeads}</Figure>
        <Figure label="Total deals">{totalDeals}</Figure>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4 sm:p-5">
          <h2 className="mb-4 text-sm font-semibold">Leads by status</h2>
          <BreakdownBars
            rows={Object.entries(leadsByStatus).map(([label, value]) => ({ label, value }))}
            emptyLabel="No leads yet — create one to see this fill in."
          />
        </Card>

        <Card className="p-4 sm:p-5">
          <h2 className="mb-4 text-sm font-semibold">Deals by stage</h2>
          <BreakdownBars
            rows={dealsByStage.map((s) => ({
              label: labelFor(s.stageKey),
              value: s.count,
              formattedValue: <MoneyLines totals={s.totals} prefix={`${s.count} · `} orgCurrency={orgCurrency} />,
            }))}
            emptyLabel="No deals yet — convert a lead to start the pipeline."
          />
        </Card>
      </div>

      <Card className="p-4 sm:p-5">
        <h2 className="mb-4 text-sm font-semibold">Recent activity</h2>
        {recentActivity.length === 0 ? (
          <EmptyState title="Nothing has happened yet" description="Activity across your org will show up here." />
        ) : (
          <ul className="flex flex-col gap-3">
            {recentActivity.slice(0, showAll ? undefined : 5).map((entry) => (
              <li key={entry._id} className="flex items-start gap-3 text-sm">
                <History size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-muted" />
                <div>
                  <p>{entry.message}</p>
                  <p className="text-xs text-muted">
                    {entry.userId?.name ?? 'Someone'}
                    {entry.userId?.removed ? ' (removed)' : ''} · {formatDateTime(entry.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        {recentActivity.length > 5 && !showAll && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll(true)}>
            Show all {recentActivity.length}
          </Button>
        )}
      </Card>
    </div>
  )
}
