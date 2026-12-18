import { describe, expect, it } from 'vitest'
import {
  assertPassportProEconomics,
  isSameAssetProCommission,
  passportProCommissionMinor,
  passportProDiscountMinor,
  payableMinorAfterReferral,
} from '../economics'

describe('Passport PRO checkout economics (live Passport contract: 30% of the net paid)', () => {
  it('keeps a 10% customer discount and a 30% commission of the net paid', () => {
    const economics = assertPassportProEconomics({
      listedPriceMinor: '2900',
      discountMinor: '290',
      netPaidMinor: '2610',
      commissionAmountMinor: '783',
      commissionAsset: 'SAME_AS_PAYMENT_ASSET',
    })
    expect(passportProDiscountMinor('2900')).toBe('290')
    expect(passportProCommissionMinor('2900')).toBe('783')
    expect(payableMinorAfterReferral(economics)).toBe('2610')
  })

  it('does not let Mcredits cashback reduce the payable amount or the commission', () => {
    const economics = assertPassportProEconomics({
      listedPriceMinor: '10000',
      discountMinor: '1000',
      netPaidMinor: '9000',
      commissionAmountMinor: '2700',
    })
    expect(payableMinorAfterReferral(economics)).toBe('9000')
    expect(economics.commissionAmountMinor).toBe('2700')
  })

  it('accepts the commission asset the Passport quote names', () => {
    expect(isSameAssetProCommission('SAME_AS_PAYMENT_ASSET')).toBe(true)
    expect(isSameAssetProCommission('MARCO')).toBe(true)
    expect(isSameAssetProCommission('M_CREDITS')).toBe(true)
    expect(isSameAssetProCommission('USDT')).toBe(false)
  })

  it('rejects a discount, net, or commission that is not the published rule', () => {
    expect(() =>
      assertPassportProEconomics({ listedPriceMinor: '2900', discountMinor: '289', netPaidMinor: '2611', commissionAmountMinor: '783' }),
    ).toThrow('DISCOUNT_NOT_10_PERCENT')
    expect(() =>
      assertPassportProEconomics({ listedPriceMinor: '10000', discountMinor: '1000', netPaidMinor: '9000', commissionAmountMinor: '3000' }),
    ).toThrow('COMMISSION_NOT_30_PERCENT_OF_NET')
    expect(() =>
      assertPassportProEconomics({
        listedPriceMinor: '10000', discountMinor: '1000', netPaidMinor: '9000', commissionAmountMinor: '2700', commissionAsset: 'USDT',
      }),
    ).toThrow('COMMISSION_ASSET_MISMATCH')
  })
})
