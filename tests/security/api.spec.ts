import { test, expect, type APIRequestContext, type Browser } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// HTTP-level security regression tests against a LOCALLY started app that is
// wired to a LOCAL Supabase stack (never production):
//
//   SECURITY_BASE_URL=http://127.0.0.1:3005 \
//   SECURITY_SUPABASE_URL=... SECURITY_SUPABASE_ANON_KEY=... SECURITY_SUPABASE_SERVICE_KEY=... \
//   npx playwright test -c playwright.security.config.ts api
//
// The app must be started with RESEND_API_KEY and UPSTASH_* unset so no real
// email is sent and the in-memory rate limiter is exercised.

const BASE = process.env.SECURITY_BASE_URL ?? ''
const SB_URL = process.env.SECURITY_SUPABASE_URL ?? ''
const ANON = process.env.SECURITY_SUPABASE_ANON_KEY ?? ''
const SERVICE = process.env.SECURITY_SUPABASE_SERVICE_KEY ?? ''
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/

test.skip(!BASE || !SB_URL || !SERVICE, 'SECURITY_BASE_URL / SECURITY_SUPABASE_* not set')
test.beforeAll(() => {
  if (!LOCAL.test(BASE) || !LOCAL.test(SB_URL)) throw new Error('Refusing to run API security tests against a non-local target')
})
test.use({ baseURL: BASE })

const stamp = Date.now()
let svc: SupabaseClient
let doctorSlug: string
const creds: Record<'outsider' | 'admin' | 'superAdmin', { email: string; password: string }> = {} as never

// Unique fake client address per test AND per run: the app's in-memory rate
// limiter outlives a test run, so reusing addresses across back-to-back runs
// would inherit already-exhausted buckets.
const runOctet = 1 + Math.floor(Math.random() * 250)
let ipCounter = 1
const freshIp = () => `10.${runOctet}.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`

async function makeUser(kind: keyof typeof creds, role: 'admin' | 'super_admin' | null) {
  const email = `sec-${kind}-${stamp}@example.test`
  const password = `Sec-${stamp}-${kind}-pw!`
  const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true })
  if (error) throw error
  if (role) {
    const { data: r } = await svc.from('roles').select('id').eq('name', role).single()
    const ins = await svc.from('admin_users').insert({ id: data.user!.id, email, full_name: kind, role_id: r!.id, is_active: true })
    if (ins.error) throw ins.error
  }
  creds[kind] = { email, password }
}

async function sessionFor(browser: Browser, kind: keyof typeof creds): Promise<APIRequestContext> {
  // bypassCSP: the production CSP only allows https://*.supabase.co, so the
  // login page can't reach a local http://127.0.0.1 Supabase otherwise.
  // Test-harness only; the app's CSP is unchanged.
  const ctx = await browser.newContext({ baseURL: BASE, bypassCSP: true })
  const page = await ctx.newPage()
  await page.goto('/admin/login')
  await page.locator('#admin-email').fill(creds[kind].email)
  await page.locator('#admin-password').fill(creds[kind].password)
  await page.locator('button[type="submit"]').click()
  await page.waitForURL((u) => !u.pathname.endsWith('/admin/login'), { timeout: 30_000 })
  return ctx.request
}

test.beforeAll(async () => {
  svc = createClient(SB_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } })
  doctorSlug = `sec-api-doc-${stamp}`
  await svc.from('doctors').insert({ slug: doctorSlug, full_name: 'Dr. Synthetic API', is_active: true })
  await makeUser('outsider', null)
  await makeUser('admin', 'admin')
  await makeUser('superAdmin', 'super_admin')
})

test.describe('cron endpoints', () => {
  for (const path of ['/api/cron/reminders', '/api/cron/cleanup']) {
    test(`${path} rejects missing and "Bearer undefined" auth`, async ({ request }) => {
      expect((await request.get(path)).status()).toBe(401)
      expect((await request.get(path, { headers: { authorization: 'Bearer undefined' } })).status()).toBe(401)
    })
  }
})

