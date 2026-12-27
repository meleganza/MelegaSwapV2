import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMCreditsOrdersForTests, spendMCreditsForBoost } from 'lib/mcredits/checkout'

vi.mock('lib/featured-placement/orderStore', () => ({
  createFeaturedOrder: vi.fn((input: { projectId: string }) => ({ orderId: 'featured_' + input.projectId, state: 'DRAFT' })),
  persistFeaturedOrderDurably: vi.fn(async (order: unknown) => order),
  updateFeaturedOrder: vi.fn((_id: string, patch: Record<string, unknown>) => ({ orderId: 'featured_mm72', ...patch })),
}))

vi.mock('lib/featured-placement/eligibility', () => ({
  scheduleFeaturedWindow: (date: Date, duration: number) => ({
    start: date.toISOString(),
    end: new Date(date.getTime() + duration).toISOString(),
  }),
}))

vi.mock('lib/monetization/packages', () => ({
  getFeaturedPackage: () => ({ id: 'featured_24h', durationMs: 86_400_000, usdPrice: 29 }),
  getVisibilityPackage: () => ({ id: 'trend_6h', durationMs: 21_600_000, usdPrice: 29 }),
}))

const activate = vi.fn(() => ({ state: 'ACTIVE' }))
vi.mock('lib/monetization/trendBoostOrders', () => ({
  createTrendBoostOrder: (input: any) => ({ orderId: 'legacy_1', state: 'DRAFT', ...input }),
  updateTrendBoostOrder: (_id: string, patch: any) => ({ orderId: 'legacy_1', ...patch }),
  activateVerifiedTrendBoostWindow: () => activate(),
  persistTrendBoostOrderDurably: async (order: any) => order,
}))

const SECRET = 'test_merchant_secret'
const APP = 'app_dextest1234'
const AUTH_REF = 'dex:featured:featured_24h:8fc8ac2a:1766000000000x1'
const PAYMENT_ID = '5b1f7d1e-2c3a-4b5d-8e9f-0a1b2c3d4e5f'

type Call = { url: string; init: RequestInit; body: any }

function bridge() {
  const calls: Call[] = []
  const impl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
    if (String(url).endsWith('/reserve')) {
      return new Response(JSON.stringify({ ok: true, payment: { payment_id: PAYMENT_ID, status: 'RESERVED' } }), { status: 200 })
    }
    if (String(url).endsWith('/confirm')) {
      return new Response(JSON.stringify({ ok: true, payment: { payment_id: PAYMENT_ID, status: 'CONFIRMED' } }), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true, payment: { payment_id: PAYMENT_ID, status: 'RELEASED' } }), { status: 200 })
  })
  return { calls, impl }
}

const base = {
  projectId: 'mm72',
  buyerWallet: '0x8fc8ac2af31c67c704da79dc454a6a29507f8fed',
  serviceId: 'featured' as const,
  identityToken: 'passport_spend_grant_test',
  authorizationOrderRef: AUTH_REF,
}

