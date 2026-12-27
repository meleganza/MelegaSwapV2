import type { NextApiHandler } from 'next'
import { arrivalCode } from 'lib/marco-referral/arrival'
import { resolveReferralCustomer } from 'lib/marco-referral/customer'

/**
 * GET ?wallet=&contract=&chainId=&code= : the ambassador whose price applies to this customer or
 * project, also on a new device with no link saved. Read only: it never ties anybody to anybody.
 */
const handler: NextApiHandler = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store')
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }
  const one = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const chainId = Number(one(req.query.chainId) || 56)
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return res.status(400).json({ ok: false, error: 'INVALID_CHAIN' })
  const wallet = one(req.query.wallet)
  const contract = one(req.query.contract)
  if (![wallet, contract].some((value) => /^0x[0-9a-fA-F]{40}$/.test(value))) {
    return res.status(400).json({ ok: false, error: 'WALLET_OR_CONTRACT_REQUIRED' })
  }
  const customer = await resolveReferralCustomer({ wallet, contract, chainId, code: one(req.query.code) || arrivalCode(req.cookies) })
  if (!customer) return res.status(503).json({ ok: false, error: 'REFERRAL_UNAVAILABLE' })
  return res.status(200).json({ ok: true, by: customer.by, code: customer.code })
}

export default handler
