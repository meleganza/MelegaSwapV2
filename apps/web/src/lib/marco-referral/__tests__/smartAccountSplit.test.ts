import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEATURED_OFFER } from 'lib/featured-placement/constants'
import { clearTrendBoostOrdersForTests, updateTrendBoostOrder } from 'lib/monetization/trendBoostOrders'
import handler from 'pages/api/trend-boost/orders'
import { MARCO_REFERRAL_SPLITTER, SPLITTER_EVENT_TOPIC } from '../cryptoSplit'

const BUYER = `0x${'1'.repeat(40)}`
const AMBASSADOR = `0x${'a'.repeat(40)}`
const DELEGATION_MANAGER = '0xdb9b1e94b5b69df7e401ddbede43491141047db3'
const REF = `0x${'9'.repeat(64)}`
const TX = `0x${'ab'.repeat(32)}`
const TREASURY = FEATURED_OFFER.treasuryWallet.toLowerCase()
const SPLIT = { splitter: MARCO_REFERRAL_SPLITTER, chain_id: 56, payment_reference: REF, merchant: TREASURY, referrer: AMBASSADOR, referrer_bps: 3000 }
const word = (v: string) => v.slice(2).padStart(64, '0')
const num = (v: bigint) => v.toString(16).padStart(64, '0')

let chain: { transaction: unknown; receipt: unknown; blockTime: number }

async function call(body: Record<string, unknown>) {
  let status = 0
  let json: any = null
  const res: any = { status: (s: number) => { status = s; return res }, json: (j: unknown) => { json = j; return res }, setHeader: () => res }
  await handler({ method: 'POST', body } as never, res)
  return { status, json }
}

async function quoted() {
  const orderId = (await call({ action: 'create', projectId: 'claim:x', projectContract: BUYER, buyerWallet: BUYER, paymentAsset: 'BNB', packageId: 'trend_6h' })).json.order.orderId as string
  const { json } = await call({ action: 'quote', orderId, paymentAsset: 'BNB', referralCode: 'z2hupsyqqw' })
  const net = BigInt(json.prepared.tokenAmountRaw)
  const share = (net * 3000n) / 10000n
  const log = { address: MARCO_REFERRAL_SPLITTER, topics: [SPLITTER_EVENT_TOPIC, REF, `0x${'0'.repeat(64)}`, `0x${word(TREASURY)}`], data: `0x${word(AMBASSADOR)}${num(net)}${num(net - share)}${num(share)}` }
  // MetaMask smart account: the wallet's own transaction calls the Delegation Manager with value 0.
  chain = {
    transaction: { hash: TX, from: BUYER, to: DELEGATION_MANAGER, value: '0x0', input: '0xcef6d209', blockNumber: '0x1' },
    receipt: { transactionHash: TX, from: BUYER, to: DELEGATION_MANAGER, status: '0x1', blockNumber: '0x1', logs: [log] },
    blockTime: Math.floor(Date.now() / 1000),
  }
  await call({ action: 'submit', orderId, transactionHash: TX })
  return { orderId, log }
}

