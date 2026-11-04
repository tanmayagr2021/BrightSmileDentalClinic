// Isomorphic sanitisation helpers — safe to import from client components
// (no Node-only imports). Server-only helpers live in ./security.ts.

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

// Escapes text for an HTML element body or a quoted attribute value. Used for
// every user-supplied value interpolated into outgoing email HTML.
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c])
}

// Serialises JSON-LD for a <script type="application/ld+json"> block.
// JSON.stringify alone does not escape "<", so a CMS string containing
// "</script>" would close the tag and run as HTML/JS.
export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

// True only for absolute http(s) URLs — rejects javascript:, data:, etc.
export function isSafeHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim() === '') return false
  try {
    const u = new URL(value.trim())
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}
