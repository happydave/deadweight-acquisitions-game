import { describe, it, expect } from 'vitest'
import {
  flybyScale,
  asteroidProximityRadius,
  keplerianRate,
  advanceOrbit,
  toCartesian,
  fromCartesian,
  shortestAngleDelta,
  navigateToward,
  hasArrived,
  leadInterceptStep,
  type OrbitalElements,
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
