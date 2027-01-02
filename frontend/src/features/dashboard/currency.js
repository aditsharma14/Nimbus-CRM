// The org's currency, and per-currency totals in display order.
import { useSession } from '../../context/useSession.js'

/** The org's currency (USD for a session from before orgs had one). */
export function useOrgCurrency() {
  return useSession().org?.currency ?? 'USD'
}

/**
 * Per-currency totals ([{ currency, value }]) in display order: the org's currency first, the others by code. The API
 * never converts between currencies (there are no exchange rates), so neither does the UI.
 */
export function orderTotals(totals, orgCurrency) {
  const rank = (currency) => (currency === orgCurrency ? 0 : 1)
  return [...totals].sort((a, b) => rank(a.currency) - rank(b.currency) || a.currency.localeCompare(b.currency))
}
