// A page in the "Ledger" look (tokens.css). The negative margins let its paper colour fill <main>. Pages move into it
// one at a time; when all have, the tokens go to :root and this goes away.
// `fill`: the page takes exactly the window and scrolls inside itself (index.css, [data-fill-screen]).
export function LedgerPage({ children, fill = false }) {
  const height = fill ? 'flex min-h-0 flex-1 flex-col' : 'min-h-[calc(100%+2rem)] sm:min-h-[calc(100%+3rem)]'
  return (
    <div
      className={`ledger -m-4 bg-background p-4 text-text sm:-m-6 sm:p-6 ${height}`}
      data-fill-screen={fill || undefined}
    >
      <div className={`mx-auto w-full max-w-6xl ${fill ? 'flex min-h-0 flex-1 flex-col' : ''}`}>{children}</div>
    </div>
  )
}
