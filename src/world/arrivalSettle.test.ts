import { describe, it, expect } from 'vitest'
import { stepToward, SHIP_SETTLE_SPEED } from './arrivalSettle'

// WI 788: gliding a hull onto its rest point. A large gap (arrival) moves by the cap; a small gap
// (already parked, tracking the moving body) lands exactly — the property that makes the change
// safe (settled tracking is bit-identical to the old hard pin).

describe('arrivalSettle.stepToward', () => {
  it('gap larger than the cap moves exactly the cap along the line toward rest', () => {
    // from (0,0) to (100,0), cap 30 → (30,0)
    const p = stepToward(0, 0, 100, 0, 30)
    expect(p.x).toBeCloseTo(30)
    expect(p.y).toBeCloseTo(0)
    // Moved distance equals the cap.
    expect(Math.hypot(p.x - 0, p.y - 0)).toBeCloseTo(30)
  })

  it('moves along the straight line toward rest (diagonal)', () => {
    // from (0,0) to (30,40) (distance 50), cap 25 → halfway → (15,20)
    const p = stepToward(0, 0, 30, 40, 25)
    expect(p.x).toBeCloseTo(15)
    expect(p.y).toBeCloseTo(20)
  })

  it('gap at or below the cap lands exactly on rest (no overshoot)', () => {
    const p = stepToward(0, 0, 10, 0, 30)
    expect(p.x).toBeCloseTo(10)
    expect(p.y).toBeCloseTo(0)
  })

  it('zero gap returns the rest point', () => {
    const p = stepToward(5, 7, 5, 7, 30)
    expect(p.x).toBeCloseTo(5)
    expect(p.y).toBeCloseTo(7)
  })

  it('a non-finite cap lands exactly (init/load hard-pin path)', () => {
    const p = stepToward(0, 0, 65, -20, Number.POSITIVE_INFINITY)
    expect(p.x).toBeCloseTo(65)
    expect(p.y).toBeCloseTo(-20)
  })

  it('never overshoots across a multi-step glide (converges monotonically)', () => {
    let x = 0, y = 0
    const restX = 80, restY = 0
    const cap = SHIP_SETTLE_SPEED / 60 // one frame at 60fps
    let prev = Infinity
    for (let i = 0; i < 200; i++) {
      const p = stepToward(x, y, restX, restY, cap)
      x = p.x; y = p.y
      const d = Math.hypot(restX - x, restY - y)
      expect(d).toBeLessThanOrEqual(prev + 1e-9) // strictly non-increasing
      prev = d
    }
    expect(Math.hypot(restX - x, restY - y)).toBeCloseTo(0)
  })
})
