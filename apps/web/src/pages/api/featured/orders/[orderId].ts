import type { NextApiHandler } from 'next'
import { RECOVERY_CAPABILITIES, RECOVERY_PAYMENT_UNAVAILABLE } from 'config/constants/recoveryCapabilities'
import {
  FEATURED_OFFER,
  buildFeaturedQuote,
  hydrateFeaturedOrder,
  getFeaturedOrder,
  getFeaturedPackage,
  isQuoteExpired,
  prepareFeaturedPayment,
  persistFeaturedOrderDurably,
  scheduleFeaturedWindow,
  updateFeaturedOrder,
  type FeaturedPayAsset,
} from 'lib/featured-placement'
import { openCryptoReferral } from 'lib/marco-referral/cryptoSale'
import { resolveReferralCustomer } from 'lib/marco-referral/customer'
import { CryptoReferralError, type CryptoReferral } from 'lib/marco-referral/cryptoSplit'
import { reportOrderReferral } from 'lib/marco-referral/reportPending'
import { verifyBscPaymentReceipt } from 'lib/monetization/verifyPaymentReceipt'

async function fetchUnitPriceUsd(asset: FeaturedPayAsset): Promise<{ price: number | null; source: string }> {
  if (asset === 'USDT' || asset === 'USDC') return { price: 1, source: 'stablecoin-1usd' }
  const rpc = process.env.BSC_RPC_URL || process.env.NEXT_PUBLIC_BSC_RPC_URL || 'https://bsc-dataseed.binance.org'
  // Prefer CoinGecko simple price (factual public source); fail closed if unavailable.
  try {
    const id = asset === 'BNB' ? 'binancecoin' : 'melega'
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (res.ok) {
      const json = (await res.json()) as Record<string, { usd?: number }>
      const price = json[id]?.usd
      if (typeof price === 'number' && price > 0) {
        return { price, source: `coingecko:${id}` }
      }
    }
  } catch {
    /* fall through */
  }
  // Optional env override for ops (never fabricate)
  const envKey = asset === 'BNB' ? process.env.FEATURED_BNB_USD : process.env.FEATURED_MARCO_USD
  if (envKey && Number(envKey) > 0) {
    return { price: Number(envKey), source: 'env-override' }
  }
  void rpc
  return { price: null, source: 'unavailable' }
}

