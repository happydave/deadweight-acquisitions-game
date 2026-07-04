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
  LIMP_SWAY_AMP,
  MIN_LEGS_AT_CAP,
  MINER_LEG_STUB,
  legRootAngle,
  defaultRigPose,
  rigPose,
  stateToPoseKind,
  presentLegCount,
  legIsPresent,
  shouldDrawLegs,
  type ViewRect,
} from './minerRig'
import { CONDITION_GRACE_THRESHOLD, CONDITION_CAP_THRESHOLD } from '../state/entityConstants'
import type { AutoMinerState } from '../entities/AutoMiner'

const dist0 = (p: { x: number; y: number }): number => Math.hypot(p.x, p.y)
const tipDists = (legs: { points: { x: number; y: number }[] }[]): number[] =>
  legs.map(l => dist0(l.points[2]))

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

describe('minerRig — state → pose mapping', () => {
  const cases: [AutoMinerState, string][] = [
    ['attaching', 'grip'], ['mining', 'grip'], ['ejecting-net', 'grip'],
    ['net-starved', 'reach'], ['standby-beaconing', 'reach'], ['stuck', 'reach'],
    ['drifting', 'limp'], ['dark', 'limp'],
    ['station-stored', 'folded'], ['station-repair', 'folded'],
    ['in-transit', 'hauled'], ['deploying', 'idle'],
  ]
  it.each(cases)('maps %s → %s', (state, kind) => {
    expect(stateToPoseKind(state)).toBe(kind)
  })
})

describe('minerRig — pose geometry', () => {
  const idleTips = tipDists(rigPose(0, 0, 'idle', null, 0))

  it('folded tucks every leg closer than idle; reach extends every leg past idle', () => {
    const folded = tipDists(rigPose(0, 0, 'folded', null, 0))
    const reach = tipDists(rigPose(0, 0, 'reach', null, 0))
    folded.forEach((d, i) => expect(d).toBeLessThan(idleTips[i]))
    reach.forEach((d, i) => expect(d).toBeGreaterThan(idleTips[i]))
  })

  it('grip reaches further on the inward (asteroid-facing) side than the outward side', () => {
    // attachAngle = -π/2 → inward = +π/2 (down). Leg 2 points down (a=π/2); leg 6 points up.
    const legs = rigPose(0, 0, 'grip', -Math.PI / 2, 0)
    const inwardTip = dist0(legs[2].points[2])
    const outwardTip = dist0(legs[6].points[2])
    expect(inwardTip).toBeGreaterThan(outwardTip)
  })

  it('grip falls back to the default facing for a null attachAngle without error', () => {
    const legs = rigPose(0, 0, 'grip', null, 0)
    expect(legs).toHaveLength(MINER_LEG_COUNT)
  })
})

describe('minerRig — time behaviour', () => {
  it('limp sways over time but stays bounded; grip and folded are time-invariant', () => {
    const limp0 = rigPose(0, 0, 'limp', null, 0)
    const limpT = rigPose(0, 0, 'limp', null, 1.0)
    // Some knee moves between the two times.
    const moved = limp0.some((l, i) =>
      Math.abs(l.points[1].x - limpT[i].points[1].x) > 1e-6 ||
      Math.abs(l.points[1].y - limpT[i].points[1].y) > 1e-6)
    expect(moved).toBe(true)
    // Bounded: no point exceeds the idle reach plus the sway amplitude.
    const bound = MINER_LEG_REACH + LIMP_SWAY_AMP + 1e-6
    for (const l of [...limp0, ...limpT]) {
      for (const p of l.points) expect(dist0(p)).toBeLessThanOrEqual(bound)
    }
    expect(rigPose(0, 0, 'grip', -0.3, 0)).toEqual(rigPose(0, 0, 'grip', -0.3, 5))
    expect(rigPose(0, 0, 'folded', null, 0)).toEqual(rigPose(0, 0, 'folded', null, 5))
  })

  it('hauled: legs trail behind the heading (trailing side reaches past the leading side)', () => {
    // orient/heading = 0 (moving +x) → behind travel is -x. Leg 4 points -x (a=π), leg 0 points +x.
    const legs = rigPose(0, 0, 'hauled', 0, 0)
    const trailingTip = dist0(legs[4].points[2])
    const leadingTip = dist0(legs[0].points[2])
    expect(trailingTip).toBeGreaterThan(leadingTip)
  })

  it('every pose is deterministic and exactly translation-covariant', () => {
    const kinds = ['idle', 'grip', 'reach', 'limp', 'folded', 'hauled'] as const
    const cx = 90.5
    const cy = -33.25
    for (const kind of kinds) {
      expect(rigPose(7, 7, kind, -0.4, 0.3)).toEqual(rigPose(7, 7, kind, -0.4, 0.3))
      const at0 = rigPose(0, 0, kind, -0.4, 0.3)
      const atC = rigPose(cx, cy, kind, -0.4, 0.3)
      at0.forEach((l, i) =>
        l.points.forEach((p, j) => {
          expect(atC[i].points[j].x).toBeCloseTo(p.x + cx, 6)
          expect(atC[i].points[j].y).toBeCloseTo(p.y + cy, 6)
        }))
    }
  })
})

