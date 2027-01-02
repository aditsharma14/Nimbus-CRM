// The questions offered on an empty chat, as buttons that ask at once. Built from the organisation's own stages and its
// biggest open deal; if those reads fail the questions that need them are simply not offered.
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client.js'
import { usePipelineStages } from '../../hooks.js'
import { suggestedQuestions } from './suggestions.js'

export function Suggestions({ onAsk }) {
  const { stages } = usePipelineStages()
  const biggest = useQuery({
    queryKey: ['deals', 'suggestion'],
    queryFn: async () => (await api.get('/deals', { params: { status: 'open', sort: '-value', limit: 1 } })).data.data,
    staleTime: 60_000,
  })
  return (
    <ul aria-label="Suggested questions" className="flex max-w-xl flex-wrap justify-center gap-2">
      {suggestedQuestions({ stages, dealTitle: biggest.data?.[0]?.title }).map((question) => (
        <li key={question}>
          <button
            type="button"
            onClick={() => onAsk(question)}
            className="min-h-touch rounded-md border border-border-strong bg-card px-3 py-1.5 text-left text-sm hover:bg-text/5 md:min-h-8"
          >
            {question}
          </button>
        </li>
      ))}
    </ul>
  )
}
