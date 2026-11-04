import { test, expect } from '@playwright/test'
import { escapeHtml, safeJsonLd, isSafeHttpUrl } from '@/lib/sanitize'
import { getClientIp, secretMatches, isAuthorizedCron } from '@/lib/security'
import { rateLimit, __resetMemoryRateLimitForTests } from '@/lib/rate-limit'

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) })

test.describe('escapeHtml (email templates)', () => {
  test('neutralises markup and attribute breakouts', () => {
    const payload = `<a href="https://evil.example">Verify payment</a><img src=x onerror=alert(1)>'`
    const out = escapeHtml(payload)
    expect(out).not.toContain('<')
    expect(out).not.toContain('>')
    expect(out).not.toContain('"')
    expect(out).not.toContain("'")
    expect(out).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;')
  })

  test('leaves ordinary names readable', () => {
    expect(escapeHtml('Basant Chaudhary')).toBe('Basant Chaudhary')
    expect(escapeHtml(undefined)).toBe('')
  })
})

test.describe('safeJsonLd', () => {
  test('a CMS string cannot close the <script> block', () => {
    const out = safeJsonLd({ answer: '</script><script>alert(document.cookie)</script>' })
    expect(out).not.toContain('</script')
    expect(out).not.toContain('<')
  })

  test('still round-trips to the same data', () => {
    const data = { '@type': 'FAQPage', q: 'Is it <safe> & sound?', s: 'line sep' }
    expect(JSON.parse(safeJsonLd(data))).toEqual(data)
  })
})

test.describe('getClientIp (rate-limit key)', () => {
  test('uses the proxy-appended rightmost X-Forwarded-For entry, not the client-supplied one', () => {
    // Client sends a forged XFF; Nginx appends the real peer address.
    expect(getClientIp(req({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }))).toBe('203.0.113.9')
  })

  test('rotating a forged leftmost value does not change the key', () => {
    const a = getClientIp(req({ 'x-forwarded-for': '10.0.0.1, 203.0.113.9' }))
    const b = getClientIp(req({ 'x-forwarded-for': '10.0.0.2, 203.0.113.9' }))
    expect(a).toBe(b)
  })

  test('falls back to unknown without the header', () => {
    expect(getClientIp(req({}))).toBe('unknown')
  })

  test('TRUSTED_PROXY_HOPS=2 skips the CDN hop but still ignores forged entries', () => {
    process.env.TRUSTED_PROXY_HOPS = '2'
    try {
      // forged, real client (added by CDN), CDN edge (added by Nginx)
      expect(getClientIp(req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 192.0.2.1' }))).toBe('203.0.113.9')
    } finally {
      delete process.env.TRUSTED_PROXY_HOPS
    }
  })
})

test.describe('isSafeHttpUrl (settings links)', () => {
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>', 'vbscript:x', '//evil.example', 'not a url']) {
    test(`rejects ${bad}`, () => expect(isSafeHttpUrl(bad)).toBe(false))
  }
  for (const good of ['https://maps.app.goo.gl/abc', 'https://www.instagram.com/clinic', 'http://example.com']) {
    test(`accepts ${good}`, () => expect(isSafeHttpUrl(good)).toBe(true))
  }
})

test.describe('cron authorization', () => {
  const original = process.env.CRON_SECRET
  test.afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = original
  })

  test('fails closed when CRON_SECRET is unset (previously "Bearer undefined" passed)', () => {
    delete process.env.CRON_SECRET
    expect(isAuthorizedCron(req({ authorization: 'Bearer undefined' }))).toBe(false)
    expect(isAuthorizedCron(req({ authorization: 'Bearer ' }))).toBe(false)
  })

  test('fails closed when CRON_SECRET is empty', () => {
    process.env.CRON_SECRET = ''
    expect(isAuthorizedCron(req({ authorization: 'Bearer ' }))).toBe(false)
  })

  test('accepts only the exact secret', () => {
    process.env.CRON_SECRET = 'test-secret-value'
    expect(isAuthorizedCron(req({ authorization: 'Bearer test-secret-value' }))).toBe(true)
    expect(isAuthorizedCron(req({ authorization: 'Bearer test-secret-valuX' }))).toBe(false)
    expect(isAuthorizedCron(req({ authorization: 'test-secret-value' }))).toBe(false)
    expect(isAuthorizedCron(req({}))).toBe(false)
  })

  test('secretMatches handles length mismatch without throwing', () => {
    expect(secretMatches('short', 'much-longer-secret')).toBe(false)
  })
})

test.describe('rateLimit fallback when Upstash is not configured', () => {
  const saved = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN }
  test.beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.UPSTASH_REDIS_REST_TOKEN
    __resetMemoryRateLimitForTests()
  })
  test.afterAll(() => {
    if (saved.url) process.env.UPSTASH_REDIS_REST_URL = saved.url
    if (saved.token) process.env.UPSTASH_REDIS_REST_TOKEN = saved.token
  })

  test('blocks the 11th request in a minute (previously unlimited)', async () => {
    for (let i = 0; i < 10; i++) expect((await rateLimit('appt:203.0.113.9')).success).toBe(true)
    expect((await rateLimit('appt:203.0.113.9')).success).toBe(false)
  })

  test('limits are per-key, so one client cannot exhaust another', async () => {
    for (let i = 0; i < 10; i++) await rateLimit('appt:203.0.113.9')
    expect((await rateLimit('appt:198.51.100.7')).success).toBe(true)
  })
})
