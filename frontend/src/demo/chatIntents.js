// The demo chat's answers to the page's suggested questions: a pipeline summary, the deals in a stage, one deal and its
// activities. Each names the steps the real agent's tools would show and cites the records it read.

export const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const STAGE = /\bwhich deals are in (?:the )?(.+?)(?: stage)?\s*\?*$/i
const DEAL = /\btell me about (?:the )?deal (.+?)\s*[.?!]?$/i
const ACTIVITIES = /\bactivities (?:on|for) (.+?)\s*[.?!]?$/i

const money = (d) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: d.currency, minimumFractionDigits: 0 }).format(d.value)
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const cite = (deal, n) => ({ n, recordType: 'deal', recordId: deal._id, title: `Deal ${deal.title}` })
const ran = (...names) => names.map((name) => ({ name, status: 'ok' }))

/** What the chat says of a deal it matched by name. */
export function dealFact(db, deal) {
  const stage = db.org.pipelineStages.find((s) => s.key === deal.stageKey)?.label ?? deal.stageKey
  return `${deal.title} is a deal in the ${stage} stage.`
}

/** The plan for a suggested question, or null (then the answer comes from matching names). */
export function intentPlan(db, question) {
  const stages = [...db.org.pipelineStages].sort((a, b) => a.order - b.order)
  const labelOf = (key) => stages.find((s) => s.key === key)?.label ?? key
  const dealNamed = (name) => db.deals.find((d) => d.title.toLowerCase().includes(name.toLowerCase()))
  const reply = (steps, text, citations = []) => ({ steps, text, citations, proposal: null })

  if (/\bpipeline summary\b/i.test(question)) {
    const parts = stages.map((s) => `${s.label}: ${count(db.deals.filter((d) => d.stageKey === s.key).length, 'deal')}`)
    return reply(ran('pipeline_summary'), `Pipeline: ${parts.join('; ')}.`)
  }

  const wanted = STAGE.exec(question)?.[1].trim().toLowerCase()
  const stage = wanted && stages.find((s) => s.label.toLowerCase() === wanted || s.key === wanted)
  if (stage) {
    const found = db.deals.filter((d) => d.stageKey === stage.key)
    const list = found.map((d, i) => `${d.title} (${money(d)}) [${i + 1}]`).join('; ')
    const head = `${count(found.length, 'deal is', 'deals are')} in ${stage.label}`
    return reply(
      ran('search_records'),
      found.length ? `${head}: ${list}.` : `No deals are in ${stage.label}.`,
      found.map((d, i) => cite(d, i + 1)),
    )
  }

  const about = DEAL.exec(question)
  const deal = about && dealNamed(about[1])
  if (deal) {
    const text = `${deal.title} [1] is worth ${money(deal)}, in the ${labelOf(deal.stageKey)} stage, and ${deal.status}.`
    return reply(ran('search_records', 'get_deal'), text, [cite(deal, 1)])
  }

  const on = ACTIVITIES.exec(question)
  const target = on && dealNamed(on[1])
  if (target) {
    const mine = db.activities.filter((a) => a.linkedTo?.entityId === target._id)
    const list = mine.map((a) => `${a.title} (${a.type}, ${a.status})`).join('; ')
    const head = `There ${mine.length === 1 ? 'is' : 'are'} ${count(mine.length, 'activity', 'activities')} on ${target.title} [1]`
    return reply(ran('search_records', 'list_activities'), mine.length ? `${head}: ${list}.` : `${head}.`, [
      cite(target, 1),
    ])
  }
  return null
}
