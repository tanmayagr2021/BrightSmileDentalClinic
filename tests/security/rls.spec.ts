import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Row-Level Security regression tests. These hit a real Postgres/PostgREST,
// so they ONLY run against a local `supabase start` stack with synthetic data:
//
//   SECURITY_SUPABASE_URL=http://127.0.0.1:54321 \
//   SECURITY_SUPABASE_ANON_KEY=... SECURITY_SUPABASE_SERVICE_KEY=... \
//   npx playwright test -c playwright.security.config.ts rls
//
// (`supabase status -o env` prints the local values.)

const URL_ = process.env.SECURITY_SUPABASE_URL ?? ''
const ANON = process.env.SECURITY_SUPABASE_ANON_KEY ?? ''
const SERVICE = process.env.SECURITY_SUPABASE_SERVICE_KEY ?? ''
const isLocal = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(URL_)

test.skip(!URL_ || !ANON || !SERVICE, 'SECURITY_SUPABASE_* not set — local Supabase required')
test.beforeAll(() => {
  if (!isLocal) throw new Error(`Refusing to run RLS tests against non-local URL: ${URL_}`)
})

const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const stamp = Date.now()
let svc: SupabaseClient
let anon: SupabaseClient
let admin: SupabaseClient
let outsider: SupabaseClient
let outsiderId: string
let adminRoleId: string
const apptIds: string[] = []
let doctorId: string

function ok<R extends { data: unknown; error: { message: string } | null }>(r: R, what: string): NonNullable<R['data']> {
  // Throws only on a Supabase error; inserts without .select() legitimately
  // return null data.
  if (r.error) throw new Error(`${what}: ${r.error.message}`)
  return r.data as NonNullable<R['data']>
}

async function signedIn(email: string) {
  const password = `Sec-${stamp}-${Math.random().toString(36).slice(2)}!`
  const u = ok(await svc.auth.admin.createUser({ email, password, email_confirm: true }), 'createUser')
  const c = createClient(URL_, ANON, opts)
  ok(await c.auth.signInWithPassword({ email, password }), 'signIn')
  return { id: u.user!.id, client: c }
}

test.beforeAll(async () => {
  svc = createClient(URL_, SERVICE, opts)
  anon = createClient(URL_, ANON, opts)

  doctorId = ok(await svc.from('doctors').insert({ slug: `sec-doc-${stamp}`, full_name: 'Dr. Synthetic', is_active: true }).select('id').single(), 'doctor').id
  for (const [name, time, ch] of [['PatientA', '10:00:00', 'a'], ['PatientB', '11:00:00', 'b']] as const) {
    const appt = ok(await svc.from('appointments').insert({
      patient_name: name, patient_email: `${name}@example.test`, patient_phone: '9800000000',
      doctor_id: doctorId, appointment_date: '2099-01-01', appointment_time: time, status: 'pending', source: 'website',
    }).select('id').single(), 'appt')
    apptIds.push(appt.id)
    ok(await svc.from('appointment_tokens').insert({ appointment_id: appt.id, token: `${stamp}`.padEnd(64, ch), token_type: 'cancellation' }), 'token')
  }

  adminRoleId = ok(await svc.from('roles').select('id').eq('name', 'admin').single(), 'role').id
  const a = await signedIn(`sec-admin-${stamp}@example.test`)
  ok(await svc.from('admin_users').insert({ id: a.id, email: `sec-admin-${stamp}@example.test`, full_name: 'Sec Admin', role_id: adminRoleId, is_active: true }), 'admin_users')
  admin = a.client
  const o = await signedIn(`sec-outsider-${stamp}@example.test`)
  outsider = o.client
  outsiderId = o.id
})

const SENSITIVE = ['appointments', 'appointment_tokens', 'medical_histories', 'contact_submissions',
  'admin_users', 'audit_log', 'ai_chat_logs', 'newsletter_subscribers', 'media_library']

for (const who of ['anon', 'logged-in non-admin'] as const) {
  for (const table of SENSITIVE) {
    test(`${who} cannot read ${table}`, async () => {
      const client = who === 'anon' ? anon : outsider
      const { data } = await client.from(table).select('*').limit(50)
      expect(data ?? []).toHaveLength(0)
    })
  }
}

