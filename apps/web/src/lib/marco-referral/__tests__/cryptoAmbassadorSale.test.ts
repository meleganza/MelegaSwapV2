import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEATURED_OFFER } from 'lib/featured-placement/constants'
import { clearTrendBoostOrdersForTests } from 'lib/monetization/trendBoostOrders'
import handler from 'pages/api/trend-boost/orders'
import { verifyBscPaymentReceipt } from 'lib/monetization/verifyPaymentReceipt'
import { MARCO_REFERRAL_SPLITTER, prepareTokenSplit, readReferralSplit, SPLITTER_EVENT_TOPIC, STABLE_SPLIT_TOKENS } from '../cryptoSplit'

const BUYER = `0x${'1'.repeat(40)}`
const AMBASSADOR = `0x${'a'.repeat(40)}`
const REF = `0x${'9'.repeat(64)}`
const TX = `0x${'ab'.repeat(32)}`
const TREASURY = FEATURED_OFFER.treasuryWallet.toLowerCase()
const SPLIT = { splitter: MARCO_REFERRAL_SPLITTER, chain_id: 56, payment_reference: REF, merchant: TREASURY, referrer: AMBASSADOR, referrer_bps: 3000 }

let sale: { status: number; body: Record<string, unknown> }
let sent: Array<Record<string, unknown>>
let chain: { transaction: unknown; receipt: unknown }

async function call(body: Record<string, unknown>) {
  let status = 0
  let json: any = null
  const res: any = { status: (s: number) => { status = s; return res }, json: (j: unknown) => { json = j; return res }, setHeader: () => res }
  await handler({ method: 'POST', body } as never, res)
  return { status, json }
}
const create = async (paymentAsset = 'BNB') =>
  (await call({ action: 'create', projectId: 'claim:x', projectContract: BUYER, buyerWallet: BUYER, paymentAsset, packageId: 'trend_6h' })).json.order.orderId as string