describe('minerRig — condition-driven shedding (WI 807)', () => {
  it('shows all legs at/above grace, the floor at/below cap, monotonic between', () => {
    expect(presentLegCount(1)).toBe(MINER_LEG_COUNT)
    expect(presentLegCount(CONDITION_GRACE_THRESHOLD)).toBe(MINER_LEG_COUNT)
    expect(presentLegCount(CONDITION_CAP_THRESHOLD)).toBe(MIN_LEGS_AT_CAP)
    expect(presentLegCount(0)).toBe(MIN_LEGS_AT_CAP)
    const mid = (CONDITION_GRACE_THRESHOLD + CONDITION_CAP_THRESHOLD) / 2
    expect(presentLegCount(mid)).toBeGreaterThan(MIN_LEGS_AT_CAP)
    expect(presentLegCount(mid)).toBeLessThan(MINER_LEG_COUNT)
  })

  it('regrows: leg count is non-decreasing as condition rises', () => {
    let prev = -1
    for (let c = 0; c <= 1.0001; c += 0.05) {
      const n = presentLegCount(c)
      expect(n).toBeGreaterThanOrEqual(prev)
      prev = n
    }
  })

  it('sheds a balanced remainder: the floor leaves the even legs {0,2,4,6}', () => {
    const present = [0, 1, 2, 3, 4, 5, 6, 7].filter(i => legIsPresent(i, CONDITION_CAP_THRESHOLD))
    expect(present).toEqual([0, 2, 4, 6])
    // A lightly damaged miner (2 shed) drops opposite legs {1,5}.
    const shed2Cond = CONDITION_CAP_THRESHOLD +
      0.5 * (CONDITION_GRACE_THRESHOLD - CONDITION_CAP_THRESHOLD) // t=0.5 → count 6 → 2 shed
    expect(presentLegCount(shed2Cond)).toBe(6)
    expect(legIsPresent(1, shed2Cond)).toBe(false)
    expect(legIsPresent(5, shed2Cond)).toBe(false)
  })

  it('renders present legs full-length and shed legs as a short stub', () => {
    const legs = rigPose(0, 0, 'idle', null, 0, CONDITION_CAP_THRESHOLD)
    expect(legs).toHaveLength(MINER_LEG_COUNT)
    legs.forEach((l, i) => {
      if (legIsPresent(i, CONDITION_CAP_THRESHOLD)) {
        expect(l.points).toHaveLength(3) // root → knee → tip
        expect(dist0(l.points[2])).toBeCloseTo(MINER_LEG_REACH, 6)
      } else {
        expect(l.points).toHaveLength(2) // root → stub
        expect(dist0(l.points[1])).toBeCloseTo(MINER_BODY_RADIUS + MINER_LEG_STUB, 6)
        expect(dist0(l.points[1])).toBeLessThan(MINER_LEG_REACH)
      }
    })
  })

  it('is identical to the pre-807 rig at full health (default condition = full legs)', () => {
    expect(rigPose(3, 4, 'grip', -0.5, 0.2)).toEqual(rigPose(3, 4, 'grip', -0.5, 0.2, 1))
  })
})

