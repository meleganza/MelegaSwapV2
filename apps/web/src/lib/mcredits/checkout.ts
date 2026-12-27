import { createHmac, randomBytes } from 'crypto'
import {
  getMarcoPayApplicationRef,
  getMarcoPayMerchantApiKey,
} from 'lib/marco-pay/contract'
import { resolveMarcoPayWebhookSecret } from 'lib/marco-pay/connectionGrant'
import { dexReferralCatalogRef } from 'lib/marco-referral/catalog'
import { normalizeMarcoReferralCode, quoteMarcoReferralForCheckout } from 'lib/marco-referral/client'
import { ambassadorCodeForOrder } from 'lib/marco-referral/customer'
import {
  createFeaturedOrder,
  persistFeaturedOrderDurably,
  updateFeaturedOrder,
} from 'lib/featured-placement/orderStore'
import { scheduleFeaturedWindow } from 'lib/featured-placement/eligibility'
import {
  activateVerifiedTrendBoostWindow,
  createTrendBoostOrder,
  persistTrendBoostOrderDurably,
  updateTrendBoostOrder,
} from 'lib/monetization/trendBoostOrders'
import {
  getFeaturedPackage,
  getVisibilityPackage,
  type VisibilityProductId,
} from 'lib/monetization/packages'
import { canAcceptMCreditsPayment } from 'lib/monetization/visibilityRuntime'
import type { CommercialServiceId } from 'views/shared/monetization/commercialCheckoutTypes'

export class MCreditsGatewayError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'MCreditsGatewayError'
  }
}

export type MCreditsOrder = {
  orderId: string
  reservationId: string | null
  state: 'CREATED' | 'RESERVED' | 'FULFILLED' | 'RELEASED' | 'FAILED'
  serviceId: Exclude<CommercialServiceId, 'liquidity' | 'create-farm' | 'create-pool' | 'claim-project'>
  packageId: string
  projectId: string
  buyerWallet: string
  referenceAmountMinor: string
  listedAmountMinor?: string
  referralCode?: string | null
  referralDiscountMinor?: string | null
  createdAt: string
}

type SpendInput = {
  projectId: string
  projectSlug?: string | null
  projectContract?: string | null
  buyerWallet: string
  serviceId: MCreditsOrder['serviceId']
  packageId?: string | null
  targetId?: string | null
  identityToken?: string | null
  /**
   * The merchant order reference the customer authorized in MARCO Passport
   * (sdk.authorizeMCreditsSpend). The spend grant is bound to it, so the bridge
   * reserve must use the same reference.
   */
  authorizationOrderRef?: string | null
  /** Optional Passport PRO referral (first-touch ?ref= code). MARCO verifies it before any spend. */
  referralCode?: string | null
  referralDestination?: string | null
  referralCampaign?: string | null
  /** The amount the customer's spend grant was issued for; a different server price is refused before any spend. */
  expectedAmountMinor?: string | null
  fetchImpl?: typeof fetch
}

const MEMORY = new Map<string, MCreditsOrder>()
const IDEMPOTENCY = new Map<string, string>()

function marcoOrigin(): string {
  return 'https://marco.melega.ai'
}

// MARCO Passport M-Credits order bridge (live endpoints). The legacy
// /api/public/mcredits/{reserve,confirm,release} paths are not published (404 / 406).
const BRIDGE = {
  reserve: '/api/public/mcredits/order/reserve',
  confirm: '/api/public/mcredits/order/confirm',
  release: '/api/public/mcredits/order/release',
} as const

const ORDER_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,119}$/

type BridgeConfig = { applicationRef: string; secrets: string[]; merchantApiKey: string | null }

/**
 * MP125: the bridge verifies the HMAC with the application's MARCO Pay signing
 * secret (the webhook endpoint secret). The merchant API key is kept as a
 * fallback signer and as the Bearer credential, so an older binding keeps working.
 */
async function bridgeConfig(): Promise<BridgeConfig> {
  const applicationRef = getMarcoPayApplicationRef()
  const webhookSecret = await resolveMarcoPayWebhookSecret().catch(() => null)
  const merchantApiKey = getMarcoPayMerchantApiKey()
  const secrets = [webhookSecret, merchantApiKey].filter((v, i, all): v is string => !!v && all.indexOf(v) === i)
  if (!applicationRef || secrets.length === 0) {
    throw new MCreditsGatewayError('MCREDITS_MERCHANT_NOT_CONFIGURED', 'M-Credits merchant credentials are not configured.')
  }
  return { applicationRef, secrets, merchantApiKey }
}

/** Merchant signature: HMAC-SHA256 over `v1.<timestamp>.<rawBody>`, sent as `v1=<hex>`. */
export function signMCreditsBridgeRequest(rawBody: string, secret: string, timestampSeconds: number) {
  const timestamp = String(timestampSeconds)
  const signature = `v1=${createHmac('sha256', secret).update(`v1.${timestamp}.${rawBody}`).digest('hex')}`
  return { timestamp, signature }
}