test.describe('admin API authorization', () => {
  const PROTECTED: [string, string][] = [
    ['GET', '/api/admin/medical-histories'],
    ['GET', '/api/admin/administrators'],
    ['GET', '/api/admin/audit-logs'],
    ['GET', '/api/admin/settings/website'],
    ['PATCH', '/api/appointments/00000000-0000-0000-0000-000000000000'],
    ['POST', '/api/admin/upload'],
  ]

  test('unauthenticated callers get 403 everywhere', async ({ request }) => {
    for (const [method, path] of PROTECTED) {
      const res = await request.fetch(path, { method, data: method === 'GET' ? undefined : {} })
      expect(res.status(), `${method} ${path}`).toBe(403)
    }
  })

  test('a logged-in user who is not an admin gets 403 (horizontal → vertical)', async ({ browser }) => {
    const api = await sessionFor(browser, 'outsider')
    for (const [method, path] of PROTECTED) {
      const res = await api.fetch(path, { method, data: method === 'GET' ? undefined : {} })
      expect(res.status(), `${method} ${path}`).toBe(403)
    }
  })

  test('a regular admin can use CMS endpoints but not Super Admin ones', async ({ browser }) => {
    const api = await sessionFor(browser, 'admin')
    expect((await api.get('/api/admin/settings/website')).status()).toBe(200)
    expect((await api.get('/api/admin/administrators')).status()).toBe(403)
    expect((await api.get('/api/admin/audit-logs')).status()).toBe(403)
    const create = await api.post('/api/admin/administrators', {
      data: { first_name: 'Evil', last_name: 'Twin', email: `evil-${stamp}@example.test`, password: 'x'.repeat(16), confirm_password: 'x'.repeat(16) },
    })
    expect(create.status()).toBe(403)
  })

  test('a Super Admin can list administrators (legit)', async ({ browser }) => {
    const api = await sessionFor(browser, 'superAdmin')
    expect((await api.get('/api/admin/administrators')).status()).toBe(200)
  })

  test('settings reject javascript: links but accept https', async ({ browser }) => {
    const api = await sessionFor(browser, 'admin')
    const bad = await api.patch('/api/admin/settings/website', { data: { settings: { facebook_url: 'javascript:alert(document.cookie)' } } })
    expect(bad.status()).toBe(400)
    const good = await api.patch('/api/admin/settings/website', { data: { settings: { facebook_url: 'https://www.facebook.com/example' } } })
    expect(good.status()).toBe(200)
  })
})

test.describe('public booking', () => {
  const base = () => ({
    patientName: 'Synthetic Patient', patientEmail: '', patientPhone: '+977 9800000000',
    doctorName: 'Dr. Synthetic API', doctorSlug, appointmentDate: '2099-03-03', appointmentTime: '10:30 AM',
  })

  test('malformed time is a 400, not a 500', async ({ request }) => {
    const res = await request.post('/api/appointments', { data: { ...base(), appointmentTime: 'abcd' }, headers: { 'x-forwarded-for': freshIp() } })
    expect(res.status()).toBe(400)
  })

  test('past dates are rejected', async ({ request }) => {
    const res = await request.post('/api/appointments', { data: { ...base(), appointmentDate: '2001-01-01' }, headers: { 'x-forwarded-for': freshIp() } })
    expect(res.status()).toBe(400)
  })

  test('legit booking succeeds, and the same slot again is a 409', async ({ request }) => {
    const first = await request.post('/api/appointments', { data: base(), headers: { 'x-forwarded-for': freshIp() } })
    expect(first.status()).toBe(200)
    const second = await request.post('/api/appointments', { data: base(), headers: { 'x-forwarded-for': freshIp() } })
    expect(second.status()).toBe(409)
  })

  test('HTML in patient fields is stored as text, not rejected (escaped at email render)', async ({ request }) => {
    const res = await request.post('/api/appointments', {
      data: { ...base(), appointmentTime: '11:30 AM', patientName: '<a href="https://evil.example">Pay now</a>' },
      headers: { 'x-forwarded-for': freshIp() },
    })
    expect(res.status()).toBe(200)
  })

  test('legit: a patient can cancel with their own token, exactly once', async ({ request }) => {
    const res = await request.post('/api/appointments', { data: { ...base(), appointmentTime: '1:00 PM' }, headers: { 'x-forwarded-for': freshIp() } })
    const { appointmentId } = await res.json()
    const { data: tok } = await svc.from('appointment_tokens').select('token').eq('appointment_id', appointmentId).single()
    const ip = freshIp()
    expect((await request.post('/api/appointments/cancel', { data: { token: tok!.token }, headers: { 'x-forwarded-for': ip } })).status()).toBe(200)
    expect((await request.post('/api/appointments/cancel', { data: { token: tok!.token }, headers: { 'x-forwarded-for': ip } })).status()).toBe(409)
  })
})

test('rotating a forged X-Forwarded-For does not bypass the rate limit', async ({ request }) => {
  const realPeer = freshIp()
  const statuses: number[] = []
  for (let i = 0; i < 12; i++) {
    const res = await request.post('/api/contact', {
      data: { name: 'Rate Tester', message: 'synthetic message' },
      headers: { 'x-forwarded-for': `10.9.${i}.1, ${realPeer}` },
    })
    statuses.push(res.status())
  }
  expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true)
  expect(statuses.slice(10)).toEqual([429, 429])
})

