import { defineConfig } from '@playwright/test'

// Security regression suite. Deliberately has NO webServer: the default
// e2e config builds the app with .env.local, which points at production
// Supabase. These tests only ever talk to explicitly configured LOCAL targets:
//
//   unit.spec.ts — pure functions, always runs.
//   rls.spec.ts  — needs SECURITY_SUPABASE_URL / _ANON_KEY / _SERVICE_KEY for a
//                  local `supabase start` stack; skipped otherwise, and refuses
//                  any non-localhost URL.
//   api.spec.ts  — needs SECURITY_BASE_URL (a locally started app wired to that
//                  same local Supabase); skipped otherwise.
export default defineConfig({
  testDir: './tests/security',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
})
