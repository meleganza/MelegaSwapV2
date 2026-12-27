import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bindProjectToAmbassador, ambassadorCodeForOrder, resolveReferralCustomer } from '../customer'
import { lifetimeReferralCode } from '../client'
import arrive from 'pages/api/marco-referral/arrive'
import handler from 'pages/api/marco-referral/customer'

const WALLET = '0x' + 'Ab'.repeat(20)
const TOKEN = '0x' + 'Cd'.repeat(20)

function passport(answer: unknown, status = 200) {
  const calls: { url: string; body: any; headers: any }[] = []
  const impl = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers })
    return new Response(JSON.stringify(answer), { status })
  })
  return { calls, impl: impl as unknown as typeof fetch, spy: impl }
}

beforeEach(() => {
  vi.unstubAllGlobals()
  process.env.NEXT_PUBLIC_MARCO_PAY_APPLICATION = 'app_dextest1234'
  process.env.MARCO_PAY_WEBHOOK_SECRET = 'test_secret'
  process.env.MARCO_PAY_MERCHANT_API_KEY = 'test_secret'
})

describe('customer for life', () => {
  it('asks Passport with a signed call, project and wallet in lower case', async () => {
    const p = passport({ ok: true, by: 'PROJECT', referral_code: 'first-one' })
    const answer = await resolveReferralCustomer({ wallet: WALLET, contract: TOKEN, code: 'later-link' }, p.impl)
    expect(answer).toEqual({ by: 'PROJECT', code: 'first-one' })
    expect(p.calls[0].url).toContain('/api/public/referral/customer')
    expect(p.calls[0].headers['marco-signature']).toBeTruthy()
    expect(p.calls[0].body).toMatchObject({
      wallet: WALLET.toLowerCase(),
      project_ref: `56:${TOKEN.toLowerCase()}`,
      referral_code: 'later-link',
      bind: false,
    })
  })

  it('the first ambassador wins over the link just used', async () => {
    const p = passport({ ok: true, by: 'PROJECT', referral_code: 'first-one' })
    expect(await ambassadorCodeForOrder('later-link', { wallet: WALLET, contract: TOKEN }, p.impl)).toBe('first-one')
  })

  it('keeps the link of the browser when Passport does not answer', async () => {
    expect(await ambassadorCodeForOrder('my-link', { wallet: WALLET }, passport({}, 503).impl)).toBe('my-link')
    const broken = vi.fn(async () => {
      throw new Error('down')
    }) as unknown as typeof fetch
    expect(await ambassadorCodeForOrder('my-link', { wallet: WALLET }, broken)).toBe('my-link')
  })

  it('binds a published page, and tries again after a short outage', async () => {
    const answers = [503, 503, 200]
    const bodies: any[] = []
    const impl = vi.fn(async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      const status = answers.shift()!
      return new Response(JSON.stringify({ ok: status === 200, by: 'PROJECT', referral_code: 'amb' }), { status })
    })
    const bound = await bindProjectToAmbassador(
      { wallet: WALLET, contract: TOKEN, chainId: 56, code: 'amb', label: '@supepe' },
      impl as unknown as typeof fetch,
      1,
    )
    expect(bound).toEqual({ by: 'PROJECT', code: 'amb' })
    expect(bodies).toHaveLength(3)
    expect(bodies[2]).toMatchObject({ bind: true, project_label: '@supepe', referral_code: 'amb' })
  })

  it('the public lookup never binds and refuses a request without wallet or project', async () => {
    const p = passport({ ok: true, by: 'CUSTOMER', referral_code: 'amb' })
    vi.stubGlobal('fetch', p.impl)
    const res: any = { setHeader: vi.fn(), code: 0, status(c: number) { this.code = c; return this }, json(b: any) { this.body = b; return this } }
    await handler({ method: 'GET', query: {} } as any, res)
    expect(res.code).toBe(400)
    await handler({ method: 'GET', query: { wallet: WALLET, bind: 'true' } } as any, res)
    expect(res.body).toEqual({ ok: true, by: 'CUSTOMER', code: 'amb' })
    expect(p.calls[0].body.bind).toBe(false)
  })

  it('in the browser a customer gets the ambassador price on a new device', async () => {
    const impl = vi.fn(async () => new Response(JSON.stringify({ ok: true, by: 'PROJECT', code: 'amb' })))
    expect(await lifetimeReferralCode({ wallet: WALLET, contract: TOKEN }, impl as any)).toBe('amb')
    const off = vi.fn(async () => new Response('{}', { status: 503 }))
    expect(await lifetimeReferralCode({ wallet: WALLET, code: 'saved' }, off as any)).toBe('saved')
  })

  it('a shared link is remembered once, and always opens our own home page', () => {
    const open = (query: any, cookies: any = {}) => {
      const headers: Record<string, any> = {}
      arrive({ method: 'GET', query, cookies } as any, {
        setHeader: (k: string, v: any) => { headers[k] = v },
        status: () => ({ end: () => undefined, json: () => undefined }),
      } as any)
      return headers
    }
    const first = open({ ref: 'AMB-one', rd: 'melega-dex' })
    expect(first.Location).toBe('/?ref=amb-one&rd=melega-dex')
    expect(first['Set-Cookie']).toMatch(/^marco_ambassador=amb-one; .*HttpOnly; Secure/)
    expect(open({ ref: 'amb-two' }, { marco_ambassador: 'amb-one' })['Set-Cookie']).toBeUndefined()
    expect(open({ ref: '//evil.example' }).Location).toBe('/')
    expect(open({ ref: 'amb-one', rd: 'https://evil.example' }).Location).toBe('/?ref=amb-one')
  })
})
