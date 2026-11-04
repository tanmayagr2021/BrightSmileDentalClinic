import { timingSafeEqual } from 'node:crypto'

export { escapeHtml, safeJsonLd, isSafeHttpUrl } from './sanitize'

// Server-only security helpers for API routes (uses node:crypto).

// The client IP as seen by our own reverse proxies. Each trusted proxy
// appends its peer's address to X-Forwarded-For, so the entry TRUSTED_PROXY_HOPS
// from the right is the first one a client cannot forge; anything further left
// is whatever the client sent. Default 1 = Nginx directly in front of Node.
// Set 2 if a CDN/load balancer is added in front of Nginx.
//
// This is only trustworthy if Node is NOT reachable except through those
// proxies — bind `next start` to 127.0.0.1 and firewall port 3000.
export function getClientIp(req: { headers: Headers }): string {
  const hops = Math.max(1, Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? '1', 10) || 1)
  const xff = req.headers.get('x-forwarded-for')
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean)
    const entry = parts[parts.length - hops] ?? parts[0]
    if (entry) return entry
  }
  return 'unknown'
}

// Constant-time comparison of a presented secret against the expected one.
// Fails closed when the expected secret is unset or empty.
export function secretMatches(presented: string | null | undefined, expected: string | undefined): boolean {
  if (!expected || !presented) return false
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// Authorization: Bearer <CRON_SECRET>, failing closed if CRON_SECRET is unset
// (previously "Bearer undefined" was accepted when the env var was missing).
export function isAuthorizedCron(req: { headers: Headers }): boolean {
  const header = req.headers.get('authorization') ?? ''
  const presented = header.startsWith('Bearer ') ? header.slice(7) : null
  return secretMatches(presented, process.env.CRON_SECRET)
}
