import { describe, it, expect } from 'vitest'
import {
  MINER_ATTACH_OFFSET,
  attachDrawPos,
  attachOffsetVec,
  bearingTo,
} from './minerAttach'

// WI 787: an attached miner is drawn a fixed offset from the asteroid centre along its stored
// approach direction; a null angle reproduces the legacy straight-up "top" placement.

describe('minerAttach.attachDrawPos', () => {
  it('null angle reproduces the legacy top placement (centre + (0, -offset))', () => {
    const p = attachDrawPos(100, 200, null)
    expect(p.x).toBeCloseTo(100)
    expect(p.y).toBeCloseTo(200 - MINER_ATTACH_OFFSET)
  })

  it('distinct approach directions land on distinct sides', () => {
    const right = attachDrawPos(0, 0, 0)
    const left = attachDrawPos(0, 0, Math.PI)
    const down = attachDrawPos(0, 0, Math.PI / 2)

    expect(right.x).toBeCloseTo(MINER_ATTACH_OFFSET)
    expect(right.y).toBeCloseTo(0)

    expect(left.x).toBeCloseTo(-MINER_ATTACH_OFFSET)
    expect(left.y).toBeCloseTo(0)

    expect(down.x).toBeCloseTo(0)
    expect(down.y).toBeCloseTo(MINER_ATTACH_OFFSET)

    // All three sides are genuinely different points.
    expect(right).not.toEqual(left)
    expect(right).not.toEqual(down)
  })

  it('keeps the offset magnitude constant regardless of direction', () => {
    for (const a of [0, 0.7, Math.PI / 2, Math.PI, -1.2, null]) {
      const p = attachDrawPos(50, 50, a)
      expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(MINER_ATTACH_OFFSET)
    }
  })
})

describe('minerAttach.attachOffsetVec', () => {
  it('null angle is straight up (0, -offset)', () => {
    const v = attachOffsetVec(null)
    expect(v.dx).toBeCloseTo(0)
    expect(v.dy).toBeCloseTo(-MINER_ATTACH_OFFSET)
  })
})

describe('minerAttach.bearingTo', () => {
  it('points toward the approaching position', () => {
    // Ship directly above the asteroid (screen y-down) → straight up = -pi/2.
    expect(bearingTo(0, 0, 0, -10)).toBeCloseTo(-Math.PI / 2)
    // Ship to the right → 0.
    expect(bearingTo(0, 0, 10, 0)).toBeCloseTo(0)
  })

  it('round-trips with attachDrawPos: deploy angle lands on the approach side', () => {
    const cx = 300, cy = 400
    const shipX = 340, shipY = 380 // approaching from upper-right
    const angle = bearingTo(cx, cy, shipX, shipY)
    const pos = attachDrawPos(cx, cy, angle)
    // The attach point lies between the centre and the ship (same bearing, closer in).
    expect(bearingTo(cx, cy, pos.x, pos.y)).toBeCloseTo(angle)
  })
})
