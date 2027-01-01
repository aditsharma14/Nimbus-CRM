// @ts-check
// Signing out with the server unreachable (NX-13): a reload stays signed out, and once it can be reached the session ends.
import { expect, test } from '@playwright/test'

test('a sign-out that fails is not undone by a reload, and revokes the session when it gets through', async ({
  page,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Signout Org ${stamp}`)
  await page.getByLabel('Your name').fill('Olive Owner')
  await page.getByLabel('Email').fill(`signout.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const cookie = (await page.context().cookies()).find((c) => c.name === 'refreshToken')

  await page.route('**/api/v1/auth/logout', (route) => route.abort())
  await page.getByRole('button', { name: /profile|account|Olive/i }).click()
  await page.getByRole('menuitem', { name: 'Log out' }).click()
  const notice = page.getByText(/server has not confirmed it yet/)
  await expect(notice).toBeVisible()

  await page.reload()
  await expect(notice).toBeVisible()
  await expect(page.getByRole('button', { name: /Olive Owner/ })).toHaveCount(0)

  await page.unroute('**/api/v1/auth/logout')
  await page.reload()
  await expect(notice).toHaveCount(0)
  // The family is revoked: the cookie the browser held before is refused.
  await page.context().addCookies(cookie ? [cookie] : [])
  expect((await page.request.post('/api/v1/auth/refresh')).status()).toBe(401)
})
