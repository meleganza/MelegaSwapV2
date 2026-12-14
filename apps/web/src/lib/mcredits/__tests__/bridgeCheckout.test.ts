import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearMCreditsOrdersForTests, signMCreditsBridgeRequest, spendMCreditsForBoost } from 'lib/mcredits/checkout'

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
const AUTH_REF = '0x8fc8ac2af31c67c704da79dc454a6a29507f8fed:featured:featured_24h'
const PAYMENT_ID = '5b1f7d1e-2c3a-4b5d-8e9f-0a1b2c3d4e5f'

type Call = { url: string; init: RequestInit; body: any }

function bridge(opts: { confirmOk?: boolean } = {}) {
  const calls: Call[] = []
  const impl = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url: String(url), init, body })
    if (String(url).endsWith('/reserve')) {
      return new Response(JSON.stringify({ ok: true, payment: { payment_id: PAYMENT_ID, status: 'RESERVED' } }), { status: 200 })
    }
    if (String(url).endsWith('/confirm')) {
      const ok = opts.confirmOk !== false
      return new Response(JSON.stringify(ok ? { ok: true, payment: { payment_id: PAYMENT_ID, status: 'CONFIRMED' } } : { ok: false, error: 'INSUFFICIENT_BALANCE' }), { status: ok ? 200 : 409 })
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

describe('DEX M-Credits checkout uses the MARCO Passport order bridge', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_MARCO_PAY_APPLICATION = APP
    process.env.MARCO_PAY_API_KEY = SECRET
    delete process.env.MARCO_PAY_MERCHANT_API_KEY
    activate.mockClear()
  })
  afterEach(() => {
    clearMCreditsOrdersForTests()
  })

  it('signs like Passport verifies: v1=<hmac of v1.<ts>.<rawBody>>', () => {
    const raw = JSON.stringify({ a: 1 })
    const { timestamp, signature } = signMCreditsBridgeRequest(raw, SECRET, 1_800_000_000)
    expect(timestamp).toBe('1800000000')
    expect(signature).toBe('v1=' + createHmac('sha256', SECRET).update('v1.1800000000.' + raw).digest('hex'))
  })

  it('reserves and confirms on /api/public/mcredits/order/* with signed merchant headers', async () => {
    const { calls, impl } = bridge()
    const order = await spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })
    expect(order.state).toBe('FULFILLED')
    expect(order.reservationId).toBe(PAYMENT_ID)
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/api/public/mcredits/order/reserve',
      '/api/public/mcredits/order/confirm',
    ])
    for (const c of calls) {
      const h = c.init.headers as Record<string, string>
      const raw = String(c.init.body)
      expect(h['marco-application']).toBe(APP)
      expect(Math.abs(Date.now() / 1000 - Number(h['marco-timestamp']))).toBeLessThan(60)
      const expected = createHmac('sha256', SECRET).update('v1.' + h['marco-timestamp'] + '.' + raw).digest('hex')
      expect(h['marco-signature']).toBe('v1=' + expected)
    }
    expect(calls[0].body).toMatchObject({
      merchant_order_ref: AUTH_REF,
      amount_minor: '2900',
      customer_authorization: 'passport_spend_grant_test',
      payment_rail: 'M_CREDITS',
    })
    expect(calls[1].body).toEqual({ payment_id: PAYMENT_ID })
  })

  it('never calls the legacy /api/public/mcredits/{reserve,confirm,release} paths', async () => {
    const { calls, impl } = bridge()
    await spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })
    for (const c of calls) {
      expect(c.url).not.toMatch(/\/api\/public\/mcredits\/(reserve|confirm|release)$/)
    }
  })

  it('releases the bridge payment by payment_id when confirm fails', async () => {
    const { calls, impl } = bridge({ confirmOk: false })
    await expect(spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    })
    const release = calls.find((c) => c.url.endsWith('/release'))
    expect(release).toBeTruthy()
    expect(new URL(release!.url).pathname).toBe('/api/public/mcredits/order/release')
    expect(release!.body.payment_id).toBe(PAYMENT_ID)
  })

  it('refuses to reserve without the authorized order reference', async () => {
    const { calls, impl } = bridge()
    await expect(
      spendMCreditsForBoost({ ...base, authorizationOrderRef: null, fetchImpl: impl as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'MCREDITS_ORDER_REF_REQUIRED' })
    expect(calls).toHaveLength(0)
  })

  it('fails closed when the merchant credentials are not configured', async () => {
    delete process.env.MARCO_PAY_API_KEY
    const { calls, impl } = bridge()
    await expect(spendMCreditsForBoost({ ...base, fetchImpl: impl as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'MCREDITS_MERCHANT_NOT_CONFIGURED',
    })
    expect(calls).toHaveLength(0)
  })
})
