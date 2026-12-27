/**
 * Ambassador sales paid in BNB, USDT or USDC (founder decision 2026-12-26).
 *
 * MARCO Passport owns code, discount and commission. Before the customer pays, this server
 * opens the sale there and gets the discounted price. For BNB it also gets the split: the
 * customer pays the MARCO referral splitter, which sends 70% to the treasury and 30% to the
 * ambassador in that same transaction. For USDT and USDC the customer pays the treasury and
 * Passport credits the 30% in Mcredits. After verification the sale is reported once.
 */
import { getMarcoPayApplicationRef, getMarcoPayMerchantApiKey, MARCO_PAY_BASE_URL } from 'lib/marco-pay/contract'
import { resolveMarcoPayWebhookSecret } from 'lib/marco-pay/connectionGrant'
import { signMarcoPayMerchantRequest } from 'lib/marco-pay/gateway'
import { passportProNetMinor } from 'lib/marco-pay/economics'
import { dexReferralCatalogRef } from './catalog'
import { normalizeMarcoReferralCode } from './client'
import { CryptoReferralError, isCryptoReferralAsset, readReferralSplit, type CryptoReferral } from './cryptoSplit'

/** One signed call from this app to MARCO Passport. */
export async function postPassportReferral(
  path: 'sale' | 'customer',
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const applicationRef = getMarcoPayApplicationRef()
  const webhookSecret = await resolveMarcoPayWebhookSecret().catch(() => null)
  const merchantApiKey = getMarcoPayMerchantApiKey()
  const secrets = [webhookSecret, merchantApiKey].filter((v, i, all): v is string => !!v && all.indexOf(v) === i)
  if (!applicationRef || secrets.length === 0) return { status: 0, payload: { error_code: 'MERCHANT_NOT_CONFIGURED' } }
  const rawBody = JSON.stringify({ application_ref: applicationRef, ...body })
  let last: { status: number; payload: Record<string, unknown> } = { status: 0, payload: {} }
  for (const secret of secrets) {
    const { timestamp, signature } = signMarcoPayMerchantRequest({
      rawBody,
      secret,
      timestampSeconds: Math.floor(Date.now() / 1000),
    })
    // eslint-disable-next-line no-await-in-loop
    const response = await fetchImpl(`${MARCO_PAY_BASE_URL}/api/public/referral/${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'marco-application': applicationRef,
        'marco-timestamp': timestamp,
        'marco-signature': signature,
      },
      body: rawBody,
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8_000) : undefined,
    })
    // eslint-disable-next-line no-await-in-loop
    last = { status: response.status, payload: (await response.json().catch(() => ({}))) as Record<string, unknown> }
    // Only an authentication refusal moves on to the next signer.
    if (response.status !== 401 && response.status !== 403) break
  }
  return last
}

/**
 * Opens the sale in Passport. Null when no ambassador is involved. Throws when a referral was
 * presented and cannot be applied, so nobody is charged full price after seeing a discount.
 */
export async function openCryptoReferral(input: {
  orderId: string
  asset: string
  referralCode: unknown
  packageId: string | null | undefined
  listedUsd: number
  buyerWallet: string
  fetchImpl?: typeof fetch
}): Promise<CryptoReferral | null> {
  if (input.referralCode == null || input.referralCode === '' || !isCryptoReferralAsset(input.asset)) return null
  const code = normalizeMarcoReferralCode(input.referralCode)
  const catalogRef = dexReferralCatalogRef(input.packageId ?? null)
  if (!code || !catalogRef) {
    throw new CryptoReferralError('REFERRAL_NOT_APPLICABLE', 'This ambassador link cannot be used for this package.')
  }
  const listedUsdMinor = String(Math.round(input.listedUsd * 100))
  const saleRef = `${input.orderId}:${input.asset}`
  let answer: Awaited<ReturnType<typeof postPassportReferral>>
  try {
    answer = await postPassportReferral(
        'sale',
      {
        event: 'OPEN',
        order_ref: saleRef,
        referral_code: code,
        catalog_ref: catalogRef,
        currency: 'USD',
        basis: 'LIST',
        amount_minor: listedUsdMinor,
        crypto: { asset: input.asset, payer_wallet: input.buyerWallet.toLowerCase() },
      },
      input.fetchImpl ?? fetch,
    )
  } catch {
    answer = { status: 0, payload: {} }
  }
  const { status, payload } = answer
  if (status !== 200 || payload.ok !== true) {
    if (status === 422) {
      throw new CryptoReferralError(
        'REFERRAL_NOT_APPLICABLE',
        payload.error_code === 'SELF_REFERRAL'
          ? 'You cannot use your own ambassador link.'
          : 'This ambassador link is no longer valid.',
      )
    }
    throw new CryptoReferralError('REFERRAL_UNAVAILABLE', 'The ambassador discount could not be verified. Try again in a moment. Nothing was paid.')
  }
  if (payload.net_minor !== passportProNetMinor(listedUsdMinor)) {
    throw new CryptoReferralError('REFERRAL_UNAVAILABLE', 'The ambassador discount could not be verified. Nothing was paid.')
  }
  const split = readReferralSplit(payload.split, input.asset)
  return {
    code,
    saleRef,
    asset: input.asset,
    listedUsdMinor,
    netUsdMinor: String(payload.net_minor),
    split,
    reportedAt: null,
    reportError: null,
  }
}

/** Reports one verified payment. Safe to repeat: Passport records each sale once. */
export async function reportCryptoReferral(
  referral: CryptoReferral,
  payment: { transactionHash: string; tokenAmountRaw: string },
  fetchImpl: typeof fetch = fetch,
): Promise<CryptoReferral> {
  if (referral.reportedAt) return referral
  try {
    const { status, payload } = await postPassportReferral(
        'sale',
      {
        event: 'CRYPTO_PAID',
        order_ref: referral.saleRef,
        paid_minor: referral.netUsdMinor,
        tx_hash: payment.transactionHash.toLowerCase(),
        net_base: payment.tokenAmountRaw,
      },
      fetchImpl,
    )
    if (status === 200 && payload.ok === true) {
      return { ...referral, reportedAt: new Date().toISOString(), reportError: null }
    }
    return { ...referral, reportError: String(payload.error_code || `HTTP_${status}`) }
  } catch {
    return { ...referral, reportError: 'NETWORK' }
  }
}
