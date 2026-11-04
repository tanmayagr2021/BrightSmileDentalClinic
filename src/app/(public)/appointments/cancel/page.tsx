import type { Metadata } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'
import { CLINIC_CONTACT } from '@/lib/constants'
import { Button } from '@/components/ui'
import CancelConfirm from './CancelConfirm'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Cancel Appointment',
  robots: { index: false, follow: false },
}

// Patients reach this page from the "Need to cancel?" link in their
// confirmation email. Visiting it never cancels anything by itself — email
// security scanners and link previewers fetch links automatically, so the
// cancellation only happens when the patient presses the button (a POST).
function fmtDate(d: string) {
  return new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}
function fmtTime(t: string) {
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

type State =
  | { kind: 'invalid' }
  | { kind: 'used' }
  | { kind: 'expired' }
  | { kind: 'already-cancelled' }
  | { kind: 'ok'; date: string; time: string; doctor: string | null }

async function lookup(token: string | undefined): Promise<State> {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return { kind: 'invalid' }
  const supabase = createAdminClient()
  const { data: row } = await supabase
    .from('appointment_tokens')
    .select('used_at, expires_at, appointments(appointment_date, appointment_time, status, doctors(full_name))')
    .eq('token', token)
    .eq('token_type', 'cancellation')
    .maybeSingle()
  if (!row) return { kind: 'invalid' }
  if (row.used_at) return { kind: 'used' }
  if (new Date(row.expires_at) < new Date()) return { kind: 'expired' }
  const appt = row.appointments as unknown as {
    appointment_date: string; appointment_time: string; status: string; doctors: { full_name: string } | null
  } | null
  if (!appt) return { kind: 'invalid' }
  if (appt.status === 'cancelled') return { kind: 'already-cancelled' }
  return { kind: 'ok', date: fmtDate(appt.appointment_date), time: fmtTime(appt.appointment_time), doctor: appt.doctors?.full_name ?? null }
}

const MESSAGES: Record<Exclude<State['kind'], 'ok'>, { title: string; body: string }> = {
  invalid: { title: 'This link isn’t valid', body: 'The cancellation link may be incomplete. Please use the link from your confirmation email, or call us and we’ll cancel it for you.' },
  used: { title: 'Already cancelled', body: 'This appointment was already cancelled using this link. If that wasn’t you, please call us.' },
  expired: { title: 'This link has expired', body: 'Please call us and we’ll cancel or move your appointment.' },
  'already-cancelled': { title: 'Already cancelled', body: 'This appointment has already been cancelled. You’re welcome to book a new time.' },
}

export default async function CancelAppointmentPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams
  const state = await lookup(token)

  return (
    <div className="py-16 lg:py-24">
      <div className="mx-auto max-w-xl px-4 sm:px-6">
        <span className="eyebrow mb-3 inline-flex items-center gap-2">
          <span className="inline-block h-px w-5 bg-primary" />
          Your Appointment
        </span>

        {state.kind === 'ok' ? (
          <>
            <h1 className="font-display text-4xl text-dark sm:text-5xl tracking-display">Cancel this appointment?</h1>
            <dl className="mt-8 divide-y divide-dark/10 border-y border-dark/10 font-body text-sm">
              <div className="flex justify-between py-3"><dt className="text-ink-muted">Date</dt><dd className="font-semibold text-dark">{state.date}</dd></div>
              <div className="flex justify-between py-3"><dt className="text-ink-muted">Time</dt><dd className="font-semibold text-dark">{state.time}</dd></div>
              {state.doctor && (
                <div className="flex justify-between py-3"><dt className="text-ink-muted">Doctor</dt><dd className="font-semibold text-dark">{state.doctor}</dd></div>
              )}
            </dl>
            <CancelConfirm token={token!} phone={CLINIC_CONTACT.phone} />
          </>
        ) : (
          <>
            <h1 className="font-display text-4xl text-dark sm:text-5xl tracking-display">{MESSAGES[state.kind].title}</h1>
            <p className="mt-4 font-body text-base text-ink-muted leading-relaxed">{MESSAGES[state.kind].body}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button href="/appointments">Book an appointment</Button>
              <Button href={`tel:${CLINIC_CONTACT.phone.replace(/[^\d+]/g, '')}`} variant="outline">Call {CLINIC_CONTACT.phone}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