const handler: NextApiHandler = async (req, res) => {
  const body =
    req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}) : {}
  const action = String(body.action || '')

  if (
    req.method === 'POST' &&
    !RECOVERY_CAPABILITIES.commercialPaymentActivation &&
    ['quote', 'confirm-receipt'].includes(action)
  ) {
    return res.status(503).json({
      error: 'PAYMENT_VERIFICATION_UNAVAILABLE',
      message: RECOVERY_PAYMENT_UNAVAILABLE,
    })
  }

  const orderId = String(req.query.orderId || '')
  await hydrateFeaturedOrder(orderId)
  const order = getFeaturedOrder(orderId)
  if (!order) return res.status(404).json({ error: 'ORDER_NOT_FOUND' })

  if (req.method === 'GET') {
    return res.status(200).json({
      order,
      offer: {
        usdPrice: FEATURED_OFFER.usdPrice,
        durationDays: FEATURED_OFFER.durationDays,
        treasuryWallet: FEATURED_OFFER.treasuryWallet,
      },
      paymentActivationEnabled: RECOVERY_CAPABILITIES.commercialPaymentActivation,
      quoteExpired: isQuoteExpired(order.quoteExpiration),
    })
  }

  if (req.method === 'POST') {
    if (action === 'quote') {
      const asset = (body.paymentAsset || order.paymentAsset) as FeaturedPayAsset
      const { price, source } = await fetchUnitPriceUsd(asset)
      if (price == null) {
        return res.status(503).json({ error: 'QUOTE_UNAVAILABLE', asset, source })
      }
      // A quote always starts again from the list price of the package.
      const listedUsd = getFeaturedPackage(order.packageId).usdPrice
      let referral: CryptoReferral | null
      try {
        referral = await openCryptoReferral({
          orderId,
          asset,
          referralCode: body.referralCode,
          packageId: order.packageId,
          listedUsd,
          buyerWallet: order.buyerWallet,
        })
      } catch (e) {
        if (!(e instanceof CryptoReferralError)) throw e
        return res
          .status(e.code === 'REFERRAL_NOT_APPLICABLE' ? 409 : 503)
          .json({ error: e.code, message: e.message })
      }
      // Ties this sale to the project, for the ambassador's list of purchases per project.
      if (referral) {
        await resolveReferralCustomer({
          wallet: order.buyerWallet,
          contract: order.projectContract,
          code: referral.code,
          orderRef: referral.saleRef,
        })
      }
      updateFeaturedOrder(orderId, {
        referral,
        usdReferenceAmount: referral ? Number(referral.netUsdMinor) / 100 : listedUsd,
      })
      try {
        const quote = buildFeaturedQuote({
          orderId,
          paymentAsset: asset,
          unitPriceUsd: price,
          quoteSource: source,
        })
        const prepared = prepareFeaturedPayment({
          paymentAsset: quote.paymentAsset,
          tokenAmountRaw: quote.tokenAmountRaw,
          tokenAmount: quote.tokenAmount,
          quoteExpiration: quote.quoteExpiration,
          usdReferenceAmount: quote.usdReferenceAmount,
          split: referral?.split ?? null,
        })
        const awaiting = updateFeaturedOrder(orderId, { state: 'AWAITING_WALLET' })
        if (awaiting) await persistFeaturedOrderDurably(awaiting)
        return res.status(200).json({
          quote,
          prepared,
          referral: referral
            ? {
                code: referral.code,
                listedUsd,
                netUsd: Number(referral.netUsdMinor) / 100,
                split: referral.split,
              }
            : null,
        })
      } catch (e) {
        return res.status(400).json({ error: e instanceof Error ? e.message : 'QUOTE_FAILED' })
      }
    }

    if (action === 'submit') {
      const txHash = String(body.transactionHash || '')
      if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
        return res.status(400).json({ error: 'INVALID_TX_HASH' })
      }
      const updated = updateFeaturedOrder(orderId, {
        state: 'SUBMITTED',
        transactionHash: txHash,
        paymentStatus: 'submitted',
      })
      if (updated) await persistFeaturedOrderDurably(updated)
      return res.status(200).json({ order: updated })
    }

    if (action === 'confirm-receipt') {
      const current = getFeaturedOrder(orderId)!
      const txHash = String(body.transactionHash || '')
      if (
        // A payment refused earlier (e.g. before smart-account support) can be checked again, same hash only.
        !['SUBMITTED', 'PAYMENT_FAILED'].includes(current.state) ||
        !current.transactionHash ||
        current.transactionHash.toLowerCase() !== txHash.toLowerCase()
      ) {
        return res.status(400).json({ error: 'ORDER_NOT_SUBMITTED_OR_TX_MISMATCH' })
      }
      if (!current.tokenAmountRaw || !current.quoteExpiration) {
        return res.status(400).json({ error: 'QUOTE_EXPIRED_OR_MISSING' })
      }
      // After the quote expired, only a payment mined before expiry (plus 10 minutes of block time) counts.
      const paidBy = isQuoteExpired(current.quoteExpiration)
        ? new Date(Date.parse(current.quoteExpiration) + 10 * 60 * 1000).toISOString()
        : null
      const validation = await verifyBscPaymentReceipt({
        transactionHash: txHash,
        buyerWallet: current.buyerWallet,
        paymentAsset: current.paymentAsset,
        tokenAmountRaw: current.tokenAmountRaw,
        treasuryWallet: current.treasuryWallet,
        split: current.referral?.split ?? null,
        paidBy,
      })
      if (!validation.ok) {
        const failed = updateFeaturedOrder(orderId, {
          state: 'PAYMENT_FAILED',
          paymentStatus: 'failed',
          receiptVerified: false,
          lastError: validation.reason || 'RECEIPT_INVALID',
        })
        if (failed) await persistFeaturedOrderDurably(failed)
        return res.status(400).json({ error: validation.reason, validation, order: failed })
      }
      const durationMs = current.durationMs || FEATURED_OFFER.durationDays * 24 * 60 * 60 * 1000
      const window = scheduleFeaturedWindow(new Date(), durationMs, 'ms')
      const confirmed = updateFeaturedOrder(orderId, {
        state: 'ELIGIBILITY_PENDING',
        paymentStatus: 'confirmed',
        receiptVerified: true,
        eligibilityStatus: 'pending',
        scheduledStart: window.start,
        scheduledEnd: window.end,
        rotationStatus: 'candidate',
        transactionHash: body.transactionHash || current.transactionHash,
      })
      if (confirmed) await persistFeaturedOrderDurably(confirmed)
      // The placement is paid already. A report that fails here is repeated by the scheduled job.
      const referral = confirmed ? await reportOrderReferral(confirmed) : null
      const reported = referral ? updateFeaturedOrder(orderId, { referral }) : null
      if (reported) await persistFeaturedOrderDurably(reported)
      return res.status(200).json({ order: reported ?? confirmed, validation })
    }

    if (action === 'cancel') {
      const cancelled = updateFeaturedOrder(orderId, {
        state: 'CANCELLED',
        paymentStatus: order.paymentStatus === 'confirmed' ? order.paymentStatus : 'cancelled',
      })
      if (cancelled) await persistFeaturedOrderDurably(cancelled)
      return res.status(200).json({ order: cancelled })
    }

    return res.status(400).json({ error: 'UNKNOWN_ACTION' })
  }

  res.setHeader('Allow', 'GET, POST')
  return res.status(405).json({ error: 'Method not allowed' })
}

export default handler
