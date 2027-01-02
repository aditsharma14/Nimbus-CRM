// The demo chat's answers to the page's suggested questions: a pipeline summary, the deals in a stage, one deal and its
// activities. Each names the steps the real agent's tools would show and cites the records it read.

export const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The same questions the fake model sends to list_deals: "which deals are in X", "show my deals in X", "Priya's deals".
const STAGE =
  /\b(?:which|what|list|show)(?: me)?(?: all)? (?:(my) |([\w-]+(?: [\w-]+)?)['’]s )?deals (?:are )?(?:in|at) (?:the )?([\w -]+?)(?: stage)?\s*[.!?]?$/i
const LIST_MAX = 20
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

const reply = (steps, text, citations = []) => ({ steps, text, citations, proposal: null })

/** The owner a person means: "me", a full name or the start of one; or the reason nobody was picked. */
function ownerNamed(db, actor, said) {
  if (said.toLowerCase() === 'my') return { id: actor.id }
  const wanted = said.toLowerCase()
  const full = db.users.filter((m) => m.name.toLowerCase() === wanted)
  const found = full.length ? full : db.users.filter((m) => m.name.toLowerCase().startsWith(`${wanted} `))
  if (found.length === 1) return { id: found[0]._id }
  return {
    reason: found.length
      ? `More than one member is called "${said}". Ask for the full name.`
      : `No member of your organization is called "${said}".`,
  }
}

/** list_deals as the demo answers it: at most 20, highest value first, with the total. */
function dealList(db, actor, stages, [, mine, who, said]) {
  const wanted = said.trim().toLowerCase()
  const stage = stages.find((s) => s.key.toLowerCase() === wanted || s.label.toLowerCase() === wanted)
  const steps = ran('list_deals')
  if (!stage) {
    const names = stages.map((s) => s.label).join(', ')
    return reply(steps, `There is no stage called "${said.trim()}". The stages are: ${names}.`)
  }
  const owner = mine || who ? ownerNamed(db, actor, mine ?? who) : null
  if (owner?.reason) return reply(steps, owner.reason)
  const all = db.deals.filter((d) => d.stageKey === stage.key && (!owner || d.ownerId === owner.id))
  if (!all.length) return reply(steps, `No deals are in ${stage.label}.`)
  // As the API: currencies are never ranked against each other (the newest are taken, grouped by currency).
  const currencies = [...new Set(all.map((d) => d.currency))].sort()
  const mixed = currencies.length > 1
  const shown = [...all]
    .sort((a, b) => (mixed ? b.createdAt.localeCompare(a.createdAt) : b.value - a.value))
    .slice(0, LIST_MAX)
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.value - a.value)
  const list = shown.map((d, i) => `${d.title} (${money(d)}) [${i + 1}]`).join('; ')
  const note = mixed
    ? ` These deals are in ${currencies.join(' and ')}. Amounts in different currencies are not compared or added.`
    : ''
  const kind = mixed ? 'newest' : 'highest-value'
  const cut = all.length > shown.length ? ` Showing the ${shown.length} ${kind} of ${all.length}.` : ''
  return reply(
    steps,
    `${count(all.length, 'deal is', 'deals are')} in ${stage.label}: ${list}.${note}${cut}`,
    shown.map((d, i) => cite(d, i + 1)),
  )
}

/** The plan for a suggested question, or null (then the answer comes from matching names). */
export function intentPlan(db, question, actor) {
  const stages = [...db.org.pipelineStages].sort((a, b) => a.order - b.order)
  const labelOf = (key) => stages.find((s) => s.key === key)?.label ?? key
  const dealNamed = (name) => db.deals.find((d) => d.title.toLowerCase().includes(name.toLowerCase()))

  if (/\bpipeline summary\b/i.test(question)) {
    const parts = stages.map((s) => `${s.label}: ${count(db.deals.filter((d) => d.stageKey === s.key).length, 'deal')}`)
    return reply(ran('pipeline_summary'), `Pipeline: ${parts.join('; ')}.`)
  }

  const listed = STAGE.exec(question)
  if (listed) return dealList(db, actor, stages, listed)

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