// The doctor profile is the one place admin-editable DB text lands in a raw
// <script type="application/ld+json"> tag. (FAQ JSON-LD uses next/script,
// which injects via the DOM and is not HTML-parsed, so it isn't a sink.)
test('admin-editable doctor fields cannot break out of the JSON-LD <script> block', async ({ page }) => {
  const payload = `</script><script>window.__xss = 1</script>`
  const slug = `sec-xss-doc-${stamp}`
  const { data: doc, error } = await svc.from('doctors')
    .insert({ slug, full_name: 'Dr. Synthetic XSS', qualification: payload, is_active: true })
    .select('id').single()
  expect(error).toBeNull()
  try {
    const res = await page.goto(`/doctors/${slug}`)
    expect(res!.status()).toBe(200)
    const html = await res!.text()
    expect(html).toContain('Dr. Synthetic XSS') // the page really rendered this doctor
    expect(html).not.toContain(payload)
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined()
  } finally {
    await svc.from('doctors').delete().eq('id', doc!.id)
  }
})

test('health endpoint does not leak internal error text', async ({ request }) => {
  const body = await (await request.get('/api/health')).text()
  expect(body).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|stack|Error:/)
})

test.describe('patient cancellation page', () => {
  async function book(request: APIRequestContext, time: string) {
    const res = await request.post('/api/appointments', {
      data: { patientName: 'Cancel Flow', patientEmail: '', patientPhone: '9800000000', doctorName: 'Dr. Synthetic API', doctorSlug, appointmentDate: '2099-04-04', appointmentTime: time },
      headers: { 'x-forwarded-for': freshIp() },
    })
    expect(res.status()).toBe(200)
    const { appointmentId } = await res.json()
    const { data } = await svc.from('appointment_tokens').select('token').eq('appointment_id', appointmentId).single()
    return { appointmentId: appointmentId as string, token: data!.token as string }
  }
  const status = async (id: string) => (await svc.from('appointments').select('status').eq('id', id).single()).data!.status

  test('the emailed link resolves (no 404) and merely visiting it does NOT cancel', async ({ page, request }) => {
    const { appointmentId, token } = await book(request, '9:00 AM')
    const res = await page.goto(`/appointments/cancel?token=${token}`)
    expect(res!.status()).toBe(200)
    await expect(page.getByRole('heading', { name: 'Cancel this appointment?' })).toBeVisible()
    expect(await status(appointmentId)).toBe('pending')
  })

  test('confirming on the page cancels it (legit workflow)', async ({ page, request }) => {
    const { appointmentId, token } = await book(request, '9:30 AM')
    await page.goto(`/appointments/cancel?token=${token}`)
    await page.getByRole('button', { name: 'Yes, cancel appointment' }).click()
    await page.waitForURL(/\/appointments\?cancelled=true/)
    expect(await status(appointmentId)).toBe('cancelled')
  })

  test('an invalid token shows a safe message', async ({ page }) => {
    await page.goto(`/appointments/cancel?token=${'0'.repeat(64)}`)
    await expect(page.getByRole('heading', { name: /isn.t valid/ })).toBeVisible()
  })

  test('the state-changing GET endpoint is gone', async ({ request }) => {
    const res = await request.get(`/api/appointments/cancel?token=${'a'.repeat(64)}`)
    expect(res.status()).toBe(405)
  })

  test('a token cannot rewrite a completed visit', async ({ request }) => {
    const { appointmentId, token } = await book(request, '2:00 PM')
    await svc.from('appointments').update({ status: 'completed' }).eq('id', appointmentId)
    await request.post('/api/appointments/cancel', { data: { token }, headers: { 'x-forwarded-for': freshIp() } })
    expect(await status(appointmentId)).toBe('completed')
  })

  test('attacker-chosen cancel_error text is not reflected on the page', async ({ page }) => {
    const bait = 'Card declined call +1-555-0100 now'
    await page.goto(`/appointments?cancel_error=${encodeURIComponent(bait)}`)
    // Check what a visitor sees. (The raw HTML still contains the query string
    // inside Next's escaped router-state JSON, which is never rendered.)
    const visible = await page.locator('body').innerText()
    expect(visible).not.toContain(bait)
    expect(visible).toContain('We couldn’t cancel that appointment'.replace('’', "'"))
  })
})

test('revalidate rejects missing or wrong secrets', async ({ request }) => {
  expect((await request.post('/api/revalidate')).status()).toBe(401)
  expect((await request.post('/api/revalidate?secret=wrong')).status()).toBe(401)
  expect((await request.post('/api/revalidate', { headers: { 'x-revalidate-secret': 'wrong' } })).status()).toBe(401)
})

test('new admin accounts need a 12+ character password', async ({ browser }) => {
  const api = await sessionFor(browser, 'superAdmin')
  const res = await api.post('/api/admin/administrators', {
    data: { first_name: 'Short', last_name: 'Pw', email: `short-${stamp}@example.test`, password: 'elevenchars', confirm_password: 'elevenchars' },
  })
  expect(res.status()).toBe(422)
})
