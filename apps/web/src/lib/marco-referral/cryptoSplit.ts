/**
 * Ambassador split of a BNB payment: what both the server and the receipt check need.
 * No network, no secrets: safe in any bundle.
 */
import { MELEGA_TREASURY_WALLET_ADDRESS } from 'config/dexEconomicAuthority'

export const MARCO_REFERRAL_SPLITTER = '0x7caac7981dbc333311d7df4da555752308dc831f'
/** payWithReferralNative(bytes32,address,address) */
export const SPLITTER_NATIVE_SELECTOR = '0x733fcc97'
/** MarcoPaySplit(bytes32,address,address,address,uint256,uint256,uint256) */
export const SPLITTER_EVENT_TOPIC = '0x8c9c6639ba7dd8f807c268adad9c0aebbe2fdc6c5b7613f27d14902812707f7c'
export const SPLITTER_REFERRER_BPS = 3_000n

export type CryptoReferralAsset = 'BNB' | 'USDT' | 'USDC'

export type NativeReferralSplit = {
  splitter: string
  paymentReference: string
  merchant: string
  referrer: string
}

export type CryptoReferral = {
  code: string
  /** Order reference in Passport: one per order and currency. */
  saleRef: string
  asset: CryptoReferralAsset
  listedUsdMinor: string
  netUsdMinor: string
  split: NativeReferralSplit | null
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
export function readNativeSplit(raw: unknown): NativeReferralSplit | null {
  if (!raw || typeof raw !== 'object') return null
  const split = raw as Record<string, unknown>
  const referrer = lower(split.referrer)
  const paymentReference = lower(split.payment_reference)
  const treasury = MELEGA_TREASURY_WALLET_ADDRESS.toLowerCase()
  if (
    lower(split.splitter) !== MARCO_REFERRAL_SPLITTER ||
    split.chain_id !== 56 ||
    split.referrer_bps !== Number(SPLITTER_REFERRER_BPS) ||
    lower(split.merchant) !== treasury ||
    !ADDRESS.test(referrer) ||
    referrer === treasury ||
    referrer === MARCO_REFERRAL_SPLITTER ||
    !BYTES32.test(paymentReference)
  ) {
    throw new CryptoReferralError('REFERRAL_UNAVAILABLE', 'The ambassador discount could not be verified. Nothing was paid.')
  }
  return { splitter: MARCO_REFERRAL_SPLITTER, paymentReference, merchant: treasury, referrer }
}

export function nativeSplitCalldata(split: NativeReferralSplit): string {
  return `${SPLITTER_NATIVE_SELECTOR}${word(split.paymentReference)}${word(split.merchant)}${word(split.referrer)}`
}
