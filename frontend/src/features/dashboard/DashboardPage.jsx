// Dashboard: what needs me today, then the team's overview; won and lost sit under Reports.
import { useState } from 'react'

import { LedgerPage } from '../../components/LedgerPage.jsx'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { Tabs } from '../../components/ui/Tabs.jsx'
import { formatDate } from '../../lib/utils.js'
import { OverviewTab } from './OverviewTab.jsx'
import { ReportsTab } from './ReportsTab.jsx'
import { TodayPanel } from './TodayPanel.jsx'

export default function DashboardPage() {
  const [tab, setTab] = useState('overview')

  return (
    <LedgerPage>
      <PageHeader title="Dashboard" description={formatDate(new Date(), { dateStyle: 'full' })} />
      <Tabs
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'reports', label: 'Reports' },
        ]}
        active={tab}
        onChange={setTab}
      />
      <div className="mt-4">
        {tab === 'overview' ? (
          <div className="flex flex-col gap-8">
            <TodayPanel />
            <OverviewTab />
          </div>
        ) : (
          <ReportsTab />
        )}
      </div>
    </LedgerPage>
  )
}