describe('ambassador sales paid in BNB, USDT or USDC', () => {
  beforeEach(() => {
    clearTrendBoostOrdersForTests()
    process.env.FEATURED_BNB_USD = '870'
    process.env.MARCO_PAY_WEBHOOK_SECRET = 'test-secret'
    process.env.MARCO_PAY_MERCHANT_API_KEY = 'test-key'
    process.env.NEXT_PUBLIC_MARCO_PAY_APPLICATION = 'app_sedafoqw6qlxyxb9l8ds'
    sent = []
    sale = { status: 200, body: { ok: true, net_minor: '2610', discount_minor: '290', split: SPLIT } }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })
      if (String(url).includes('coingecko')) return reply(200, { binancecoin: { usd: 870 } })
      const body = JSON.parse(String(init?.body || '{}'))
      if (String(url).endsWith('/api/public/referral/sale')) {
        sent.push(body)
        return body.event === 'OPEN' ? reply(sale.status, sale.body) : reply(200, { ok: true, credited: true })
      }
      return reply(200, { result: body.method === 'eth_getTransactionByHash' ? chain.transaction : chain.receipt })
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps today’s price and treasury payment when no ambassador is involved', async () => {
    const { json } = await call({ action: 'quote', orderId: await create(), paymentAsset: 'BNB' })
    expect(json.quote.usdReferenceAmount).toBe(29)
    expect(json.prepared).toMatchObject({ to: FEATURED_OFFER.treasuryWallet, data: '0x' })
    expect(json.referral).toBeNull()
    expect(sent).toHaveLength(0)
  })

  it('BNB: 10% off, paid through the splitter, verified on chain, reported once', async () => {
    const orderId = await create()
    const { json } = await call({ action: 'quote', orderId, paymentAsset: 'BNB', referralCode: 'z2hupsyqqw' })
    expect(sent[0]).toMatchObject({ event: 'OPEN', order_ref: `${orderId}:BNB`, amount_minor: '2900', basis: 'LIST', catalog_ref: 'mpp_ref_dex_trend_6h', crypto: { asset: 'BNB', payer_wallet: BUYER } })
    expect(json.quote.usdReferenceAmount).toBe(26.1)
    expect(json.quote.tokenAmount).toBe('0.03000000')
    const word = (v: string) => v.slice(2).padStart(64, '0')
    expect(json.prepared.to).toBe(MARCO_REFERRAL_SPLITTER)
    expect(json.prepared.data).toBe(`0x733fcc97${word(REF)}${word(TREASURY)}${word(AMBASSADOR)}`)

    const net = BigInt(json.prepared.tokenAmountRaw)
    const share = (net * 3000n) / 10000n
    const num = (v: bigint) => v.toString(16).padStart(64, '0')
    const transaction = { hash: TX, from: BUYER, to: MARCO_REFERRAL_SPLITTER, value: json.prepared.valueHex, input: json.prepared.data, blockNumber: '0x1' }
    const log = { address: MARCO_REFERRAL_SPLITTER, topics: [SPLITTER_EVENT_TOPIC, REF, `0x${'0'.repeat(64)}`, `0x${word(TREASURY)}`], data: `0x${word(AMBASSADOR)}${num(net)}${num(net - share)}${num(share)}` }
    chain = { transaction, receipt: { transactionHash: TX, from: BUYER, to: MARCO_REFERRAL_SPLITTER, status: '0x1', blockNumber: '0x1', logs: [log] } }
    await call({ action: 'submit', orderId, transactionHash: TX })
    const done = await call({ action: 'confirm-receipt', orderId, transactionHash: TX })
    expect(done.status).toBe(200)
    expect(done.json.order).toMatchObject({ state: 'ACTIVE', receiptVerified: true })
    expect(done.json.order.referral.reportedAt).toBeTruthy()
    expect(sent[1]).toMatchObject({ event: 'CRYPTO_PAID', order_ref: `${orderId}:BNB`, paid_minor: '2610', tx_hash: TX, net_base: net.toString() })
  })

  it('BNB: a payment that skipped the ambassador does not activate the order', async () => {
    const orderId = await create()
    const { json } = await call({ action: 'quote', orderId, paymentAsset: 'BNB', referralCode: 'z2hupsyqqw' })
    chain = {
      transaction: { hash: TX, from: BUYER, to: TREASURY, value: json.prepared.valueHex, input: '0x', blockNumber: '0x1' },
      receipt: { transactionHash: TX, from: BUYER, to: TREASURY, status: '0x1', blockNumber: '0x1', logs: [] },
    }
    await call({ action: 'submit', orderId, transactionHash: TX })
    // Paid straight to the treasury: no splitter event for this order, so no activation.
    expect((await call({ action: 'confirm-receipt', orderId, transactionHash: TX })).json.error).toBe('TRANSFER_NOT_FOUND')
  })

  it('USDT: 10% off, paid to the treasury', async () => {
    sale.body.split = null
    const { json } = await call({ action: 'quote', orderId: await create('USDT'), paymentAsset: 'USDT', referralCode: 'z2hupsyqqw' })
    expect(json.quote.tokenAmount).toBe('26.10000000')
    expect(json.prepared.to).toBe('0x55d398326f99059fF775485246999027B3197955')
    expect(json.prepared.data).toContain(TREASURY.slice(2))
  })

  it('never trusts another contract, treasury or share, and never charges full price in silence', async () => {
    for (const bad of [{ splitter: AMBASSADOR }, { merchant: AMBASSADOR }, { referrer_bps: 9000 }, { referrer: TREASURY }, { chain_id: 1 }]) {
      sale.body.split = { ...SPLIT, ...bad }
      expect((await call({ action: 'quote', orderId: await create(), paymentAsset: 'BNB', referralCode: 'z2hupsyqqw' })).status).toBe(503)
    }
    sale = { status: 422, body: { ok: false, error_code: 'SELF_REFERRAL' } }
    const own = await call({ action: 'quote', orderId: await create(), paymentAsset: 'BNB', referralCode: 'z2hupsyqqw' })
    expect(own).toMatchObject({ status: 409, json: { error: 'REFERRAL_NOT_APPLICABLE' } })
  })

  it('USDT and USDC split: only with the known contract and that token, approval for the exact amount', async () => {
    const stable = `0x${'5'.repeat(40)}`
    const raw = { ...SPLIT, splitter: stable, token: STABLE_SPLIT_TOKENS.USDT }
    expect(() => readReferralSplit(raw, 'USDT')).toThrow()
    expect(() => readReferralSplit(raw, 'USDT', null)).toThrow()
    expect(readReferralSplit({ ...raw, splitter: '0xb8E45440e449d81a612606834c1f1330a2434a66' }, 'USDT')).toMatchObject({ splitter: '0xb8e45440e449d81a612606834c1f1330a2434a66' })
    expect(() => readReferralSplit(raw, 'USDC', stable)).toThrow()
    expect(() => readReferralSplit(raw, 'BNB', stable)).toThrow()
    expect(() => readReferralSplit({ ...raw, token: undefined }, 'USDT', stable)).toThrow()
    const split = readReferralSplit(raw, 'USDT', stable)!
    const net = 8100000000000000000n
    const word = (v: string) => v.slice(2).padStart(64, '0')
    const num = (v: bigint) => v.toString(16).padStart(64, '0')
    const pay = prepareTokenSplit(split, net.toString())
    expect(pay.approve).toEqual({ to: STABLE_SPLIT_TOKENS.USDT, data: `0x095ea7b3${word(stable)}${num(net)}`, valueHex: '0x0' })
    expect(pay.data).toBe(`0x01712c8f${word(REF)}${word(STABLE_SPLIT_TOKENS.USDT)}${word(TREASURY)}${word(AMBASSADOR)}${num(net)}`)
    const share = (net * 3000n) / 10000n
    const check = (tokenTopic: string, value = '0x0') => {
      chain = {
        transaction: { hash: TX, from: BUYER, to: stable, value, input: pay.data, blockNumber: '0x1' },
        receipt: { transactionHash: TX, from: BUYER, to: stable, status: '0x1', blockNumber: '0x1', logs: [{ address: stable, topics: [SPLITTER_EVENT_TOPIC, REF, `0x${word(tokenTopic)}`, `0x${word(TREASURY)}`], data: `0x${word(AMBASSADOR)}${num(net)}${num(net - share)}${num(share)}` }] },
      }
      return verifyBscPaymentReceipt({ transactionHash: TX, buyerWallet: BUYER, paymentAsset: 'USDT', tokenAmountRaw: net.toString(), treasuryWallet: TREASURY, split })
    }
    expect((await check(STABLE_SPLIT_TOKENS.USDT)).ok).toBe(true)
    expect((await check(STABLE_SPLIT_TOKENS.USDC)).ok).toBe(false)
    expect((await check(STABLE_SPLIT_TOKENS.USDT, '0x1')).ok).toBe(false)
  })
})
