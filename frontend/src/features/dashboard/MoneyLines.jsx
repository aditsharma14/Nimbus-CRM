// Money on the dashboard: one line per currency, the org's first, never a converted sum.
import { cn, formatCurrency } from '../../lib/utils.js'
import { orderTotals } from './currency.js'

/** One line per currency, each its own element (`data-currency`) so a line can be found on its own. */
export function MoneyLines({ totals, prefix, orgCurrency, className }) {
  const lines = orderTotals(totals, orgCurrency)
  // No deals: a zero in the org's currency, as before.
  if (lines.length === 0)
    return (
      <span className={className}>
        {prefix}
        {formatCurrency(0, orgCurrency)}
      </span>
    )
  return lines.map(({ currency, value }, i) => (
    <span key={currency} data-currency={currency} className={cn('block', className)}>
      {i === 0 ? prefix : ''}
      {formatCurrency(value, currency)}
    </span>
  ))
}