describe('minerRig — asteroid grip wrap (WI 816)', () => {
  // Miner at origin, asteroid centre to the left; attachAngle 0 (surface dir A→M is +x).
  // Grip axis M→A is π, so the near rim point sits on the +x side of the asteroid centre.
  const ax = -10
  const ay = 0
  const grip = (radius: number) => ({ x: ax, y: ay, radius })
  const rimDist = (p: { x: number; y: number }) => Math.hypot(p.x - ax, p.y - ay)
  // Signed angle a−b in (−π, π].
  const diff = (a: number, b: number) => {
    let d = (a - b) % (Math.PI * 2)
    if (d <= -Math.PI) d += Math.PI * 2
    if (d > Math.PI) d -= Math.PI * 2
    return d
  }
  // Offset of a tip about the asteroid centre from the near-point direction (A→M = 0 here).
  const tipOffset = (p: { x: number; y: number }) => Math.abs(diff(Math.atan2(p.y - ay, p.x - ax), 0))
  const finiteLegs = (legs: { points: { x: number; y: number }[] }[]) =>
    legs.every(l => l.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)))

  it('lands the inward legs (3,4,5) on the asteroid rim, with leg 4 at the near point', () => {
    const legs = rigPose(0, 0, 'grip', 0, 0, 1, grip(8))
    for (const i of [3, 4, 5]) expect(rimDist(legs[i].points[2])).toBeCloseTo(8, 1)
    // Leg 4 points straight at the rock → its tip is the closest rim point, A + R·(A→M).
    expect(legs[4].points[2].x).toBeCloseTo(ax + 8, 1)
    expect(legs[4].points[2].y).toBeCloseTo(0, 1)
  })

  it('wraps further around a smaller rock: tip spread grows as radius shrinks', () => {
    const small = rigPose(0, 0, 'grip', 0, 0, 1, grip(8))
    const large = rigPose(0, 0, 'grip', 0, 0, 1, grip(12))
    // Leg 3 is a reachable tangential wrapper for both radii; its rim offset is wider on the
    // smaller rock (spread ~ legReach / R).
    expect(rimDist(small[3].points[2])).toBeCloseTo(8, 1) // reachable → on rim
    expect(rimDist(large[3].points[2])).toBeCloseTo(12, 1)
    expect(tipOffset(small[3].points[2])).toBeGreaterThan(tipOffset(large[3].points[2]))
  })

  it('braces at finite full extension for an unreachable (over-limit) rock', () => {
    const legs = rigPose(0, 0, 'grip', 0, 0, 1, grip(1000))
    expect(finiteLegs(legs)).toBe(true)
    // A wrapping leg that cannot reach the far rim extends to its full two-segment length.
    const braced = legs[4].points
    const rootToTip = Math.hypot(braced[2].x - braced[0].x, braced[2].y - braced[0].y)
    expect(rootToTip).toBeCloseTo(MINER_LEG_SEG1 + MINER_LEG_SEG2, 4)
  })

  it('bows the knee outward (away from the rock) so the limb reads concave', () => {
    const legs = rigPose(0, 0, 'grip', 0, 0, 1, grip(8))
    // Leg 4's knee sits further from the asteroid centre than the straight root→tip chord midpoint.
    const [root, knee, tip] = legs[4].points
    const mid = { x: (root.x + tip.x) / 2, y: (root.y + tip.y) / 2 }
    expect(rimDist(knee)).toBeGreaterThan(rimDist(mid))
  })

  it('falls back to the legacy grip when no geometry (null or radius 0) is supplied', () => {
    expect(rigPose(0, 0, 'grip', -0.5, 0, 1)).toEqual(rigPose(0, 0, 'grip', -0.5, 0, 1, null))
    expect(rigPose(0, 0, 'grip', -0.5, 0, 1, grip(0))).toEqual(rigPose(0, 0, 'grip', -0.5, 0, 1, null))
  })

  it('ignores grip geometry for non-grip poses', () => {
    expect(rigPose(3, 4, 'limp', 0.2, 0.5, 1, grip(8))).toEqual(rigPose(3, 4, 'limp', 0.2, 0.5, 1, null))
    expect(rigPose(3, 4, 'idle', null, 0, 1, grip(8))).toEqual(rigPose(3, 4, 'idle', null, 0, 1, null))
  })

  it('is deterministic and translation-covariant with the asteroid moved alongside', () => {
    const cx = 40.5
    const cy = -12.25
    expect(rigPose(0, 0, 'grip', 0, 0, 1, grip(8))).toEqual(rigPose(0, 0, 'grip', 0, 0, 1, grip(8)))
    const at0 = rigPose(0, 0, 'grip', 0, 0, 1, { x: ax, y: ay, radius: 8 })
    const atC = rigPose(cx, cy, 'grip', 0, 0, 1, { x: ax + cx, y: ay + cy, radius: 8 })
    at0.forEach((l, i) =>
      l.points.forEach((p, j) => {
        expect(atC[i].points[j].x).toBeCloseTo(p.x + cx, 6)
        expect(atC[i].points[j].y).toBeCloseTo(p.y + cy, 6)
      }))
  })
})
