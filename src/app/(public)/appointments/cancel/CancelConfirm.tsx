'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui'

export default function CancelConfirm({ token, phone }: { token: string; phone: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function cancel() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/appointments/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      if (res.ok) {
        router.push('/appointments?cancelled=true')
        return
      }
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Something went wrong. Please call us to cancel.')
    } catch {
      setError('We couldn’t reach the server. Please try again or call us.')
    }
    setBusy(false)
  }

  return (
    <div className="mt-8">
      <div className="flex flex-wrap gap-3">
        <Button onClick={cancel} loading={busy} disabled={busy}>Yes, cancel appointment</Button>
        <Button href="/" variant="outline">Keep my appointment</Button>
      </div>
      {error && (
        <p role="alert" className="mt-4 font-body text-sm text-red-700">{error}</p>
      )}
      <p className="mt-6 font-body text-sm text-ink-muted">
        Want a different time instead? Call us on {phone} and we’ll move it for you.
      </p>
    </div>
  )
}
