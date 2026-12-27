import type { NextApiHandler } from 'next'
import { arrivalCode, arrivalCookie, arrivalLocation } from 'lib/marco-referral/arrival'
import { normalizeMarcoReferralCode } from 'lib/marco-referral/client'

/** GET ?ref=<code>: where a shared ambassador link lands. Remembers the first one, then opens the site. */
const handler: NextApiHandler = (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store')
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }
  const code = normalizeMarcoReferralCode(req.query.ref)
  if (code && !arrivalCode(req.cookies)) res.setHeader('Set-Cookie', arrivalCookie(code))
  res.setHeader('Location', arrivalLocation(code, req.query))
  return res.status(302).end()
}

export default handler
