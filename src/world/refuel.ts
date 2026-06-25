// Pure, Phaser-free refuel helpers. A docked hauler's tanks fill at a bounded rate and
// are charged per unit as they fill, so the total matches a one-shot top-up (at a constant
// price) while the change is gradual and visible. Unit-tested so the cost parity is
// verified, not merely observed.

export interface RefuelStep {
  /** Resource level after this frame's fill (capped at `max`). */
  next: number
  /** Units actually added this frame. */
  added: number
}

/** One frame of bounded refuel toward `max` at `ratePerSec`. Never overshoots `max`. */
export function refuelStep(current: number, max: number, ratePerSec: number, dt: number): RefuelStep {
  const next = Math.min(max, current + Math.max(0, ratePerSec) * dt)
  return { next, added: next - current }
}

/**
 * Cost of `added` units at the per-unit price implied by `fullTankPrice` (the price to
 * fill an empty tank of size `max`). Summed over a full fill this equals `fullTankPrice`.
 */
export function refuelCharge(added: number, max: number, fullTankPrice: number): number {
  return max > 0 ? (added / max) * fullTankPrice : 0
}
