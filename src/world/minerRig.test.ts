import { describe, it, expect } from 'vitest'
import {
  MINER_LEG_COUNT,
  MINER_BODY_RADIUS,
  MINER_LEG_REACH,
  MINER_LEG_SEG1,
  MINER_LEG_SEG2,
  MAX_GRIPPABLE_ASTEROID_RADIUS,
  MINER_MAX_GRIP_PROPORTION,
  MINER_RIG_MIN_ZOOM,
  MINER_RIG_CULL_MARGIN,
  legRootAngle,
  defaultRigPose,
  shouldDrawLegs,
  type ViewRect,
} from './minerRig'

const dist = (ax: number, ay: number, bx: number, by: number): number =>
  Math.hypot(ax - bx, ay - by)

describe('minerRig — default pose structure', () => {
  it('produces one segmented polyline per leg', () => {
    const legs = defaultRigPose(0, 0)
    expect(legs).toHaveLength(MINER_LEG_COUNT)
    for (const leg of legs) {
      expect(leg.points).toHaveLength(3) // root -> knee -> tip
    }
  })

  it('roots each leg at the body radius on evenly spaced nub angles', () => {
    const legs = defaultRigPose(0, 0)
    legs.forEach((leg, i) => {
      const root = leg.points[0]
      expect(dist(0, 0, root.x, root.y)).toBeCloseTo(MINER_BODY_RADIUS, 6)
      const a = legRootAngle(i)
      expect(Math.atan2(root.y, root.x)).toBeCloseTo(Math.atan2(Math.sin(a), Math.cos(a)), 6)
    })
  })

  it('extends each leg tip to the straightened reach radius', () => {
    const legs = defaultRigPose(0, 0)
    const tipR = MINER_BODY_RADIUS + MINER_LEG_SEG1 + MINER_LEG_SEG2
    for (const leg of legs) {
      const tip = leg.points[2]
      expect(dist(0, 0, tip.x, tip.y)).toBeCloseTo(tipR, 6)
    }
    expect(MINER_LEG_REACH).toBeCloseTo(tipR, 6)
  })
})

describe('minerRig — determinism and translation covariance', () => {
  it('is deterministic', () => {
    expect(defaultRigPose(12, -7)).toEqual(defaultRigPose(12, -7))
  })

  it('is exactly translation-covariant', () => {
    const at0 = defaultRigPose(0, 0)
    const cx = 137.5
    const cy = -42.25
    const atC = defaultRigPose(cx, cy)
    at0.forEach((leg, i) => {
      leg.points.forEach((p, j) => {
        expect(atC[i].points[j].x).toBeCloseTo(p.x + cx, 6)
        expect(atC[i].points[j].y).toBeCloseTo(p.y + cy, 6)
      })
    })
  })
})

describe('minerRig — size-gate relationship (WI 746 input)', () => {
  it('derives max grippable radius as a proportion of leg reach', () => {
    expect(MAX_GRIPPABLE_ASTEROID_RADIUS).toBeCloseTo(MINER_LEG_REACH * MINER_MAX_GRIP_PROPORTION, 6)
    // Must exceed the leg reach so legs can wrap around the near face, and scale with it.
    expect(MAX_GRIPPABLE_ASTEROID_RADIUS).toBeGreaterThan(MINER_LEG_REACH)
    expect(MINER_MAX_GRIP_PROPORTION).toBeGreaterThan(1)
  })
})

describe('minerRig — LOD predicate', () => {
  const view: ViewRect = { x: 0, y: 0, width: 800, height: 600 }
  const okZoom = MINER_RIG_MIN_ZOOM

  it('draws legs for a visible, on-screen miner at adequate zoom', () => {
    expect(shouldDrawLegs(true, okZoom, view, 400, 300)).toBe(true)
  })

  it('never draws for an invisible miner', () => {
    expect(shouldDrawLegs(false, okZoom, view, 400, 300)).toBe(false)
  })

  it('skips legs below the zoom threshold', () => {
    expect(shouldDrawLegs(true, MINER_RIG_MIN_ZOOM - 0.01, view, 400, 300)).toBe(false)
  })

  it('culls miners beyond the view plus margin, keeps those within the margin', () => {
    expect(shouldDrawLegs(true, okZoom, view, 800 + MINER_RIG_CULL_MARGIN + 1, 300)).toBe(false)
    expect(shouldDrawLegs(true, okZoom, view, 800 + MINER_RIG_CULL_MARGIN - 1, 300)).toBe(true)
    expect(shouldDrawLegs(true, okZoom, view, -MINER_RIG_CULL_MARGIN + 1, 300)).toBe(true)
  })
})
