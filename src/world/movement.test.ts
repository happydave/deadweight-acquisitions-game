import { describe, it, expect } from 'vitest'
import {
  flybyScale,
  asteroidProximityRadius,
  asteroidRadius,
  keplerianRate,
  advanceOrbit,
  toCartesian,
  fromCartesian,
  shortestAngleDelta,
  navigateToward,
  hasArrived,
  leadInterceptStep,
  planManeuver,
  planManeuverLeg,
  planTrip,
  type OrbitalElements,
  type ManeuverEnvelope,
} from './movement'
import { ORBITAL_K } from './worldConfig'

const MIN = 0.25
const MAX = 1.3

describe('flybyScale', () => {
  it('is 1.0 at cruise (speedMultiplier = 1)', () => {
    expect(flybyScale(1, MIN, MAX)).toBeCloseTo(1.0)
  })

  it('is maxScale at full slowdown (speedMultiplier = minSpeed)', () => {
    expect(flybyScale(MIN, MIN, MAX)).toBeCloseTo(MAX)
  })

  it('interpolates at the midpoint', () => {
    // speedMultiplier 0.625 → t = (1-0.625)/0.75 = 0.5 → 1 + 0.3*0.5 = 1.15
    expect(flybyScale(0.625, MIN, MAX)).toBeCloseTo(1.15)
  })

  it('clamps above 1 and below minSpeed', () => {
    expect(flybyScale(2, MIN, MAX)).toBeCloseTo(1.0)   // above cruise → no growth
    expect(flybyScale(0, MIN, MAX)).toBeCloseTo(MAX)   // below floor → capped growth
  })
})

describe('asteroidProximityRadius', () => {
  it('scales the base radius by size category', () => {
    expect(asteroidProximityRadius(120, 'small')).toBeCloseTo(60)
    expect(asteroidProximityRadius(120, 'medium')).toBeCloseTo(120)
    expect(asteroidProximityRadius(120, 'large')).toBeCloseTo(192)
  })

  it('orders small < medium < large, all below the planet radius (600)', () => {
    const s = asteroidProximityRadius(120, 'small')
    const m = asteroidProximityRadius(120, 'medium')
    const l = asteroidProximityRadius(120, 'large')
    expect(s).toBeLessThan(m)
    expect(m).toBeLessThan(l)
    expect(l).toBeLessThan(600)
  })
})

describe('asteroidRadius (WI 838)', () => {
  it('derives the full displayed radius from the size category (16 × scale)', () => {
    expect(asteroidRadius('small')).toBeCloseTo(8)
    expect(asteroidRadius('medium')).toBeCloseTo(16)
    expect(asteroidRadius('large')).toBeCloseTo(25.6)
  })
})

describe('keplerianRate', () => {
  it('equals K / r^1.5', () => {
    expect(keplerianRate(400, ORBITAL_K)).toBeCloseTo(ORBITAL_K / 400 ** 1.5)
  })

  it('matches the existing free-orbit loop value for a representative radius', () => {
    // SpaceScene free-orbit: ORBITAL_K / Math.max(radius, 1) ** 1.5
    const r = 650
    expect(keplerianRate(r, ORBITAL_K)).toBeCloseTo(ORBITAL_K / Math.max(r, 1) ** 1.5)
  })

  it('floors radius at 1 (no blow-up near the origin)', () => {
    expect(keplerianRate(0, ORBITAL_K)).toBe(ORBITAL_K)       // 1^1.5 = 1
    expect(keplerianRate(0.5, ORBITAL_K)).toBe(ORBITAL_K)     // floored to 1
    expect(Number.isFinite(keplerianRate(0, ORBITAL_K))).toBe(true)
  })
})

describe('advanceOrbit', () => {
  it('advances phase by rate*dt and leaves radius unchanged', () => {
    const e: OrbitalElements = { radius: 400, phase: 1 }
    const next = advanceOrbit(e, ORBITAL_K, 2)
    expect(next.radius).toBe(400)
    expect(next.phase).toBeCloseTo(1 + keplerianRate(400, ORBITAL_K) * 2)
  })

  it('is a no-op when dt = 0', () => {
    const e: OrbitalElements = { radius: 400, phase: 1.234 }
    const next = advanceOrbit(e, ORBITAL_K, 0)
    expect(next.radius).toBe(400)
    expect(next.phase).toBeCloseTo(1.234)
  })
})