async function postBridge(
  path: string,
  body: Record<string, unknown>,
  cfg: BridgeConfig,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; payment_id?: string; payment_status?: string; error?: string }> {
  const rawBody = JSON.stringify(body)
  let response: Response | null = null
  for (const secret of cfg.secrets) {
    const { timestamp, signature } = signMCreditsBridgeRequest(rawBody, secret, Math.floor(Date.now() / 1000))
    response = await fetchImpl(`${marcoOrigin()}${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(cfg.merchantApiKey ? { authorization: `Bearer ${cfg.merchantApiKey}` } : {}),
        'marco-application': cfg.applicationRef,
        'marco-timestamp': timestamp,
        'marco-signature': signature,
      },
      body: rawBody,
    })
    // Only an authentication refusal moves on to the next signer; nothing was reserved.
    if (response.status !== 401 && response.status !== 403) break
  }
  if (!response) return { ok: false, status: 0, error: 'MCREDITS_MERCHANT_NOT_CONFIGURED' }
  const payload = (await response.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    payment?: { payment_id?: string; status?: string }
  }
  return {
    ok: response.ok && payload.ok !== false,
    status: response.status,
    payment_id: payload.payment?.payment_id,
    payment_status: payload.payment?.status,
    error: payload.error,
  }
}

export async function spendMCreditsForBoost(input: SpendInput): Promise<MCreditsOrder> {
  if (input.identityToken?.startsWith('mpk_') || input.identityToken?.startsWith('whsec')) {
    throw new MCreditsGatewayError('MCREDITS_SECRET_REJECTED', 'M-Credits cannot use MARCO Pay server secrets.')
  }
  if (!input.identityToken?.trim()) {
    throw new MCreditsGatewayError('MCREDITS_IDENTITY_REQUIRED', 'M-Credits require a MARCO Passport session.')
  }
  if (!canAcceptMCreditsPayment(input.serviceId)) {
    throw new MCreditsGatewayError('SERVICE_NOT_FULFILLABLE', 'This service cannot be fulfilled with M-Credits yet.')
  }
  const pkg =
    input.serviceId === 'featured'
      ? getFeaturedPackage(input.packageId)
      : getVisibilityPackage(input.serviceId as VisibilityProductId, input.packageId)
  const orderRef = (input.authorizationOrderRef ?? '').trim()
  if (!ORDER_REF_PATTERN.test(orderRef)) {
    throw new MCreditsGatewayError(
      'MCREDITS_ORDER_REF_REQUIRED',
      'M-Credits need the order reference authorized by the customer.',
    )
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const listedMinor = String(Math.round(pkg.usdPrice * 100))
  // Passport PRO referral: MARCO prices it (10% off the listed price) and refuses a mismatch.
  const presentedCode = input.referralCode ? normalizeMarcoReferralCode(input.referralCode) : null
  // The first ambassador of this project or customer wins over the link just used.
  const referralCode = presentedCode
    ? await ambassadorCodeForOrder(
        presentedCode,
        { wallet: input.buyerWallet, contract: input.projectContract ?? null, orderRef },
        fetchImpl,
      )
    : null
  const catalogRef = referralCode ? dexReferralCatalogRef(String(pkg.id)) : null
  let amountMinor = listedMinor
  let referralDiscountMinor: string | null = null
  if (referralCode && catalogRef) {
    const quote = await quoteMarcoReferralForCheckout({
      code: referralCode,
      catalogRef,
      destinationRef: input.referralDestination ?? null,
      campaignRef: input.referralCampaign ?? null,
      fetchImpl,
    })
    if (!quote || quote.listed_price_minor !== listedMinor) {
      throw new MCreditsGatewayError('REFERRAL_NOT_VERIFIED', 'This referral discount could not be confirmed. Nothing was spent.')
    }
    amountMinor = quote.net_paid_minor
    referralDiscountMinor = quote.discount_minor
  }
  if (input.expectedAmountMinor && input.expectedAmountMinor !== amountMinor) {
    throw new MCreditsGatewayError('AMOUNT_MISMATCH', 'The M-Credits price changed. Review the order and try again.')
  }
  // One customer authorization (order reference) for one purchase: both form the idempotency key.
  const idempotencyKey = `${input.buyerWallet.toLowerCase()}|${orderRef}|${input.serviceId}|${pkg.id}|${input.projectId}`
  const existingId = IDEMPOTENCY.get(idempotencyKey)
  const existing = existingId ? MEMORY.get(existingId) : null
  if (existing?.state === 'FULFILLED') return existing
  if (existing && existing.state !== 'FAILED' && existing.state !== 'RELEASED') {
    throw new MCreditsGatewayError('MCREDITS_IN_FLIGHT', 'This purchase is already in progress.')
  }
  const now = new Date().toISOString()
  const order: MCreditsOrder = {
    orderId: `mc_${randomBytes(12).toString('hex')}`,
    reservationId: null,
    state: 'CREATED',
    serviceId: input.serviceId,
    packageId: String(pkg.id),
    projectId: input.projectId,
    buyerWallet: input.buyerWallet.toLowerCase(),
    referenceAmountMinor: amountMinor,
    listedAmountMinor: listedMinor,
    referralCode: catalogRef ? referralCode : null,
    referralDiscountMinor,
    createdAt: now,
  }
  MEMORY.set(order.orderId, order)
  IDEMPOTENCY.set(idempotencyKey, order.orderId)
  const identity = input.identityToken.trim()
  let cfg: BridgeConfig
  try {
    cfg = await bridgeConfig()
  } catch (cause) {
    order.state = 'FAILED'
    MEMORY.set(order.orderId, { ...order })
    throw cause
  }
  let reservationId: string | null = null
  try {
    const reserved = await postBridge(
      BRIDGE.reserve,
      {
        merchant_order_ref: orderRef,
        amount_minor: amountMinor,
        customer_authorization: identity,
        payment_rail: 'M_CREDITS',
        item: input.serviceId,
        ...(catalogRef && referralCode
          ? {
              referral_code: referralCode,
              catalog_ref: catalogRef,
              destination_ref: input.referralDestination ?? null,
              campaign_ref: input.referralCampaign ?? null,
            }
          : {}),
      },
      cfg,
      fetchImpl,
    )
    if (!reserved.ok || !reserved.payment_id) {
      throw new MCreditsGatewayError(reserved.error || 'MCREDITS_RESERVE_FAILED', 'M-Credits could not reserve this purchase.')
    }
    reservationId = reserved.payment_id
    order.reservationId = reservationId
    order.state = 'RESERVED'
    MEMORY.set(order.orderId, { ...order })

    const confirmed = await postBridge(BRIDGE.confirm, { payment_id: reservationId }, cfg, fetchImpl)
    if (!confirmed.ok || (confirmed.payment_status && confirmed.payment_status !== 'CONFIRMED')) {
      throw new MCreditsGatewayError(confirmed.error || 'MCREDITS_CONFIRM_FAILED', 'M-Credits could not confirm this purchase.')
    }

    if (input.serviceId === 'featured') {
      const legacy = createFeaturedOrder({
        projectId: input.projectId,
        projectSlug: input.projectSlug ?? null,
        projectContract: input.projectContract ?? null,
        buyerWallet: input.buyerWallet,
        paymentAsset: 'MARCO',
        packageId: String(pkg.id),
        sourceFlow: 'project-page',
      })
      const window = scheduleFeaturedWindow(new Date(), pkg.durationMs, 'ms')
      const activated =
        updateFeaturedOrder(legacy.orderId, {
          state: 'ELIGIBILITY_PENDING',
          paymentStatus: 'confirmed',
          receiptVerified: true,
          eligibilityStatus: 'pending',
          scheduledStart: window.start,
          scheduledEnd: window.end,
          rotationStatus: 'candidate',
          lastError: null,
        }) ?? legacy
      await persistFeaturedOrderDurably(activated)
    } else {
      const legacy = createTrendBoostOrder({
        projectId: input.projectId,
        projectSlug: input.projectSlug ?? null,
        projectContract: input.projectContract ?? null,
        buyerWallet: input.buyerWallet,
        paymentAsset: 'MARCO',
        packageId: String(pkg.id),
        serviceId: input.serviceId as VisibilityProductId,
        targetId: input.targetId ?? null,
      })
      updateTrendBoostOrder(legacy.orderId, {
        state: 'PAYMENT_CONFIRMED',
        paymentStatus: 'confirmed',
        receiptVerified: true,
        lastError: null,
      })
      const activated = activateVerifiedTrendBoostWindow(legacy.orderId)
      if (!activated) throw new MCreditsGatewayError('MCREDITS_ACTIVATION_FAILED', 'M-Credits fulfilment failed.')
      await persistTrendBoostOrderDurably(activated)
    }
    order.state = 'FULFILLED'
    MEMORY.set(order.orderId, { ...order })
    IDEMPOTENCY.set(idempotencyKey, order.orderId)
    return order
  } catch (cause) {
    if (reservationId) {
      await postBridge(
        BRIDGE.release,
        { payment_id: reservationId, reason: 'DEX_FULFILMENT_FAILED' },
        cfg,
        fetchImpl,
      ).catch(() => ({ ok: false }))
      order.state = 'RELEASED'
    } else {
      order.state = 'FAILED'
    }
    MEMORY.set(order.orderId, { ...order })
    throw cause
  }
}

export function clearMCreditsOrdersForTests() {
  MEMORY.clear()
  IDEMPOTENCY.clear()
}

export function getMCreditsOrder(orderId: string): MCreditsOrder | null {
  return MEMORY.get(orderId) ?? null
}
