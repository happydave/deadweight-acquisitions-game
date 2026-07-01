import { describe, it, expect } from 'vitest'
import {
  planManeuverLeg,
  keplerianRate,
  toCartesian,
  type OrbitalElements,
  type ManeuverEnvelope,
} from './movement'
import { beginManeuver, advanceManeuver, type ExecutorParams } from './maneuverExecutor'
import { ORBITAL_K } from './worldConfig'

// WI 753 — headless sim-test that the executed burn-coast-burn trip agrees with the WI 751
// estimate, and that convergence holds on static / moving / inner-orbit targets. Mirrors the
// shipping hauler configuration (Ship.execParams).

const CRUISE = 180
const ACCEL = 60
const TH_DRAIN = 3
const RCS_DRAIN = 2
const FLOOR = 280 + 60 // PLANET_RADIUS + MANEUVER_FLOOR_MARGIN
const DT = 1 / 60

const params = (arrival = 20): ExecutorParams => ({
  cruiseSpeed: CRUISE,
  thrustAccel: ACCEL,
  thrusterDrainPerSec: TH_DRAIN,
  rcsDrainPerSec: RCS_DRAIN,
  clearanceSeconds: 0.5,
  flipSeconds: 1.2,
  terminalCaptureRadius: Math.max(45, arrival * 1.5),
  arrivalTolerance: arrival,
  speedMultiplier: 1,
  floor: FLOOR,
  k: ORBITAL_K,
})

const envOf = (p: ExecutorParams): ManeuverEnvelope => ({
  cruiseSpeed: p.cruiseSpeed,
  thrustAccel: p.thrustAccel,
  thrusterDrainPerSec: p.thrusterDrainPerSec,
  rcsDrainPerSec: p.rcsDrainPerSec,
  rcsSecondsPerLeg: p.clearanceSeconds + p.flipSeconds,
  thrusterFuel: Infinity,
  rcs: Infinity,
  emergencyReserve: 0,
})

// Tolerances — named, with the measured margins they admit (calibration is this WI's work).
// Measured (deterministic): the estimator is CONSERVATIVE — the executor arrives faster and
// burns less than predicted, so it errs toward over-pricing (safe for WI 622: an upper bound
// that won't strand a ship). ETA diff −0.8s (static) … −2.1s (moving); thruster 73–82% of plan.
const ETA_SLACK_S = 1.75    // fixed time slack atop the estimator's error bound; covers the
//                             ~1.4s residual over-estimate on the moving-outer case with margin
const THRUSTER_LOW = 0.6    // executor brake truncates by distance → executed thruster is 0.73–0.82×
const THRUSTER_HIGH = 0.95  //   the planned two-burn cost; executed never exceeds ~0.82× (never over)

interface TransferResult {
  arrived: boolean
  transferElapsed: number // elapsed while in departure/coast/flip/brake (the planner's ETA scope)
  thruster: number
  rcs: number
  coastThruster: number
  minMove: number
  steps: number
}

function runTransfer(
  ship: OrbitalElements,
  target: OrbitalElements,
  rate: number,
  p: ExecutorParams,
): TransferResult {
  let cur = ship
  let tgt = target
  let st = beginManeuver(cur, tgt, rate, p, true)
  let transferElapsed = 0
  let coastThruster = 0
  let minMove = Infinity
  let arrived = false
  let steps = 0
  for (let i = 0; i < 40000; i++) {
    tgt = { radius: tgt.radius, phase: tgt.phase + rate * DT }
    const pre = st.phase
    const step = advanceManeuver(st, cur, tgt, p, DT)
    // plan.eta is "time to reach" (departure → arrival); exclude only the pre-departure
    // clearance (which the planner does not model) so the comparison is like-for-like.
    if (pre !== 'clearance') transferElapsed += DT
    if (pre === 'coast') coastThruster += step.thrusterDraw
    const mv = Math.hypot(
      toCartesian(step.next).x - toCartesian(cur).x,
      toCartesian(step.next).y - toCartesian(cur).y,
    )
    minMove = Math.min(minMove, mv)
    cur = step.next
    st = step.state
    steps = i + 1
    if (step.arrived) { arrived = true; break }
  }
  return { arrived, transferElapsed, thruster: st.thrusterBurned, rcs: st.rcsBurned, coastThruster, minMove, steps }
}

