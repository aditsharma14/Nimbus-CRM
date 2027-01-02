// Every question the empty chat suggests, asked against the real path: real API, agent tools and AI service (fake
// provider: a scripted planner, so this proves the tools and the wiring, not a model's choice of tool).
import { expect, test } from '@playwright/test'

test('every suggested question is answered by the real tools', async ({ page }) => {
  const stamp = Date.now()
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Suggest Org ${stamp}`)
  await page.getByLabel('Your name').fill('Sana Owner')
  await page.getByLabel('Email').fill(`suggest.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const signIn = await page.request.post('/api/v1/auth/login', {
    data: { email: `suggest.${stamp}@e2e.test`, password: 'correct-horse-battery' },
  })
  const token = (await signIn.json()).data.accessToken

  const headers = { Authorization: `Bearer ${token}` }
  const deal = async (title, value, stageKey) => {
    const res = await page.request.post('/api/v1/deals', { headers, data: { title, value, stageKey } })
    expect(res.status()).toBe(201)
    return (await res.json()).data
  }
  const big = await deal('Harbour Rollout', 900000, 'negotiation')
  await deal('Orchid Pilot', 40000, 'negotiation')
  await deal('Maple Audit', 10000, 'new')
  const task = await page.request.post('/api/v1/activities', {
    headers,
    data: { type: 'task', title: 'Send the quote', linkedTo: { entityType: 'deal', entityId: big._id } },
  })
  expect(task.status()).toBe(201)

  await page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }).click()

  /** Asks by clicking the suggestion on an empty chat and returns the finished answer. */
  const ask = async (question) => {
    await page.getByRole('button', { name: 'New chat' }).click()
    await page.getByRole('button', { name: question, exact: true }).first().click()
    const reply = page.getByRole('article', { name: 'Assistant answer' }).last()
    await expect(reply.getByRole('button', { name: 'Copy answer' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    return reply
  }

  await test.step('pipeline summary', async () => {
    const reply = await ask('Give me a pipeline summary')
    await expect(reply).toContainText('Negotiation: 2 deals')
    await expect(reply).toContainText('Read the pipeline')
  })

  await test.step('deals in a stage', async () => {
    const reply = await ask('Which deals are in negotiation?')
    await expect(reply).toContainText('Listed deals')
    await expect(reply).toContainText('2 deals are in Negotiation')
    await expect(reply.getByRole('link', { name: /Harbour Rollout/ })).toBeVisible()
    await expect(reply.getByRole('link', { name: /Orchid Pilot/ })).toBeVisible()
    await expect(reply).not.toContainText('Maple Audit')
  })

  await test.step('one deal by name', async () => {
    const reply = await ask('Tell me about the deal Harbour Rollout')
    await expect(reply).toContainText('Read a deal')
    await expect(reply.getByRole('link', { name: /Harbour Rollout/ })).toBeVisible()
  })

  await test.step('the activities on a deal', async () => {
    const reply = await ask('What are the activities on Harbour Rollout?')
    await expect(reply).toContainText('Listed activities')
    await expect(reply).toContainText('There are 1 activities')
  })
})
