/**
 * Pure pairing URL validation shared by the MV3 service worker and unit tests.
 * @module @prism/prism-browser/extension/pairing
 */

/**
 * Validate that a user-entered pairing URL targets a local loopback Prism Host
 * `/prism-browser/ws` endpoint with a non-empty `token` query parameter.
 * @param raw - raw pairing URL pasted by the user.
 * @returns normalized URL string or `{ ok: false, error }`.
 */
export function validatePairingUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { ok: false, error: 'Pairing URL is required.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    void error // Invalid URL syntax reported to popup UI.
    return { ok: false, error: 'Invalid pairing URL.' }
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'Pairing URL must start with ws:// or wss://.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    return { ok: false, error: 'Pairing URL must target localhost / 127.0.0.1 / [::1].' }
  }
  if (parsed.pathname !== '/prism-browser/ws') {
    return { ok: false, error: 'Pairing URL path must be /prism-browser/ws.' }
  }
  const token = parsed.searchParams.get('token')
  if (!token || token.length < 16) {
    return { ok: false, error: 'Pairing URL is missing a valid token parameter.' }
  }
  return { ok: true, url: parsed.href }
}