// The (ship, target) matrix: static, moving outer-orbit, moving inner-orbit.
const CASES: { name: string; ship: OrbitalElements; target: OrbitalElements; moving: boolean }[] = [
  { name: 'static', ship: { radius: 650, phase: 0 }, target: { radius: 650, phase: 1.2 }, moving: false },
  { name: 'moving outer-orbit', ship: { radius: 650, phase: 0 }, target: { radius: 1400, phase: 1.0 }, moving: true },
  { name: 'moving inner-orbit', ship: { radius: 1400, phase: 0 }, target: { radius: 650, phase: 1.0 }, moving: true },
]

describe('convergence sim-test (WI 753)', () => {
  for (const c of CASES) {
    it(`converges on a ${c.name} target within a bounded time (no stall)`, () => {
      const p = params()
      const rate = c.moving ? keplerianRate(c.target.radius, ORBITAL_K) : 0
      const res = runTransfer(c.ship, c.target, rate, p)
      expect(res.arrived).toBe(true)
      expect(res.minMove).toBeGreaterThan(0) // never freezes mid-transfer
      if (c.moving) {
        const period = (2 * Math.PI) / rate
        expect(res.steps * DT).toBeLessThan(period) // well inside one orbital period (no tail-chase)
      }
    })
  }

  it('maneuver angular rate dominates the Keplerian rate across the playfield (incl. inner orbit)', () => {
    // Convergence constraint: cruiseSpeed/r > ORBITAL_K/r^1.5 at every radius a target can orbit,
    // from a small inner radius out to the moon field (~2550px).
    for (const radius of [100, 400, 650, 1400, 2200, 2550]) {
      expect(CRUISE / radius).toBeGreaterThan(keplerianRate(radius, ORBITAL_K))
    }
  })
})

describe('estimate-vs-actual agreement (WI 753)', () => {
  for (const c of CASES) {
    it(`executed trip matches the WI 751 estimate for a ${c.name} target`, () => {
      const p = params()
      const rate = c.moving ? keplerianRate(c.target.radius, ORBITAL_K) : 0
      const plan = planManeuverLeg(c.ship, c.target, rate, envOf(p), FLOOR)
      const res = runTransfer(c.ship, c.target, rate, p)
      expect(res.arrived).toBe(true)

      // ETA: executed transfer time within the estimator's own error bound (a positional
      // bound → time via cruise speed) plus a fixed slack.
      const etaSlack = plan.errorBound / CRUISE + ETA_SLACK_S
      expect(Math.abs(res.transferElapsed - plan.eta)).toBeLessThan(etaSlack)

      // Thruster: executed within the measured band of the planned two-burn cost; coast free.
      expect(res.thruster).toBeGreaterThan(plan.thrusterFuel * THRUSTER_LOW)
      expect(res.thruster).toBeLessThan(plan.thrusterFuel * THRUSTER_HIGH)
      expect(res.coastThruster).toBe(0)
    })
  }

  it('a feasible plan completes its outbound leg within the planned thruster+RCS budget', () => {
    // Round-trip-feasible plan (ample fuel): executing the outbound leg must not overrun the
    // planned outbound thruster+RCS beyond tolerance (the dispatcher can trust the budget).
    const p = params()
    const ship: OrbitalElements = { radius: 650, phase: 0 }
    const target: OrbitalElements = { radius: 1400, phase: 1.0 }
    const rate = keplerianRate(1400, ORBITAL_K)
    const plan = planManeuverLeg(ship, target, rate, envOf(p), FLOOR)
    const res = runTransfer(ship, target, rate, p)
    expect(res.thruster).toBeLessThan(plan.thrusterFuel * THRUSTER_HIGH)
    // RCS: the planner prices clearance+flip; the executor adds a bounded terminal slew, so
    // executed RCS is just above planned (measured ~1.09×) — within [0.9, 2.0]× of the plan.
    expect(res.rcs).toBeGreaterThan(plan.rcs * 0.9)
    expect(res.rcs).toBeLessThan(plan.rcs * 2.0)
  })
})
