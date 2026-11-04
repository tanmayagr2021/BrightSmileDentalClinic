import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

const LIMIT = 10
const WINDOW_MS = 60_000

let limiter: Ratelimit | null = null

function getLimiter() {
  if (limiter) return limiter
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  limiter = new Ratelimit({
    redis: new Redis({ url, token }),
    limiter: Ratelimit.slidingWindow(LIMIT, '60 s'),
    analytics: false,
  })
  return limiter
}

// In-process fallback used when Upstash isn't configured or is unreachable.
// Previously a missing/failed Upstash meant *no* limit at all on public
// endpoints that write to the DB and send email. This is per-process (each
// PM2 instance counts separately), so it's a floor, not a replacement.
const memoryHits = new Map<string, number[]>()
const MAX_TRACKED_KEYS = 10_000

function memoryLimit(identifier: string): { success: boolean; remaining: number } {
  const now = Date.now()
  const recent = (memoryHits.get(identifier) ?? []).filter((t) => now - t < WINDOW_MS)
  if (recent.length >= LIMIT) {
    memoryHits.set(identifier, recent)
    return { success: false, remaining: 0 }
  }
  recent.push(now)
  memoryHits.set(identifier, recent)
  if (memoryHits.size > MAX_TRACKED_KEYS) {
    // Drop the oldest-inserted key to bound memory under key-spraying.
    const oldest = memoryHits.keys().next().value
    if (oldest !== undefined) memoryHits.delete(oldest)
  }
  return { success: true, remaining: LIMIT - recent.length }
}

let warned = false

export async function rateLimit(identifier: string): Promise<{ success: boolean; remaining: number }> {
  const rl = getLimiter()
  if (rl) {
    try {
      const result = await rl.limit(identifier)
      return { success: result.success, remaining: result.remaining }
    } catch (err) {
      console.error('[rate-limit] Upstash error — using in-memory fallback', err)
    }
  } else if (!warned) {
    warned = true
    console.warn('[rate-limit] UPSTASH_REDIS_REST_URL/TOKEN not set — using in-memory fallback limiter')
  }
  return memoryLimit(identifier)
}

// Test-only: reset fallback state between test cases.
export function __resetMemoryRateLimitForTests() {
  memoryHits.clear()
}
