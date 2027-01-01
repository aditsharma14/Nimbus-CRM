// @ts-check
// The calendar and the task list on the real stack: what is chosen is what is stored.
import { expect, test } from '@playwright/test'

import { touchTargets } from '../e2e-support/touch-targets.mjs'

const PASSWORD = 'correct-horse-battery'
const CONTROL = 'http://127.0.0.1:5056'

/** Registers a fresh org as its owner. @param {import('@playwright/test').Page} page @param {string} label */
async function register(page, label) {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const email = `${label}.${stamp}@e2e.test`
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`${label} Org ${stamp}`)
  await page.getByLabel('Your name').fill('Cal Owner')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  return { email, auth: { Authorization: `Bearer ${accessToken}` } }
}

test('an event assigned to a colleague stays theirs after a reload', async ({ page }) => {
  const owner = await register(page, 'assign')
  const seeded = await page.request.post(`${CONTROL}/seed-member`, {
    data: { ownerEmail: owner.email, name: 'Cora Colleague' },
  })
  expect(seeded.ok()).toBe(true)

  await page.goto('/calendar')
  await page.getByRole('button', { name: /^15\b/ }).first().click()
  const create = page.getByRole('dialog', { name: 'New event' })
  await create.getByLabel('Title').fill('Site visit')
  await create.getByRole('combobox', { name: 'Assignee' }).click()
  await page.getByRole('option', { name: 'Cora Colleague' }).click()
  await create.getByRole('button', { name: 'Create' }).click()
  await expect(create).toBeHidden()

  await page.reload()
  await page.getByText('Site visit').click()
  const edit = page.getByRole('dialog', { name: 'Edit event' })
  await expect(edit.getByRole('combobox', { name: 'Assignee' })).toHaveValue('Cora Colleague')
})

test('25 finished tasks do not hide the open one', async ({ page }) => {
  const { auth } = await register(page, 'tasks')
  const create = async (/** @type {Record<string, unknown>} */ data) => {
    const res = await page.request.post('/api/v1/activities', { headers: auth, data: { type: 'task', ...data } })
    expect(res.ok()).toBe(true)
  }
  for (let i = 1; i <= 25; i += 1) await create({ title: `Old job ${i}`, status: 'done', dueDate: '2025-01-15' })
  await create({ title: 'Ring the client today', dueDate: new Date().toISOString() })

  await page.goto('/tasks')
  await expect(page.getByRole('cell', { name: 'Ring the client today' })).toBeVisible()
  await expect(page.getByText(/^Old job/)).toHaveCount(0)

  await page.getByRole('combobox', { name: 'Status' }).selectOption('done')
  await expect(page.getByRole('cell', { name: 'Old job 25', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('done')
})

test('every event of a busy day opens, by mouse and by keyboard', async ({ page }) => {
  const { auth } = await register(page, 'busy')
  const titles = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']
  const now = new Date()
  for (const [i, title] of titles.entries()) {
    const startAt = new Date(now.getFullYear(), now.getMonth(), 15, 9 + i).toISOString()
    const res = await page.request.post('/api/v1/activities', {
      headers: auth,
      data: { type: 'event', title, startAt },
    })
    expect(res.ok()).toBe(true)
  }
  const edit = page.getByRole('dialog', { name: 'Edit event' })
  const list = page.getByRole('dialog', { name: /^Events on / })
  const opened = async (/** @type {string} */ title) => {
    await expect(edit.getByLabel('Title')).toHaveValue(title)
    // Radix focuses a new dialog before it listens for Escape there, so an early Escape closes the day list under it.
    // Over the list, pointer-events turns auto in the render that makes this the top dialog; the listener is added in
    // an effect after that render, so wait for one more frame too.
    await expect(edit.getByLabel('Title')).toBeFocused()
    await expect(edit).toHaveCSS('pointer-events', 'auto')
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
    await page.keyboard.press('Escape')
    await expect(edit).toBeHidden()
  }

  await page.goto('/calendar')
  for (const title of titles.slice(0, 3)) {
    await page.getByRole('button', { name: title, exact: true }).click()
    await opened(title)
    await page.getByRole('button', { name: title, exact: true }).press('Enter')
    await opened(title)
  }
  await page.getByRole('button', { name: /^\+2 more/ }).click()
  for (const title of titles) {
    await list.getByRole('button', { name: title }).click()
    await opened(title)
    await list.getByRole('button', { name: title }).press('Enter')
    await opened(title)
  }
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await page.getByRole('button', { name: /^\+2 more/ }).press('Enter')
  await expect(list).toBeVisible()
})

test('on a 360 px phone a day has one "N events" button, at least 44 x 44 px', async ({ page }) => {
  const { auth } = await register(page, 'phone')
  const now = new Date()
  for (const [day, hour] of [
    [15, 9],
    [15, 10],
    [15, 11],
    [15, 12],
    [15, 13],
    [16, 9],
  ]) {
    const startAt = new Date(now.getFullYear(), now.getMonth(), day, hour).toISOString()
    const res = await page.request.post('/api/v1/activities', {
      headers: auth,
      data: { type: 'event', title: `Visit ${day}-${hour}`, startAt },
    })
    expect(res.ok()).toBe(true)
  }
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/calendar')

  const five = page.getByRole('button', { name: /^5 events on / })
  const one = page.getByRole('button', { name: /^1 event on / })
  for (const button of [five, one]) {
    const box = await button.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(43.5)
    expect(box?.height).toBeGreaterThanOrEqual(43.5)
  }
  const touch = touchTargets(page, { checkExceptionsUsed: false })
  await touch.check('calendar with events', 'main')
  touch.report()

  await five.click()
  const list = page.getByRole('dialog', { name: /^Events on / })
  await expect(list.getByRole('button', { name: /Visit 15-/ })).toHaveCount(5)
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()

  // The day itself, above its count button.
  await page
    .getByRole('button', { name: /^15, new event/ })
    .first()
    .click({ position: { x: 22, y: 22 } })
  await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible()
})
