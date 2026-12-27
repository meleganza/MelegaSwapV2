/**
 * Customer for life (founder decision 2026-12-27).
 *
 * A project page published from an ambassador link, and the wallet that signed it, stay with that
 * ambassador with no expiry. MARCO Passport keeps the registry and the first ambassador wins.
 * This app only asks "whose customer is this?" and says when an owner published a page.
 * Everything here fails open: without an answer the link saved in the browser is used, as before.
 */
import { postPassportReferral } from './cryptoSale'
import { normalizeMarcoReferralCode } from './client'

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export type ReferralCustomer = { by: 'PROJECT' | 'CUSTOMER' | 'LINK' | 'SELF' | null; code: string | null }

export type ReferralCustomerInput = {
  wallet?: string | null
  contract?: string | null
  chainId?: number | null
  code?: unknown
  orderRef?: string | null
  /** Only after the owner signed the page: ties project and wallet to the ambassador. */
  bind?: boolean
  label?: string | null
}

export async function resolveReferralCustomer(
  input: ReferralCustomerInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ReferralCustomer | null> {
  const wallet = input.wallet && ADDRESS.test(input.wallet) ? input.wallet.toLowerCase() : null
  const project =
    input.contract && ADDRESS.test(input.contract) ? `${input.chainId ?? 56}:${input.contract.toLowerCase()}` : null
  if (!wallet && !project) return null
  try {
    const { status, payload } = await postPassportReferral(
      'customer',
      {
        wallet,
        project_ref: project,
        referral_code: normalizeMarcoReferralCode(input.code),
        order_ref: input.orderRef ?? null,
        bind: input.bind === true,
        project_label: input.label?.trim().slice(0, 80) || null,
      },
      fetchImpl,
    )
    if (status !== 200 || payload.ok !== true) return null
    return {
      by: (payload.by as ReferralCustomer['by']) ?? null,
      code: normalizeMarcoReferralCode(payload.referral_code),
    }
  } catch {
    return null
  }
}

/** The ambassador this order belongs to: the customer's own first, then the link just used. */
export async function ambassadorCodeForOrder(
  presented: string | null,
  input: Omit<ReferralCustomerInput, 'code' | 'bind'>,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const customer = await resolveReferralCustomer({ ...input, code: presented }, fetchImpl)
  return customer?.code ?? presented
}

/** After a signed publication. A short outage must not lose the ambassador, so it tries three times. */
export async function bindProjectToAmbassador(
  input: { wallet: string; contract: string; chainId: number; code: unknown; label: string },
  fetchImpl: typeof fetch = fetch,
  pauseMs = 700,
): Promise<ReferralCustomer | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // eslint-disable-next-line no-await-in-loop
    const customer = await resolveReferralCustomer({ ...input, bind: true }, fetchImpl)
    if (customer) return customer
    // eslint-disable-next-line no-await-in-loop
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, pauseMs * (attempt + 1)))
  }
  return null
}
