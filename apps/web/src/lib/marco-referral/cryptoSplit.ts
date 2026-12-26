/**
 * Ambassador split of a BNB, USDT or USDC payment: what both the server and the receipt check need.
 * No network, no secrets: safe in any bundle.
 */
import { MELEGA_TREASURY_WALLET_ADDRESS } from 'config/dexEconomicAuthority'

export const MARCO_REFERRAL_SPLITTER = '0x7caac7981dbc333311d7df4da555752308dc831f'
/**
 * MarcoPayStableSplitter, the same split for USDT and USDC. Deployed by Marco on 2026-12-26; its
 * code on chain was compared with the reviewed one. Used only when MARCO Passport returns it.
 */
export const MARCO_STABLE_SPLITTER: string | null = '0xb8e45440e449d81a612606834c1f1330a2434a66'
export const STABLE_SPLIT_TOKENS: Record<string, string> = {
  USDT: '0x55d398326f99059ff775485246999027b3197955',
  USDC: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
}
/** payWithReferral(bytes32,address,address,address,uint256) */
export const SPLITTER_TOKEN_SELECTOR = '0x01712c8f'
/** payWithReferralNative(bytes32,address,address) */
export const SPLITTER_NATIVE_SELECTOR = '0x733fcc97'
/** MarcoPaySplit(bytes32,address,address,address,uint256,uint256,uint256) */
export const SPLITTER_EVENT_TOPIC = '0x8c9c6639ba7dd8f807c268adad9c0aebbe2fdc6c5b7613f27d14902812707f7c'
export const SPLITTER_REFERRER_BPS = 3_000n

export type CryptoReferralAsset = 'BNB' | 'USDT' | 'USDC'

export type ReferralSplit = {
  splitter: string
  paymentReference: string
  merchant: string
  referrer: string
  /** ERC-20 paid by the customer; absent for BNB. */
  token?: string
}

export type CryptoReferral = {
  code: string
  /** Order reference in Passport: one per order and currency. */
  saleRef: string
  asset: CryptoReferralAsset
  listedUsdMinor: string
  netUsdMinor: string
  split: ReferralSplit | null
  reportedAt: string | null
  reportError: string | null
}

export class CryptoReferralError extends Error {
  constructor(public readonly code: 'REFERRAL_NOT_APPLICABLE' | 'REFERRAL_UNAVAILABLE', message: string) {
    super(message)
    this.name = 'CryptoReferralError'
  }
}

const ADDRESS = /^0x[0-9a-f]{40}$/
const BYTES32 = /^0x[0-9a-f]{64}$/
const lower = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')

export const isCryptoReferralAsset = (asset: string): asset is CryptoReferralAsset =>
  asset === 'BNB' || asset === 'USDT' || asset === 'USDC'

/** Only the known contract, the Melega treasury and the fixed 30% are ever accepted. */
export function readReferralSplit(
  raw: unknown,
  asset: CryptoReferralAsset,
  stableSplitter: string | null = MARCO_STABLE_SPLITTER,
): ReferralSplit | null {
  if (!raw || typeof raw !== 'object') return null
  const split = raw as Record<string, unknown>
  const referrer = lower(split.referrer)
  const paymentReference = lower(split.payment_reference)
  const treasury = MELEGA_TREASURY_WALLET_ADDRESS.toLowerCase()
  const token = asset === 'BNB' ? null : STABLE_SPLIT_TOKENS[asset]
  const splitter = token ? lower(stableSplitter) : MARCO_REFERRAL_SPLITTER
  if (
    !ADDRESS.test(splitter) ||
    lower(split.splitter) !== splitter ||
    lower(split.token) !== (token ?? '') ||
    split.chain_id !== 56 ||
    split.referrer_bps !== Number(SPLITTER_REFERRER_BPS) ||
    lower(split.merchant) !== treasury ||
    !ADDRESS.test(referrer) ||
    referrer === treasury ||
    referrer === splitter ||
    !BYTES32.test(paymentReference)
  ) {
    throw new CryptoReferralError('REFERRAL_UNAVAILABLE', 'The ambassador discount could not be verified. Nothing was paid.')
  }
  return { splitter, paymentReference, merchant: treasury, referrer, ...(token ? { token } : {}) }
}

export function nativeSplitCalldata(split: ReferralSplit): string {
  return `${SPLITTER_NATIVE_SELECTOR}${word(split.paymentReference)}${word(split.merchant)}${word(split.referrer)}`
}

export function tokenSplitCalldata(split: ReferralSplit, amountRaw: string): string {
  if (!split.token) throw new Error('SPLIT_TOKEN_MISSING')
  return [
    SPLITTER_TOKEN_SELECTOR,
    word(split.paymentReference),
    word(split.token),
    word(split.merchant),
    word(split.referrer),
    word(BigInt(amountRaw).toString(16)),
  ].join('')
}

/** Transactions of a USDT or USDC split: approve the exact amount, then pay. */
export function prepareTokenSplit(split: ReferralSplit, amountRaw: string) {
  return {
    to: split.splitter,
    data: tokenSplitCalldata(split, amountRaw),
    approve: {
      to: split.token as string,
      data: `0x095ea7b3${word(split.splitter)}${word(BigInt(amountRaw).toString(16))}`,
      valueHex: '0x0',
    },
  }
}
