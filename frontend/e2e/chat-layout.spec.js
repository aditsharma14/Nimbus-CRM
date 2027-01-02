// The chat fills the window exactly: the conversation scrolls inside it, the page does not, and the message box stays
// in view when the window loses height to a phone keyboard (interactive-widget=resizes-content; iOS scrolls to it).
import { expect, test } from '@playwright/test'

/** @param {import('@playwright/test').Page} page How far the page itself can be scrolled. */
const overflow = (page) => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)

test('the chat page does not scroll and keeps its message box in view', async ({ page }) => {
  const stamp = Date.now()
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Layout Org ${stamp}`)
  await page.getByLabel('Your name').fill('Lena Owner')
  await page.getByLabel('Email').fill(`layout.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  await page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }).click()

  const box = page.getByRole('textbox', { name: 'Message' })
  // Enough turns that the conversation is longer than any window below.
  for (let i = 0; i < 4; i++) {
    await box.fill(`Give me a pipeline summary ${i}`)
    await box.press('Enter')
    await expect(page.getByRole('button', { name: 'Copy answer' })).toHaveCount(i + 1)
  }

  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain(
    'interactive-widget=resizes-content',
  )
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)
    for (const [width, height] of [
      [1280, 800],
      [360, 780],
      [360, 450], // a phone with its keyboard open
    ]) {
      await page.setViewportSize({ width, height })
      await box.focus()
      await expect.poll(() => overflow(page), `page scroll at ${width}x${height} ${theme}`).toBe(0)
      await expect(box, `message box at ${width}x${height} ${theme}`).toBeInViewport({ ratio: 1 })
    }
  }
})

test('the other pages still scroll as before', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 400 })
  await page.goto('/register')
  const stamp = Date.now()
  await page.getByLabel('Organization name').fill(`Scroll Org ${stamp}`)
  await page.getByLabel('Your name').fill('Sam Owner')
  await page.getByLabel('Email').fill(`scroll.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  await expect.poll(() => overflow(page)).toBeGreaterThan(0)
})
