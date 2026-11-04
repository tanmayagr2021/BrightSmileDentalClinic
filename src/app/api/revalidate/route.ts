import { revalidatePath } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { secretMatches } from '@/lib/security'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  // Prefer the header (query strings end up in access logs); the query
  // parameter is still accepted for existing callers.
  const secret = req.headers.get('x-revalidate-secret') ?? req.nextUrl.searchParams.get('secret')

  if (!secretMatches(secret, process.env.REVALIDATION_SECRET)) {
    return NextResponse.json({ error: 'Invalid secret' }, { status: 401 })
  }

  let path = '/'
  try {
    const body = await req.json()
    if (typeof body?.path === 'string' && body.path.startsWith('/')) path = body.path
  } catch {
    // body is optional
  }

  revalidatePath(path)
  return NextResponse.json({ revalidated: true, path })
}