describe('toCartesian / fromCartesian', () => {
  it('projects elements with no presentation offset', () => {
    expect(toCartesian({ radius: 100, phase: 0 })).toEqual({ x: 100, y: 0 })
    const up = toCartesian({ radius: 100, phase: Math.PI / 2 })
    expect(up.x).toBeCloseTo(0)
    expect(up.y).toBeCloseTo(100)
  })

  it('round-trips for radius > 0 (phase modulo a full turn)', () => {
    const e: OrbitalElements = { radius: 742, phase: 2.1 }
    const back = fromCartesian(toCartesian(e).x, toCartesian(e).y)
    expect(back.radius).toBeCloseTo(742)
    expect(back.phase).toBeCloseTo(2.1)
  })

  it('derives the origin to radius 0, phase 0', () => {
    const e = fromCartesian(0, 0)
    expect(e.radius).toBe(0)
    expect(e.phase).toBe(0)
  })
})

describe('shortestAngleDelta', () => {
  it('takes the short way across the ±π wrap', () => {
    // from just below π to just above -π: short hop of +0.2, not -~6.08
    const d = shortestAngleDelta(Math.PI - 0.1, -Math.PI + 0.1)
    expect(d).toBeCloseTo(0.2)
  })

  it('resolves the exact-opposite tie to +π (consistent sign)', () => {
    expect(shortestAngleDelta(0, Math.PI)).toBeCloseTo(Math.PI)
    expect(shortestAngleDelta(0, -Math.PI)).toBeCloseTo(Math.PI)
  })
})

describe('navigateToward', () => {
  const limits = { maxRadialRate: 200, maxAngularRate: 2 }

  it('clamps each axis to its max step and does not overshoot', () => {
    // Large gaps: both axes move by exactly their max step.
    const next = navigateToward({ radius: 100, phase: 0 }, { radius: 1000, phase: 3 }, limits, 1)
    expect(next.radius).toBeCloseTo(300)   // +200/s * 1s
    expect(next.phase).toBeCloseTo(2)      // +2 rad/s * 1s

    // Tiny gaps within one step: snap to target, no overshoot.
    const snap = navigateToward({ radius: 100, phase: 0 }, { radius: 110, phase: 0.5 }, limits, 1)
    expect(snap.radius).toBeCloseTo(110)
    expect(snap.phase).toBeCloseTo(0.5)
  })

  it('holds an axis still when its rate is non-positive', () => {
    const next = navigateToward(
      { radius: 100, phase: 0 },
      { radius: 500, phase: 1 },
      { maxRadialRate: 0, maxAngularRate: 0 },
      1,
    )
    expect(next).toEqual({ radius: 100, phase: 0 })
  })

  it('converges to a static target with each axis monotonic and no overshoot', () => {
    // Radial and angular closure are clamped independently, so the *cartesian*
    // distance is not globally monotonic (it can tick up early when the radius opens
    // faster than the angle closes). The guarantee is per-axis: each gap is
    // non-increasing (never overshoots) and the entity eventually arrives.
    let cur: OrbitalElements = { radius: 100, phase: 0 }
    const target: OrbitalElements = { radius: 700, phase: 2.5 }
    let prevDr = Math.abs(target.radius - cur.radius)
    let prevDphi = Math.abs(shortestAngleDelta(cur.phase, target.phase))
    for (let i = 0; i < 200; i++) {
      cur = navigateToward(cur, target, limits, 0.1)
      const dr = Math.abs(target.radius - cur.radius)
      const dphi = Math.abs(shortestAngleDelta(cur.phase, target.phase))
      expect(dr).toBeLessThanOrEqual(prevDr + 1e-9)
      expect(dphi).toBeLessThanOrEqual(prevDphi + 1e-9)
      prevDr = dr
      prevDphi = dphi
    }
    expect(hasArrived(cur, target, 1)).toBe(true)
  })
})

describe('hasArrived', () => {
  it('is true within tolerance and false outside it', () => {
    const a: OrbitalElements = { radius: 500, phase: 1 }
    const near: OrbitalElements = { radius: 503, phase: 1 }
    const far: OrbitalElements = { radius: 560, phase: 1 }
    expect(hasArrived(a, near, 5)).toBe(true)
    expect(hasArrived(a, far, 5)).toBe(false)
  })
})

