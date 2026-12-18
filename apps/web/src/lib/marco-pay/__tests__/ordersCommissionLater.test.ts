import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarcoPayCompletedEvent } from '../contract'
import { payRailCatalog } from '../merchantRails'

vi.mock('@vercel/blob', () => ({ get: vi.fn(), head: vi.fn(), put: vi.fn() }))
vi.mock('lib/featured-placement/eligibility', () => ({
  scheduleFeaturedWindow: (date: Date, duration: number) => ({
    start: date.toISOString(),
    end: new Date(date.getTime() + duration).toISOString(),
  }),
}))
vi.mock('lib/featured-placement/orderStore', () => ({
  clearFeaturedOrdersForTests: vi.fn(),
  createFeaturedOrder: vi.fn(),
  getFeaturedOrder: vi.fn(),
  hydrateFeaturedOrder: vi.fn(async () => null),
  persistFeaturedOrderDurably: vi.fn(),
  updateFeaturedOrder: vi.fn(),
}))
vi.mock('lib/monetization/packages', async () => {
  const actual = await vi.importActual<typeof import('lib/monetization/packages')>('lib/monetization/packages')
  return {
    ...actual,
    getFeaturedPackage: () => ({ id: 'featured_24h', durationMs: 86_400_000, usdPrice: 29 }),
    getVisibilityPackage: () => ({ id: 'trend_1h', durationMs: 3_600_000, usdPrice: 9 }),
  }
})
vi.mock('lib/monetization/trendBoostOrders', () => {
  const orders = new Map<string, any>()
  return {
    clearTrendBoostOrdersForTests: () => orders.clear(),
    getTrendBoostOrder: (id: string) => orders.get(id) ?? null,
    hydrateTrendBoostOrder: async (id: string) => orders.get(id) ?? null,
    createTrendBoostOrder: (input: any) => {
      const order = {
        orderId: `legacy_${orders.size + 1}`,
        state: 'DRAFT',
        receiptVerified: false,
        paymentStatus: 'none',
        treasuryWallet: '0xb6436EF4c7f76bE0f26c0C5C9dB72F2689abF65b',
        chainId: 56,
        ...input,
      }
      orders.set(order.orderId, order)
      return order
    },
    updateTrendBoostOrder: (id: string, patch: any) => {
      const current = orders.get(id)
      if (!current) return null
      const next = { ...current, ...patch }
      orders.set(id, next)
      return next
    },
    activateVerifiedTrendBoostWindow: (id: string) => {
      const current = orders.get(id)
      if (!current?.receiptVerified || current.paymentStatus !== 'confirmed') return null
      if (current.state === 'ACTIVE') return current
      const next = {
        ...current,
        state: 'ACTIVE',
        scheduledStart: new Date().toISOString(),
        scheduledEnd: new Date(Date.now() + 3_600_000).toISOString(),
      }
      orders.set(id, next)
      return next
    },
    persistTrendBoostOrderDurably: async (order: any) => order,
  }
})

let clearFeaturedOrdersForTests: () => void
let clearTrendBoostOrdersForTests: () => void
let getTrendBoostOrder: (orderId: string) => any
let clearMarcoPayOrdersForTests: () => void
let createMarcoPayOrder: (input: any) => Promise<any>
let processMarcoPayCompletedEvent: (event: MarcoPayCompletedEvent) => Promise<any>

const applicationRef = 'app_sedafoqw6qlxyxb9l8ds'

function eventFor(
  orderId: string,
  overrides: Partial<MarcoPayCompletedEvent> = {},
): MarcoPayCompletedEvent {
  const event: MarcoPayCompletedEvent = {
    event_id: '00000000-0000-4000-8000-000000000010',
    event_type: 'payment.completed',
    event_version: '1',
    created_at: new Date().toISOString(),
    application_ref: applicationRef,
    payment_ref: 'pay_order_test_1',
    intent_ref: 'intent_order_test_1',
    product_ref: null,
    merchant_order_ref: orderId,
    reference_currency: 'USD',
    reference_amount_minor: '900',
    marco_amount_minor: '2840000',
    status: 'COMPLETED',
    test_mode: true,
    receipt_ref: 'receipt_order_test_1',
    ...overrides,
  }
  if (!event.test_mode && event.settlement === undefined) {
    const bnb = payRailCatalog().find((rail) => rail.id === 'bnb')
    event.settlement = {
      family: 'evm',
      chain_id: 56,
      token_address: bnb?.token ?? '',
      tx_hash: `0x${'ab'.repeat(32)}`,
      proven: true,
    }
  }
  return event
}

describe('MARCO Pay referral commission recorded later', () => {
  beforeAll(async () => {
    ;({ clearFeaturedOrdersForTests } = await import('lib/featured-placement/orderStore'))
    ;({ clearTrendBoostOrdersForTests, getTrendBoostOrder } = await import('lib/monetization/trendBoostOrders'))
    ;({ clearMarcoPayOrdersForTests, createMarcoPayOrder, processMarcoPayCompletedEvent } = await import('../orders'))
  })
  beforeEach(() => {
    process.env.MARCO_PAY_ORDERS_DIR = '/private/tmp/melega-marco-pay-orders-commission-test'
    clearMarcoPayOrdersForTests()
    clearTrendBoostOrdersForTests()
    clearFeaturedOrdersForTests()
  })
  afterEach(() => clearMarcoPayOrdersForTests())

  const referralQuote = { listedPriceMinor: '900', discountMinor: '90', netPaidMinor: '810', commissionAmountMinor: '243', commissionAsset: 'MARCO' }
  const referral = {
    referral_code: 'founder-1', catalog_ref: 'mpp_ref_dex_trend_1h', listed_price_minor: '900',
    discount_minor: '90', net_paid_minor: '810', commission_amount_base: '0', commission_asset: null,
  }
  const order = (projectId: string) => createMarcoPayOrder({
    applicationRef, projectId, buyerWallet: '0x8fc8ac2af31c67c704da79dc454a6a29507f8fed', serviceId: 'trend-boost',
    packageId: 'trend_1h', referralCode: 'founder-1', referralCatalogRef: 'mpp_ref_dex_trend_1h', referralQuote,
  })

  it('activates when MARCO has not recorded the commission yet (splitter payout)', async () => {
    const created = await order('mm72')
    const result = await processMarcoPayCompletedEvent(eventFor(created.orderId, { reference_amount_minor: '810', test_mode: false, referral }))
    expect(result.order?.state).toBe('ACTIVE')
    expect(getTrendBoostOrder(created.legacyOrderId)?.state).toBe('ACTIVE')
  })

  it('still refuses a recorded commission that is not 30% of the net', async () => {
    const created = await order('mm73')
    await expect(processMarcoPayCompletedEvent(eventFor(created.orderId, {
      reference_amount_minor: '810', test_mode: false, referral: { ...referral, commission_amount_base: '270' },
    }))).rejects.toThrow('COMMISSION_NOT_30_PERCENT_OF_NET')
  })

  it('still refuses a wrong discount even when the commission is not recorded', async () => {
    const created = await order('mm74')
    await expect(processMarcoPayCompletedEvent(eventFor(created.orderId, {
      reference_amount_minor: '810', test_mode: false, referral: { ...referral, discount_minor: '80', net_paid_minor: '820' },
    }))).rejects.toThrow()
  })
})
