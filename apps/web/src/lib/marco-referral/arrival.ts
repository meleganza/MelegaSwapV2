import { normalizeMarcoReferralCode } from './client'

/**
 * The ambassador link a visitor first arrived with, kept by this server in a first-party cookie.
 * melega.finance passes /api through to this app, so the cookie is there when the owner publishes
 * a project page, whatever page or app version the visitor uses. The first link wins.
 */
export const ARRIVAL_COOKIE = 'marco_ambassador'
const MAX_AGE_SECONDS = 400 * 24 * 60 * 60

export function arrivalCode(cookies: Partial<Record<string, string>> | undefined): string | null {
  return normalizeMarcoReferralCode(cookies?.[ARRIVAL_COOKIE])
}

export function arrivalCookie(code: string): string {
  return `${ARRIVAL_COOKIE}=${code}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`
}

const word = (value: unknown) => (typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value) ? value : null)

/** Always the home page of the same site, with the link parameters the page itself reads. */
export function arrivalLocation(code: string | null, query: Partial<Record<string, string | string[]>>): string {
  if (!code) return '/'
  const params = new URLSearchParams({ ref: code })
  const rd = word(query.rd)
  const rc = word(query.rc)
  if (rd) params.set('rd', rd)
  if (rc) params.set('rc', rc)
  return `/?${params}`
}