describe('ambassador BNB payments from smart accounts', () => {
  beforeEach(() => {
    clearTrendBoostOrdersForTests()
    process.env.FEATURED_BNB_USD = '870'
    process.env.MARCO_PAY_WEBHOOK_SECRET = 'test-secret'
    process.env.MARCO_PAY_MERCHANT_API_KEY = 'test-key'
    process.env.NEXT_PUBLIC_MARCO_PAY_APPLICATION = 'app_sedafoqw6qlxyxb9l8ds'
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })
      if (String(url).includes('coingecko')) return reply(200, { binancecoin: { usd: 870 } })
      const body = JSON.parse(String(init?.body || '{}'))
      if (String(url).endsWith('/api/public/referral/sale')) {
        return body.event === 'OPEN' ? reply(200, { ok: true, net_minor: '2610', discount_minor: '290', split: SPLIT }) : reply(200, { ok: true })
      }
      if (body.method === 'eth_getBlockByNumber') return reply(200, { result: { timestamp: '0x' + chain.blockTime.toString(16) } })
      return reply(200, { result: body.method === 'eth_getTransactionByHash' ? chain.transaction : chain.receipt })
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('activates on the splitter event bound to this order, whatever contract the wallet called', async () => {
    const { orderId } = await quoted()
    const done = await call({ action: 'confirm-receipt', orderId, transactionHash: TX })
    expect(done.status).toBe(200)
    expect(done.json.order).toMatchObject({ state: 'ACTIVE', receiptVerified: true })
  })

  it('refuses a smart-account payment without the splitter event, or with another reference or amount', async () => {
    for (const change of [{ logs: [] }, { reference: `0x${'8'.repeat(64)}` }, { short: true }]) {
      clearTrendBoostOrdersForTests()
      const { orderId, log } = await quoted()
      const receipt = chain.receipt as any
      if ('logs' in change) receipt.logs = []
      if ('reference' in change) receipt.logs = [{ ...log, topics: [log.topics[0], change.reference, log.topics[2], log.topics[3]] }]
      if ('short' in change) receipt.logs = [{ ...log, data: log.data.slice(0, -1) + '0' }]
      const done = await call({ action: 'confirm-receipt', orderId, transactionHash: TX })
      expect(done.status).toBe(400)
    }
  })

  it('a payment refused earlier is checked again with the same hash, after the quote expired too', async () => {
    const { orderId } = await quoted()
    const minedAt = Date.now()
    updateTrendBoostOrder(orderId, { state: 'PAYMENT_FAILED', lastError: 'BAD_DESTINATION', quoteExpiration: new Date(minedAt - 60_000).toISOString() })
    chain.blockTime = Math.floor((minedAt - 120_000) / 1000)
    expect((await call({ action: 'confirm-receipt', orderId, transactionHash: `0x${'cd'.repeat(32)}` })).status).toBe(400)
    const done = await call({ action: 'confirm-receipt', orderId, transactionHash: TX })
    expect(done.json.order).toMatchObject({ state: 'ACTIVE' })
  })

  it('after expiry, a payment mined later than 10 minutes past the quote does not count', async () => {
    const { orderId } = await quoted()
    updateTrendBoostOrder(orderId, { quoteExpiration: new Date(Date.now() - 60 * 60_000).toISOString() })
    chain.blockTime = Math.floor(Date.now() / 1000)
    const done = await call({ action: 'confirm-receipt', orderId, transactionHash: TX })
    expect(done.status).toBe(400)
    expect(done.json.error).toBe('QUOTE_EXPIRED_OR_MISSING')
  })
})

describe('stablecoin payments from smart accounts', () => {
  it('a USDT transfer to the treasury made inside a delegation call is accepted; one to someone else is not', async () => {
    const { verifyBscPaymentReceipt } = await import('lib/monetization/verifyPaymentReceipt')
    const USDT = '0x55d398326f99059ff775485246999027b3197955'
    const amount = 8_100_000_000_000_000_000n
    const transfer = (to: string) => ({ address: USDT, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', `0x${word(BUYER)}`, `0x${word(to)}`], data: `0x${num(amount)}` })
    const run = (to: string) => verifyBscPaymentReceipt({
      transactionHash: TX, buyerWallet: BUYER, paymentAsset: 'USDT', tokenAmountRaw: amount.toString(), treasuryWallet: TREASURY,
      fetcher: (async (_url: string, init?: RequestInit) => {
        const { method } = JSON.parse(String(init?.body))
        const result = method === 'eth_getTransactionByHash'
          ? { hash: TX, from: BUYER, to: DELEGATION_MANAGER, value: '0x0', blockNumber: '0x1' }
          : { transactionHash: TX, from: BUYER, to: DELEGATION_MANAGER, status: '0x1', blockNumber: '0x1', logs: [transfer(to)] }
        return { ok: true, status: 200, json: async () => ({ result }) }
      }) as never,
    })
    expect((await run(TREASURY)).ok).toBe(true)
    expect((await run(AMBASSADOR)).ok).toBe(false)
  })
})
