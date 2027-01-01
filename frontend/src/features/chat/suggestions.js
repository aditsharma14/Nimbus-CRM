// The questions offered on an empty chat. Each one works with the demo's chat and uses the real agent's tools:
// the pipeline summary, a deal by name and its activities. The stage and deal are the organisation's own.

/**
 * @param {{ stages: { key: string, label: string, closes?: string | null }[], dealTitle?: string }} input
 * @returns {string[]}
 */
export function suggestedQuestions({ stages, dealTitle }) {
  const open = stages.filter((s) => !s.closes && s.key !== 'won' && s.key !== 'lost')
  const stage = open.find((s) => /negotiat/i.test(s.label)) ?? open.at(-1)
  return [
    'Give me a pipeline summary',
    stage && `Which deals are in ${stage.label.toLowerCase()}?`,
    dealTitle && `Tell me about the deal ${dealTitle}`,
    dealTitle && `What are the activities on ${dealTitle}?`,
  ].filter(Boolean)
}