describe('DEX M-Credits checkout: signing secret and Passport PRO referral', () => {
  const WEBHOOK_SECRET = 'whsec_test_signing_secret'
  beforeEach(() => {
    process.env.NEXT_PUBLIC_MARCO_PAY_APPLICATION = APP
    process.env.MARCO_PAY_API_KEY = SECRET
    process.env.MARCO_PAY_WEBHOOK_SECRET = WEBHOOK_SECRET
    activate.mockClear()
  })
  afterEach(() => {
    delete process.env.MARCO_PAY_WEBHOOK_SECRET
    clearMCreditsOrdersForTests()
  })

  function withQuote(quote: Record<string, unknown> | null, inner = bridge(), customer: string | null = null) {
    const impl = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/public/referral/customer')) {
        return new Response(JSON.stringify({ ok: true, by: customer ? 'PROJECT' : 'LINK', referral_code: customer }))
      }
      if (String(url).includes('/api/public/referral/quote')) {
        return new Response(JSON.stringify(quote ?? { ok: false, error_code: 'REFERRAL_CODE_INVALID' }), { status: quote ? 200 : 400 })
      }
      return inner.impl(url, init as RequestInit)
    })
    return { calls: inner.calls, impl }
  }

  const QUOTE = {
    ok: true,
    referral_code: 'uxjv4xpsp5',
    catalog_ref: 'mpp_ref_dex_featured_24h',
    listed_price_minor: '2900',
    discount_minor: '290',
    net_paid_minor: '2610',
    commission_amount_minor: '783',
    commission_asset: 'SAME_AS_PAYMENT_ASSET',
  }

  it('signs the bridge with the MARCO Pay signing (webhook) secret first', async () => {
    const { calls, impl } = bridge()
    await spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })
    const h = calls[0].init.headers as Record<string, string>
    const expected = createHmac('sha256', WEBHOOK_SECRET).update('v1.' + h['marco-timestamp'] + '.' + String(calls[0].init.body)).digest('hex')
    expect(h['marco-signature']).toBe('v1=' + expected)
  })

  it('falls back to the merchant API key only after an authentication refusal', async () => {
    const calls: Call[] = []
    const impl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
      const h = init.headers as Record<string, string>
      const signedWithKey =
        h['marco-signature'] === 'v1=' + createHmac('sha256', SECRET).update('v1.' + h['marco-timestamp'] + '.' + String(init.body)).digest('hex')
      if (!signedWithKey) return new Response(JSON.stringify({ ok: false, error: 'SIGNATURE_INVALID' }), { status: 401 })
      return bridge().impl(url, init)
    })
    const order = await spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })
    expect(order.state).toBe('FULFILLED')
    expect(calls.filter((c) => c.url.endsWith('/reserve'))).toHaveLength(2)
  })

  it('binds a verified PRO referral and reserves the net price MARCO quoted', async () => {
    const { calls, impl } = withQuote(QUOTE)
    const order = await spendMCreditsForBoost({
      ...base,
      referralCode: 'UXJV4XPSP5',
      referralDestination: 'melega-dex',
      expectedAmountMinor: '2610',
      fetchImpl: impl as unknown as typeof fetch,
    })
    expect(order.state).toBe('FULFILLED')
    expect(order.referenceAmountMinor).toBe('2610')
    expect(order.referralCode).toBe('uxjv4xpsp5')
    expect(order.referralDiscountMinor).toBe('290')
    expect(calls[0].body).toMatchObject({
      amount_minor: '2610',
      referral_code: 'uxjv4xpsp5',
      catalog_ref: 'mpp_ref_dex_featured_24h',
      destination_ref: 'melega-dex',
    })
  })

  it('a project brought by an ambassador pays that ambassador, not the link used later', async () => {
    const { calls, impl } = withQuote({ ...QUOTE, referral_code: 'first-one' }, bridge(), 'first-one')
    const order = await spendMCreditsForBoost({
      ...base,
      projectContract: '0x' + 'c'.repeat(40),
      referralCode: 'later-link',
      expectedAmountMinor: '2610',
      fetchImpl: impl as unknown as typeof fetch,
    })
    expect(order.referralCode).toBe('first-one')
    expect(calls[0].body.referral_code).toBe('first-one')
  })

  it('refuses before any spend when MARCO does not confirm the referral', async () => {
    const { calls, impl } = withQuote(null)
    await expect(
      spendMCreditsForBoost({ ...base, referralCode: 'not-a-pro', fetchImpl: impl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'REFERRAL_NOT_VERIFIED' })
    expect(calls).toHaveLength(0)
  })

  it('refuses before any spend when the customer authorized a different amount', async () => {
    const { calls, impl } = withQuote(QUOTE)
    await expect(
      spendMCreditsForBoost({ ...base, referralCode: 'uxjv4xpsp5', expectedAmountMinor: '2900', fetchImpl: impl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH' })
    expect(calls).toHaveLength(0)
  })
})