test('cancellation tokens cannot be enumerated (cancel-any-appointment chain)', async () => {
  for (const c of [anon, outsider]) {
    const { data } = await c.from('appointment_tokens').select('token, appointment_id')
    expect(data ?? []).toHaveLength(0)
  }
})

test('anon cannot insert, update or delete homepage showcase slides', async () => {
  const marker = `DEFACED-${stamp}`
  const total = async () => (await svc.from('showcase_slides').select('id', { count: 'exact', head: true })).count
  const before = await total()

  expect((await anon.from('showcase_slides').insert({ title: marker })).error).not.toBeNull()
  const upd = await anon.from('showcase_slides').update({ title: marker }).not('id', 'is', null).select('id')
  expect(upd.data ?? []).toHaveLength(0)
  const del = await anon.from('showcase_slides').delete().not('id', 'is', null).select('id')
  expect(del.data ?? []).toHaveLength(0)

  // Ground truth via the service role: nothing changed.
  const { count: marked } = await svc.from('showcase_slides').select('id', { count: 'exact', head: true }).eq('title', marker)
  expect(marked).toBe(0)
  expect(await total()).toBe(before)
})

for (const [table, row] of [
  ['medical_histories', { session_id: 'x', patient_name: 'Injected via anon key' }],
  ['contact_submissions', { name: 'Injected', email: 'x@example.test', message: 'bypasses API rate limit' }],
  ['ai_chat_logs', { session_id: 'x', role: 'user', content: 'bypass' }],
  ['newsletter_subscribers', { email: `bypass-${stamp}@example.test` }],
  ['appointments', { patient_name: 'x', patient_email: 'x@example.test', patient_phone: '1', appointment_date: '2099-01-01', appointment_time: '09:00:00' }],
] as const) {
  test(`anon cannot write directly to ${table} (must go through the API)`, async () => {
    expect((await anon.from(table).insert(row)).error).not.toBeNull()
  })
}

test('anon cannot change an appointment status', async () => {
  const { data } = await anon.from('appointments').update({ status: 'cancelled' }).eq('id', apptIds[0]).select('id')
  expect(data ?? []).toHaveLength(0)
})

test('a logged-in non-admin cannot provision themselves as an admin', async () => {
  const { data } = await outsider.from('admin_users')
    .insert({ id: outsiderId, email: 'x@example.test', full_name: 'x', role_id: adminRoleId }).select('id')
  expect(data ?? []).toHaveLength(0)
})

test('legit: a provisioned admin can read appointments', async () => {
  const { data } = await admin.from('appointments').select('id').in('id', apptIds)
  expect(data ?? []).toHaveLength(2)
})

test('legit: the public can still read visible showcase slides', async () => {
  const { data, error } = await anon.from('showcase_slides').select('id').eq('is_visible', true).limit(1)
  expect(error).toBeNull()
  expect((data ?? []).length).toBeGreaterThan(0)
})

test('legit: an admin can still manage showcase slides', async () => {
  const ins = await admin.from('showcase_slides').insert({ title: `Admin slide ${stamp}` }).select('id').single()
  expect(ins.error).toBeNull()
  const del = await admin.from('showcase_slides').delete().eq('id', ins.data!.id).select('id')
  expect(del.data ?? []).toHaveLength(1)
})

test('the database rejects a double booking even under a race', async () => {
  const row = { patient_name: 'Racer', patient_email: '', patient_phone: '1', doctor_id: doctorId,
    appointment_date: '2099-02-02', appointment_time: '12:00:00', status: 'pending', source: 'website' }
  const rs = await Promise.all([svc.from('appointments').insert(row), svc.from('appointments').insert(row)])
  expect(rs.filter((r) => !r.error)).toHaveLength(1)
  expect(rs.find((r) => r.error)?.error?.code).toBe('23505')
})

test('anon cannot list private storage buckets', async () => {
  for (const b of ['documents', 'misc']) {
    const { data } = await anon.storage.from(b).list()
    expect(data ?? []).toHaveLength(0)
  }
})