describe('leadInterceptStep', () => {
  const SPEED = 180 // SHIP_SPEED
  const EPS = 0.5   // THRUST_EPSILON
  const DT = 0.1

  it('converges on a MOVING target without lapping (the WI 625 gap)', () => {
    // A tail-chase would take an orbital period (thousands of steps); a real intercept
    // arrives in tens. Advance the target along its orbit each step and assert arrival
    // well inside one period.
    let ship: OrbitalElements = { radius: 650, phase: 0 }
    let target: OrbitalElements = { radius: 1200, phase: 1.0 }
    const targetRate = keplerianRate(target.radius, ORBITAL_K)
    let arrivedAt = -1
    for (let i = 0; i < 400; i++) {
      target = { radius: target.radius, phase: target.phase + targetRate * DT }
      const sp = toCartesian(ship)
      const tp = toCartesian(target)
      if (Math.hypot(sp.x - tp.x, sp.y - tp.y) <= 20) { arrivedAt = i; break }
      ship = leadInterceptStep(ship, target, SPEED, SPEED, ORBITAL_K, EPS, DT).next
    }
    expect(arrivedAt).toBeGreaterThanOrEqual(0)
    expect(arrivedAt).toBeLessThan(200) // « one orbital period → no lapping
  })

  it('thrusts while closing a real gap', () => {
    const r = leadInterceptStep({ radius: 650, phase: 0 }, { radius: 1200, phase: 1 }, SPEED, SPEED, ORBITAL_K, EPS, DT)
    expect(r.thrusting).toBe(true)
  })

  it('coasts (no thrust) once co-orbiting a matched target', () => {
    // Ship co-located with a target on the same orbit; the target advances at the orbital
    // rate. Keeping pace requires only a coast, so the step matches the coast → no thrust.
    let ship: OrbitalElements = { radius: 1000, phase: 0 }
    let target: OrbitalElements = { radius: 1000, phase: 0 }
    const rate = keplerianRate(1000, ORBITAL_K)
    let thrusting = true
    for (let i = 0; i < 20; i++) {
      target = { radius: 1000, phase: target.phase + rate * DT }
      const r = leadInterceptStep(ship, target, SPEED, SPEED, ORBITAL_K, EPS, DT)
      ship = r.next
      thrusting = r.thrusting
    }
    expect(thrusting).toBe(false)
  })

  it('maneuver angular cap exceeds the orbital rate across the playfield (no stall)', () => {
    // Convergence constraint (review Finding B): maxAngular = SPEED/r must beat ORBITAL_K/r^1.5.
    for (const radius of [200, 650, 1200, 2800]) {
      const maneuverAngular = SPEED / radius
      expect(maneuverAngular).toBeGreaterThan(keplerianRate(radius, ORBITAL_K))
    }
  })
})

