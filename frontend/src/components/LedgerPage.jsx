// A page in the "Ledger" look (tokens.css). The negative margins let its paper colour fill <main>. Pages move into it
// one at a time; when all have, the tokens go to :root and this goes away.
export function LedgerPage({ children }) {
  return (
    <div className="ledger -m-4 min-h-[calc(100%+2rem)] bg-background p-4 text-text sm:-m-6 sm:min-h-[calc(100%+3rem)] sm:p-6">
      <div className="mx-auto max-w-6xl">{children}</div>
    </div>
  )
}
