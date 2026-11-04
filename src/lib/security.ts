import { timingSafeEqual } from 'node:crypto'

export { escapeHtml, safeJsonLd, isSafeHttpUrl } from './sanitize'

// Server-only security helpers for API routes (uses node:crypto).

// The client IP as seen by our own reverse proxy. Nginx appends the real
// peer address to X-Forwarded-For, so the RIGHTMOST entry is the one the
// client cannot forge; the leftmost entry is whatever the client sent.
// Assumes exactly one trusted proxy hop (Nginx on the VPS).
export function getClientIp(req: { headers: Headers }): string {
  const xff = req.headers.get('x-forwarded-for')
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean)
    const last = parts[parts.length - 1]
    if (last) return last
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
