// @ts-check
// Search, choose a result, see that record (NX-03): all four types, also from the page the result belongs to.
import { expect, test } from '@playwright/test'

const PASSWORD = 'correct-horse-battery'

test('choosing a search result opens that record', async ({ page }) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Search Org ${stamp}`)
  await page.getByLabel('Your name').fill('Olive Owner')
  await page.getByLabel('Email').fill(`search.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  const headers = { Authorization: `Bearer ${accessToken}` }
  const make = async (/** @type {string} */ path, /** @type {object} */ data) => {
    const res = await page.request.post(`/api/v1/${path}`, { headers, data })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()).data
  }
  const lead = await make('leads', { name: 'Zenith Lead' })
  await make('contacts', { name: 'Zenith Person' })
  await make('companies', { name: 'Zenith Traders' })
  await make('deals', { title: 'Zenith Renewal', value: 10 })
  await page.goto('/')

  const choose = async (/** @type {string} */ name) => {
    await page.getByRole('button', { name: 'Search' }).click()
    await page.getByPlaceholder(/Search leads/).fill('Zen')
    await page.getByRole('dialog', { name: 'Search' }).getByRole('button', { name }).click()
  }

  await choose('Zenith Traders')
  const company = page.getByRole('dialog', { name: 'Edit company' })
  await expect(company.getByLabel('Name')).toHaveValue('Zenith Traders')
  await expect(page).toHaveURL('/companies')
  await company.getByRole('button', { name: 'Cancel' }).click()

  // Already on the page the result belongs to.
  await choose('Zenith Traders')
  await expect(company.getByLabel('Name')).toHaveValue('Zenith Traders')
  await company.getByRole('button', { name: 'Cancel' }).click()

  await choose('Zenith Person')
  await expect(page.getByRole('dialog', { name: 'Edit contact' }).getByLabel('Name')).toHaveValue('Zenith Person')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  await choose('Zenith Renewal')
  await expect(page.getByRole('dialog', { name: 'Edit deal' }).getByLabel('Title')).toHaveValue('Zenith Renewal')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  await choose('Zenith Lead')
  await expect(page).toHaveURL(`/leads/${lead._id}`)
  await expect(page.getByRole('heading', { name: 'Zenith Lead' })).toBeVisible()

  // Back still works: the lead was one step on from the pipeline.
  await page.goBack()
  await expect(page).toHaveURL('/deals')
})
