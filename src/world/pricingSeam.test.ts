import { describe, it, expect } from 'vitest'
import { getPrice } from './pricingSeam'

describe('pricingSeam', () => {
  it('prices the explosive charge as a positive sink (WI 839)', () => {
    // The charge is a pure economy sink; its magnitude is a WI 782 tuning knob, but it must be a
    // positive credit cost so buying always debits.
    expect(getPrice('charge-purchase')).toBeGreaterThan(0)
  })
})
