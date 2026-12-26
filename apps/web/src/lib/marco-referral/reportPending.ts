/** Reports verified ambassador sales that Passport has not recorded yet. */
import { listFeaturedOrdersDurably, persistFeaturedOrderDurably, updateFeaturedOrder } from 'lib/featured-placement'
import { listTrendBoostOrdersDurably, persistTrendBoostOrderDurably, updateTrendBoostOrder } from 'lib/monetization/trendBoostOrders'
import { reportCryptoReferral } from './cryptoSale'
import type { CryptoReferral } from './cryptoSplit'

const RETRY_FOR_MS = 14 * 24 * 60 * 60 * 1000

type ReportableOrder = {
  orderId: string
  receiptVerified: boolean
  transactionHash: string | null
  tokenAmountRaw: string | null
  createdAt: string
  referral?: CryptoReferral | null
}

export function needsReferralReport(order: ReportableOrder, now = Date.now()): boolean {
  return Boolean(
    order.referral &&
      !order.referral.reportedAt &&
      order.receiptVerified &&
      order.transactionHash &&
      order.tokenAmountRaw &&
      now - Date.parse(order.createdAt) < RETRY_FOR_MS,
  )
}

export async function reportOrderReferral<T extends ReportableOrder>(order: T, fetchImpl?: typeof fetch): Promise<CryptoReferral | null> {
  if (!needsReferralReport(order)) return order.referral ?? null
  return reportCryptoReferral(
    order.referral!,
    { transactionHash: order.transactionHash!, tokenAmountRaw: order.tokenAmountRaw! },
    fetchImpl,
  )
}

export async function reportPendingReferrals(limit = 25): Promise<{ checked: number; reported: number }> {
  const [boosts, featured] = await Promise.all([listTrendBoostOrdersDurably(), listFeaturedOrdersDurably()])
  let checked = 0
  let reported = 0
  /* eslint-disable no-await-in-loop */
  for (const order of boosts.filter((o) => needsReferralReport(o)).slice(0, limit)) {
    checked += 1
    const referral = await reportOrderReferral(order)
    const next = updateTrendBoostOrder(order.orderId, { referral })
    if (next) await persistTrendBoostOrderDurably(next)
    if (referral?.reportedAt) reported += 1
  }
  for (const order of featured.filter((o) => needsReferralReport(o)).slice(0, limit)) {
    checked += 1
    const referral = await reportOrderReferral(order)
    const next = updateFeaturedOrder(order.orderId, { referral })
    if (next) await persistFeaturedOrderDurably(next)
    if (referral?.reportedAt) reported += 1
  }
  /* eslint-enable no-await-in-loop */
  return { checked, reported }
}
