/**
 * DEX packages published in the MARCO Passport referral catalog
 * (public.marco_pay_products, app_sedafoqw6qlxyxb9l8ds). Verified live on
 * GET /api/public/referral/quote (2026-12-18): every Trend Boost, Featured and
 * Sponsored Search package quotes.
 * Packages without a catalog ref stay on sale at their listed price.
 */
export const PASSPORT_PUBLISHED_DEX_CATALOG = {
  trend_1h: { catalogRef: 'mpp_ref_dex_trend_1h', listedUsdMinor: '900' },
  trend_3h: { catalogRef: 'mpp_ref_dex_trend_3h', listedUsdMinor: '1900' },
  trend_6h: { catalogRef: 'mpp_ref_dex_trend_6h', listedUsdMinor: '2900' },
  trend_12h: { catalogRef: 'mpp_ref_dex_trend_12h', listedUsdMinor: '4900' },
  trend_24h: { catalogRef: 'mpp_ref_dex_trend_24h', listedUsdMinor: '7900' },
  featured_24h: { catalogRef: 'mpp_ref_dex_featured_24h', listedUsdMinor: '2900' },
  featured_72h: { catalogRef: 'mpp_ref_dex_featured_72h', listedUsdMinor: '5900' },
  featured_1w: { catalogRef: 'mpp_ref_dex_featured_1w', listedUsdMinor: '9900' },
  featured_1m: { catalogRef: 'mpp_ref_dex_featured_1m', listedUsdMinor: '24900' },
  research_6h: { catalogRef: 'mpp_ref_dex_research_6h', listedUsdMinor: '1900' },
  research_12h: { catalogRef: 'mpp_ref_dex_research_12h', listedUsdMinor: '2900' },
  research_24h: { catalogRef: 'mpp_ref_dex_research_24h', listedUsdMinor: '4900' },
  research_72h: { catalogRef: 'mpp_ref_dex_research_72h', listedUsdMinor: '9900' },
  research_1w: { catalogRef: 'mpp_ref_dex_research_1w', listedUsdMinor: '19900' },
  research_1m: { catalogRef: 'mpp_ref_dex_research_1m', listedUsdMinor: '59900' },
} as const

export const DEX_REFERRAL_CATALOG_BY_PACKAGE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(PASSPORT_PUBLISHED_DEX_CATALOG).map(([packageId, entry]) => [packageId, entry.catalogRef]),
)

export function dexReferralCatalogRef(packageId: string | null | undefined): string | null {
  return packageId ? DEX_REFERRAL_CATALOG_BY_PACKAGE[packageId] ?? null : null
}