describe('planManeuver / planManeuverLeg (WI 751)', () => {
  const FLOOR = 320 // planet radius (280) + margin
  // A representative hauler envelope. thrustAccel=60 → burnTime=3s, fullDist=180²/60=540.
  const env = (over: Partial<ManeuverEnvelope> = {}): ManeuverEnvelope => ({
    cruiseSpeed: 180,
    thrustAccel: 60,
    thrusterDrainPerSec: 3,
    rcsDrainPerSec: 2,
    rcsSecondsPerLeg: 4,
    thrusterFuel: 300,
    rcs: 100,
    emergencyReserve: 100,
    ...over,
  })
  const REFUEL: OrbitalElements = { radius: 500, phase: 0 } // stands in for the base

  describe('static target', () => {
    // Two bodies on radius 650, 1 rad apart; the chord clears the floor (closest ≈ 570).
    const ship: OrbitalElements = { radius: 650, phase: 0 }
    const target: OrbitalElements = { radius: 650, phase: 1 }

    it('ETA matches distance/cruise + one burn time, and prices two full burns', () => {
      const leg = planManeuverLeg(ship, target, 0, env(), FLOOR)
      const chord = 2 * 650 * Math.sin(0.5) // ≈ 623.3, > fullDist so trapezoidal
      const burnTime = 180 / 60
      expect(leg.eta).toBeCloseTo(chord / 180 + burnTime, 3)
      expect(leg.thrusterFuel).toBeCloseTo(3 * 2 * burnTime, 6) // = 18
      expect(leg.departureBurn).toBeCloseTo(9)
      expect(leg.brakeBurn).toBeCloseTo(9)
      expect(leg.minRadius).toBeGreaterThan(FLOOR) // chord never dips to the floor
    })

    it('a static target carries a zero error bound', () => {
      const leg = planManeuverLeg(ship, target, 0, env(), FLOOR)
      expect(leg.errorBound).toBe(0)
    })

    it('predicts a brake-point short of the target, still inside the playfield', () => {
      const leg = planManeuverLeg(ship, target, 0, env(), FLOOR)
      expect(Number.isFinite(leg.brakePoint.radius)).toBe(true)
      expect(Number.isFinite(leg.brakePoint.phase)).toBe(true)
      // brake-point sits between ship and target along the approach → phase in (0, 1)
      expect(leg.brakePoint.phase).toBeGreaterThan(0)
      expect(leg.brakePoint.phase).toBeLessThan(1)
    })
  })

  describe('moving target', () => {
    it('leads the target: the aim point is self-consistent with the ETA', () => {
      const ship: OrbitalElements = { radius: 650, phase: 0 }
      const target: OrbitalElements = { radius: 1200, phase: 1 }
      const rate = keplerianRate(1200, ORBITAL_K)
      const leg = planManeuverLeg(ship, target, rate, env(), FLOOR)
      // Where the target will be after `eta`; the chord to it must match the planned path
      // length implied by the ETA (trapezoidal: eta = path/cruise + burnTime).
      const aim = advanceOrbit(target, ORBITAL_K, leg.eta)
      const here = toCartesian(ship)
      const there = toCartesian(aim)
      const chord = Math.hypot(there.x - here.x, there.y - here.y)
      const impliedPath = (leg.eta - 180 / 60) * 180
      expect(impliedPath).toBeCloseTo(chord, 0)
    })
  })

  describe('round-trip feasibility (Finding 2)', () => {
    const ship: OrbitalElements = { radius: 650, phase: 0 }
    const target: OrbitalElements = { radius: 1200, phase: 2 }
    const rate = keplerianRate(1200, ORBITAL_K)

    it('is feasible when target AND the return to refuel are both affordable', () => {
      const plan = planManeuver(ship, target, rate, REFUEL, env(), FLOOR, ORBITAL_K)
      expect(plan.feasible).toBe(true)
    })

    it('is INFEASIBLE when the ship could reach the target but not then reach refuel', () => {
      // Working fuel = thrusterFuel - reserve. Size it to cover the outbound burns but not
      // the round trip — the exact strand-a-ship case one-way reachability would miss.
      const plan0 = planManeuver(ship, target, rate, REFUEL, env(), FLOOR, ORBITAL_K)
      const roundTrip = plan0.outbound.thrusterFuel + plan0.returnLeg.thrusterFuel
      const oneWay = plan0.outbound.thrusterFuel
      // Reserve chosen so working fuel lands strictly between one-way and round-trip cost.
      const working = (oneWay + roundTrip) / 2
      const e = env({ thrusterFuel: working + 100, emergencyReserve: 100 })
      const plan = planManeuver(ship, target, rate, REFUEL, e, FLOOR, ORBITAL_K)
      expect(working).toBeGreaterThanOrEqual(oneWay) // outbound alone WAS affordable
      expect(working).toBeLessThan(roundTrip)        // round trip was not
      expect(plan.feasible).toBe(false)
    })

    it('excludes the emergency reserve from working fuel', () => {
      const plan = planManeuver(ship, target, rate, REFUEL, env({ thrusterFuel: 40, emergencyReserve: 30 }), FLOOR, ORBITAL_K)
      // Only 10 units above reserve — far below two-leg burn cost → infeasible.
      expect(plan.feasible).toBe(false)
    })
  })

  describe('transfer-arc containment (Finding 3)', () => {
    it('clamps a planet-crossing transfer to the floor', () => {
      // Opposite sides of the planet on radius 1200: the straight chord passes through the
      // origin, so a ballistic path would dip far below the floor.
      const ship: OrbitalElements = { radius: 1200, phase: 0 }
      const target: OrbitalElements = { radius: 1200, phase: Math.PI }
      const leg = planManeuverLeg(ship, target, 0, env(), FLOOR)
      expect(leg.minRadius).toBeCloseTo(FLOOR)
      // The floor-respecting detour is longer than the straight chord (2·1200).
      expect((leg.eta - 180 / 60) * 180).toBeGreaterThan(2 * 1200)
    })

    it('leaves a clearing transfer un-clamped (minRadius above the floor)', () => {
      const ship: OrbitalElements = { radius: 650, phase: 0 }
      const target: OrbitalElements = { radius: 650, phase: 0.6 }
      const leg = planManeuverLeg(ship, target, 0, env(), FLOOR)
      expect(leg.minRadius).toBeGreaterThan(FLOOR)
    })
  })

  describe('estimate uncertainty (Finding 1)', () => {
    const ship: OrbitalElements = { radius: 650, phase: 0 }
    const target: OrbitalElements = { radius: 1200, phase: 1.5 }

    it('grows with the target angular speed (same geometry, faster target)', () => {
      const rate = keplerianRate(1200, ORBITAL_K)
      const slow = planManeuverLeg(ship, target, rate, env(), FLOOR)
      const fast = planManeuverLeg(ship, target, rate * 3, env(), FLOOR)
      expect(fast.errorBound).toBeGreaterThan(slow.errorBound)
    })

    it('grows with trip time (farther target, same rate)', () => {
      const rate = 0.01
      const near = planManeuverLeg(ship, { radius: 1200, phase: 0.5 }, rate, env(), FLOOR)
      const far = planManeuverLeg(ship, { radius: 1200, phase: 2.5 }, rate, env(), FLOOR)
      expect(far.eta).toBeGreaterThan(near.eta)
      expect(far.errorBound).toBeGreaterThan(near.errorBound)
    })
  })

  describe('edge cases', () => {
    it('handles a zero-distance plan without divide-by-zero', () => {
      const at: OrbitalElements = { radius: 650, phase: 1 }
      const leg = planManeuverLeg(at, at, 0, env(), FLOOR)
      expect(leg.eta).toBeCloseTo(0)
      expect(leg.thrusterFuel).toBeCloseTo(0)
      expect(leg.rcs).toBe(0)
      expect(leg.errorBound).toBe(0)
    })

    it('returns a well-defined infeasible plan for a non-positive envelope', () => {
      const ship: OrbitalElements = { radius: 650, phase: 0 }
      const target: OrbitalElements = { radius: 1200, phase: 1 }
      const plan = planManeuver(ship, target, 0.01, REFUEL, env({ cruiseSpeed: 0 }), FLOOR, ORBITAL_K)
      expect(plan.feasible).toBe(false)
      expect(Number.isFinite(plan.eta)).toBe(false)
      expect(Number.isNaN(plan.eta)).toBe(false)
    })
  })

  describe('planTrip — dispatch cost composition (WI 756)', () => {
    const base: OrbitalElements = { radius: 500, phase: 0 } // refuel + fetch source
    const ship: OrbitalElements = { radius: 650, phase: 0 }
    const target: OrbitalElements = { radius: 1200, phase: 2 }
    const rate = keplerianRate(1200, ORBITAL_K)

    it('single-leg (viaBase null) equals planManeuver eta/fuel/feasibility/errorBound', () => {
      const plan = planManeuver(ship, target, rate, base, env(), FLOOR, ORBITAL_K)
      const trip = planTrip(ship, target, rate, base, env(), FLOOR, ORBITAL_K, null)
      expect(trip.eta).toBeCloseTo(plan.eta, 6)
      expect(trip.thrusterFuel).toBeCloseTo(plan.thrusterFuel, 6)
      expect(trip.rcs).toBeCloseTo(plan.rcs, 6)
      expect(trip.feasible).toBe(plan.feasible)
      expect(trip.errorBound).toBeCloseTo(plan.errorBound, 9)
      expect(trip.errorBound).toBeGreaterThan(0) // moving target ⇒ positive uncertainty (WI 757)
    })

    it('composed (via base) costs strictly more than the single leg — carrying beats fetching', () => {
      const single = planTrip(ship, target, rate, base, env(), FLOOR, ORBITAL_K, null)
      const composed = planTrip(ship, target, rate, base, env(), FLOOR, ORBITAL_K, base)
      expect(composed.eta).toBeGreaterThan(single.eta)
      expect(composed.thrusterFuel).toBeGreaterThan(single.thrusterFuel)
      expect(composed.feasible).toBe(true)
    })

    it('composed feasibility accounts for the fetch leg burning fuel first', () => {
      // Budget just enough working thruster for the single-leg round trip. The composed trip
      // (which adds the fetch leg + a longer base→target delivery) needs strictly more, so it
      // is infeasible at the same budget while the single leg is feasible.
      const sp = planManeuver(ship, target, rate, base, env(), FLOOR, ORBITAL_K)
      const singleRoundTrip = sp.outbound.thrusterFuel + sp.returnLeg.thrusterFuel
      const e = env({ thrusterFuel: 100 + singleRoundTrip + 1, emergencyReserve: 100 })
      expect(planTrip(ship, target, rate, base, e, FLOOR, ORBITAL_K, null).feasible).toBe(true)
      expect(planTrip(ship, target, rate, base, e, FLOOR, ORBITAL_K, base).feasible).toBe(false)
    })
  })
})
