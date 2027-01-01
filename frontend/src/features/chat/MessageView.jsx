// One message. The user's question is a plain bubble. The answer is an article: plain text (never Markdown, so the
// model's words cannot become markup), a blinking caret while it streams, a label when it was stopped or failed, a
// distinct style for "I don't know", and its sources. Copy and rating appear once it is finished.
import { Check, Copy, Info, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '../../components/ui/Button.jsx'
import { cn } from '../../lib/utils.js'
import { AgentSteps, Proposals } from './AgentParts.jsx'
import { Citations } from './Citations.jsx'
import { Feedback } from './Feedback.jsx'

/** "about 3 minutes": the wait the server asked for, in words people use. */
function waitText(seconds) {
  if (seconds < 60) return `about ${Math.max(1, Math.ceil(seconds))} seconds`
  const minutes = Math.ceil(seconds / 60)
  return `about ${minutes} minute${minutes === 1 ? '' : 's'}`
}

/** Try again, held back while a server-asked wait runs down. */
function TryAgain({ wait, onRetry }) {
  const [left, setLeft] = useState(wait ?? 0)
  useEffect(() => {
    if (left <= 0) return undefined
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])
  return (
    <Button variant="secondary" size="sm" onClick={onRetry} disabled={left > 0}>
      <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
      Try again
    </Button>
  )
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard blocked: nothing to say that the button not turning to "Copied" doesn't already.
    }
  }
  return (
    <Button variant="ghost" size="sm" onClick={copy} aria-label="Copy answer">
      {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
      <span aria-hidden="true">{copied ? 'Copied' : 'Copy'}</span>
    </Button>
  )
}

/** How long without a word or a step before the wait is called slow. */
export const SLOW_AFTER_MS = 8000

/**
 * What is happening while an answer streams. Remounted (by `key`) on every sign of life, so the slow notice counts
 * from the last one, not from the question.
 */
function Working({ waiting }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <>
      {waiting && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
          Working on it…
        </p>
      )}
      {slow && (
        <p role="status" className="mt-1 rounded-md bg-warning/10 px-2 py-1 text-xs font-medium text-warning">
          The server is slower than usual. You can keep waiting, or press Stop.
        </p>
      )}
    </>
  )
}

export function MessageView({ message, isLast, onRetry, onFeedback, onProposal }) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-primary px-3 py-2 text-sm text-primary-fg">
          {message.content}
        </p>
      </div>
    )
  }

  const streaming = message.status === 'streaming'
  const refusal = message.status === 'complete' && message.answered === false
  const finished = message.status === 'complete'
  return (
    <article
      aria-label="Assistant answer"
      data-refusal={refusal ? 'true' : undefined}
      aria-busy={streaming || undefined}
      className={cn(
        'max-w-[95%] rounded-lg border px-3 py-3 text-sm',
        refusal ? 'border-dashed border-border-strong bg-text/[0.03] text-muted' : 'border-border bg-card',
      )}
    >
      {refusal && (
        <p className="mb-1 flex items-center gap-1 text-xs font-medium">
          <Info size={14} strokeWidth={1.75} aria-hidden="true" />
          Not found in your records
        </p>
      )}
      <AgentSteps steps={message.steps} />
      {streaming && (
        <Working
          key={`${message.content.length}:${message.steps?.map((s) => s.status).join()}`}
          waiting={!message.content && !message.steps?.some((s) => s.status === 'running')}
        />
      )}
      <p className={cn('whitespace-pre-wrap break-words', refusal && 'italic')}>
        {message.content}
        {streaming && message.content && (
          <span
            aria-hidden="true"
            className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-text motion-safe:animate-pulse"
          />
        )}
      </p>

      {message.status === 'aborted' && (
        <p className="mt-2 text-xs font-medium text-muted">
          <span className="rounded bg-text/10 px-1.5 py-0.5">Stopped</span> This answer is incomplete.
        </p>
      )}
      {message.status === 'error' && message.error && (
        <div
          role="alert"
          className="mt-2 rounded-md border border-danger/40 bg-danger/5 px-2 py-1.5 text-sm text-danger"
        >
          <span className="font-semibold">The answer did not finish. </span>
          {message.error.message}
          {message.error.retryAfter ? ` Try again in ${waitText(message.error.retryAfter)}.` : ''}
        </div>
      )}

      <Citations citations={message.citations} />
      <Proposals proposals={message.proposals} onChange={onProposal} />

      {isLast && (message.status === 'error' || message.status === 'aborted') && (
        <div className="mt-3">
          <TryAgain key={message.key} wait={message.error?.retryAfter} onRetry={onRetry} />
        </div>
      )}
      {finished && (
        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-border pt-2">
          <CopyButton text={message.content} />
          {message.id && (
            <Feedback
              key={message.key}
              messageId={message.id}
              value={message.feedback}
              onChange={(feedback) => onFeedback(message.key, feedback)}
            />
          )}
        </div>
      )}
    </article>
  )
}
