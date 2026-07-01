import { describe, it, expect } from 'vitest'
import {
  beginManeuver,
  advanceManeuver,
  type ExecutorParams,
  type ManeuverPhase,
} from './maneuverExecutor'
import { keplerianRate, toCartesian, type OrbitalElements } from './movement'
import { ORBITAL_K } from './worldConfig'

const params = (over: Partial<ExecutorParams> = {}): ExecutorParams => ({
  cruiseSpeed: 180,
  thrustAccel: 60,
  thrusterDrainPerSec: 3,
  rcsDrainPerSec: 2,
  clearanceSeconds: 0.5,
  flipSeconds: 0.4,
  terminalCaptureRadius: 30,
  arrivalTolerance: 20,
  speedMultiplier: 1,
  floor: 320,
  k: ORBITAL_K,
  ...over,
})

const DT = 0.1

interface RunResult {
  arrived: boolean
  steps: number
  phasesSeen: Set<ManeuverPhase>
  thrusterTotal: number
  rcsTotal: number
  coastThruster: number // thruster drawn during any coast frame (should stay 0)
  minMove: number       // smallest per-frame movement before arrival (no-freeze check)
}

// Drive a maneuver to completion, advancing the target on its orbit each step when `rate`>0.
function run(
  ship: OrbitalElements,
  target: OrbitalElements,
  rate: number,
  p: ExecutorParams,
  parked: boolean,
  budget = 4000,
): RunResult {
  let cur = ship
  let tgt = target
  let st = beginManeuver(cur, tgt, rate, p, parked)
  const phasesSeen = new Set<ManeuverPhase>()
  let thrusterTotal = 0
  let rcsTotal = 0
  let coastThruster = 0
  let minMove = Infinity
  let steps = 0
  let arrived = false
  for (let i = 0; i < budget; i++) {
    tgt = { radius: tgt.radius, phase: tgt.phase + rate * DT }
    const phaseThisFrame = st.phase
    phasesSeen.add(phaseThisFrame)
    const step = advanceManeuver(st, cur, tgt, p, DT)
    const move = Math.hypot(toCartesian(step.next).x - toCartesian(cur).x, toCartesian(step.next).y - toCartesian(cur).y)
    minMove = Math.min(minMove, move)
    thrusterTotal += step.thrusterDraw
    rcsTotal += step.rcsDraw
    if (phaseThisFrame === 'coast') coastThruster += step.thrusterDraw
    cur = step.next
    st = step.state
    steps = i + 1
    if (step.arrived) { arrived = true; break }
  }
  return { arrived, steps, phasesSeen, thrusterTotal, rcsTotal, coastThruster, minMove }
}

describe('beginManeuver — initial phase from current conditions', () => {
  const ship: OrbitalElements = { radius: 650, phase: 0 }
  it('a fresh parked order far from the target starts at clearance', () => {
    expect(beginManeuver(ship, { radius: 650, phase: 1 }, 0, params(), true).phase).toBe('clearance')
  })
  it('an in-flight re-plan far from the target skips to coast (no re-clearance)', () => {
    expect(beginManeuver(ship, { radius: 650, phase: 1 }, 0, params(), false).phase).toBe('coast')
  })
  it('within terminal-capture range goes straight to terminal (either start)', () => {
    const near: OrbitalElements = { radius: 655, phase: 0 } // ~5 units away
    expect(beginManeuver(ship, near, 0, params(), true).phase).toBe('terminal')
    expect(beginManeuver(ship, near, 0, params(), false).phase).toBe('terminal')
  })
  it('an in-flight re-plan already inside braking distance starts braking', () => {
    const mid: OrbitalElements = { radius: 650, phase: 0.31 } // ~200 units, < brakeDist(270)
    expect(beginManeuver(ship, mid, 0, params(), false).phase).toBe('brake')
  })
  it('captures the WI 751 plan estimate for the overlay', () => {
    const st = beginManeuver(ship, { radius: 650, phase: 1 }, 0, params(), true)
    expect(st.plannedEta).toBeGreaterThan(0)
    expect(st.plannedThruster).toBeGreaterThan(0)
  })
})

describe('advanceManeuver — full run to a STATIC target', () => {
  const res = run({ radius: 650, phase: 0 }, { radius: 650, phase: 1 }, 0, params(), true)

  it('passes through the burn-coast-burn sequence and arrives', () => {
    expect(res.arrived).toBe(true)
    for (const p of ['clearance', 'departure', 'coast', 'brake', 'terminal'] as ManeuverPhase[]) {
      expect(res.phasesSeen.has(p)).toBe(true)
    }
  })
  it('draws NO thruster fuel during coast (phase-attributed fuel)', () => {
    expect(res.coastThruster).toBe(0)
  })
  it('burns thruster (the two burns) and RCS (clearance/flip/terminal)', () => {
    expect(res.thrusterTotal).toBeGreaterThan(0)
    expect(res.rcsTotal).toBeGreaterThan(0)
  })
  it('never freezes: the hull moves every frame before arrival', () => {
    expect(res.minMove).toBeGreaterThan(0)
  })
})

describe('advanceManeuver — full run to a MOVING target (convergence preserved)', () => {
  const target: OrbitalElements = { radius: 1200, phase: 1 }
  const rate = keplerianRate(1200, ORBITAL_K)
  const res = run({ radius: 650, phase: 0 }, target, rate, params(), true)

  it('arrives well inside one orbital period (no tail-chase, no stall)', () => {
    expect(res.arrived).toBe(true)
    const period = (2 * Math.PI) / rate
    expect(res.steps * DT).toBeLessThan(period)
  })
  it('never freezes mid-maneuver', () => {
    expect(res.minMove).toBeGreaterThan(0)
  })
})

describe('advanceManeuver — thruster cost tracks the plan estimate', () => {
  it('actual thruster burned is near the WI 751 planned two-burn cost', () => {
    const res = run({ radius: 650, phase: 0 }, { radius: 650, phase: 1.2 }, 0, params(), true)
    const st = beginManeuver({ radius: 650, phase: 0 }, { radius: 650, phase: 1.2 }, 0, params(), true)
    // Brake truncates by distance, so allow a band around the planned two-burn total.
    expect(res.thrusterTotal).toBeGreaterThan(st.plannedThruster * 0.5)
    expect(res.thrusterTotal).toBeLessThan(st.plannedThruster * 1.5)
  })
})
