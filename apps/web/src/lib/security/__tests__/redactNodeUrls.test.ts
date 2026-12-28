import { afterEach, describe, expect, it, vi } from 'vitest'
import { ethers } from 'ethers'
import { publicErrorMessage, redactNodeUrls } from 'lib/security/redactNodeUrls'

vi.mock('config', () => ({ BLOCKS_PER_DAY: 28800 }))
vi.mock('config/constants/rpc', () => ({ BSC_RPC_URLS: [] }))
vi.mock('lib/data-truth/ontology', () => ({
  MELEGA_PRODUCTION_CONTRACTS: { masterChef: '0x2222222222222222222222222222222222222222' },
}))
vi.mock('lib/data-truth/ethereumFarmEmission', () => ({ readEthereumFarmEmission: vi.fn() }))
vi.mock('lib/data-truth/masterChefEmissionMath', () => ({
  computeTotalDailyMarco: () => 1,
  decodePerBlockWei: () => 1,
  resolveMasterChefStatus: () => ({ status: 'ready' }),
}))

const KEY = 'f00dfeed'.repeat(5)

describe('node addresses never reach a browser with their key', () => {
  it.each([
    [`https://name.bsc.quiknode.pro/${KEY}/`, 'https://name.bsc.quiknode.pro'],
    [`wss://node.example:8443/v1/${KEY}`, 'wss://node.example:8443'],
    [`https://node.example?api-key=${KEY}`, 'https://node.example'],
    [`https://user:${KEY}@node.example/path`, 'https://node.example'],
    [`missing response (requestMethod="POST", url="https://node.example/${KEY}/", code=SERVER_ERROR)`,
      'missing response (requestMethod="POST", url="https://node.example", code=SERVER_ERROR)'],
    ['https://bsc-dataseed.binance.org', 'https://bsc-dataseed.binance.org'],
    ['Pair not found', 'Pair not found'],
  ])('%s', (input, expected) => {
    expect(redactNodeUrls(input)).toBe(expected)
  })

  it('uses the fallback text for anything that is not an error', () => {
    expect(publicErrorMessage('x', 'Unavailable')).toBe('Unavailable')
  })
})

describe('MasterChef emission response', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.BSC_RPC_URL
  })

  async function request() {
    vi.resetModules()
    process.env.BSC_RPC_URL = `https://name.bsc.quiknode.pro/${KEY}/`
    const { default: handler } = await import('../../../pages/api/masterchef/emission')
    let body: unknown
    const res = { setHeader: () => res, status: () => res, json: (value: unknown) => ((body = value), res) }
    await handler({ query: {} } as any, res as any)
    return JSON.stringify(body)
  }

  it('names the node without its key', async () => {
    vi.spyOn(ethers.providers.JsonRpcProvider.prototype, 'send').mockImplementation(async (method) =>
      method === 'eth_chainId' ? '0x38' : method === 'eth_blockNumber' ? '0x10' : ethers.utils.hexZeroPad('0x00', 32),
    )
    const text = await request()
    expect(text).toContain('"provider":"https://name.bsc.quiknode.pro"')
    expect(text).not.toContain(KEY)
  })

  it('does not show the key when the node fails', async () => {
    vi.spyOn(ethers.providers.JsonRpcProvider.prototype, 'send').mockImplementation(async () => {
      throw new Error(`bad response (status=429, url="https://name.bsc.quiknode.pro/${KEY}/")`)
    })
    vi.spyOn(ethers.providers.JsonRpcProvider.prototype, 'detectNetwork').mockResolvedValue({ chainId: 56, name: 'bnb' })
    const text = await request()
    expect(text).toContain('unavailable')
    expect(text).not.toContain(KEY)
  })
})
