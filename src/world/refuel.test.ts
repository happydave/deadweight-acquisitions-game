import { describe, it, expect } from 'vitest'
import { refuelStep, refuelCharge } from './refuel'

describe('refuelStep', () => {
  it('adds rate*dt and reports the amount added', () => {
    const r = refuelStep(100, 300, 75, 1)
    expect(r.next).toBe(175)
    expect(r.added).toBe(75)
  })

  it('never overshoots max', () => {
    const r = refuelStep(290, 300, 75, 1) // would be 365
    expect(r.next).toBe(300)
    expect(r.added).toBe(10)
  })

  it('is a no-op at dt = 0 or non-positive rate', () => {
    expect(refuelStep(100, 300, 75, 0)).toEqual({ next: 100, added: 0 })
    expect(refuelStep(100, 300, -5, 1)).toEqual({ next: 100, added: 0 })
  })
})

describe('refuelCharge', () => {
  it('charges proportionally to the units added', () => {
    expect(refuelCharge(150, 300, 12)).toBeCloseTo(6) // half a tank → half the full price
  })

  it('sums to the full-tank price over a complete fill (cost parity)', () => {
    const max = 300
    const fullPrice = 12
    let level = 0
    let total = 0
    for (let i = 0; i < 1000 && level < max; i++) {
      const { next, added } = refuelStep(level, max, 75, 0.1)
      total += refuelCharge(added, max, fullPrice)
      level = next
    }
    expect(level).toBe(max)
    expect(total).toBeCloseTo(fullPrice) // incremental total == one-shot deficit/MAX × price
  })
})
