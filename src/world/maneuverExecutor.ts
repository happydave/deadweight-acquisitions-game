// Maneuver executor (WI 752, pure) — the stateful per-frame consumer of the WI 751
// planner. Advances a hauler through the burn-coast-burn phase sequence
//   clearance → departure → coast → flip → brake → terminal
// drawing thruster fuel only on the two burns and RCS on clearance/flip/terminal (coast is
// free). The cruise motion reuses the proven-convergent `leadInterceptStep` slew with a
// phase-controlled speed cap, so the trajectory still converges on a moving target (the
// terminal slew is the convergence guarantee, design "cinematic-but-honest") while the
// phase overlay supplies the honest fuel/time cost and the plume on/off feel. Pure and
// Phaser-free so it extends the `world/movement` unit coverage. No second motion law.

import {
  type OrbitalElements,
  advanceOrbit,
  toCartesian,
  hasArrived,
  leadInterceptStep,
  planManeuverLeg,
  type ManeuverEnvelope,
} from './movement'

const THRUST_EPSILON = 0.5 // matches Ship.THRUST_EPSILON; below this a step reads as coast
const MIN_BRAKE_SPEED = 24 // brake never floors to zero, so motion continues until the
//                            distance guard hands off to terminal (no phase stall)

export type ManeuverPhase = 'clearance' | 'departure' | 'coast' | 'flip' | 'brake' | 'terminal'

/** Tuning + envelope the executor needs each frame. Pure inputs; no Phaser, no globals. */
export interface ExecutorParams {
  cruiseSpeed: number          // world units/sec (SHIP_SPEED)
  thrustAccel: number          // world units/sec² — the WI 751 burn characterization
  thrusterDrainPerSec: number  // thruster fuel per second of burn
  rcsDrainPerSec: number       // RCS per second of clearance/flip/terminal
  clearanceSeconds: number     // RCS station-clearance before the departure burn
  flipSeconds: number          // RCS reorient before the brake burn
  terminalCaptureRadius: number// distance at which brake hands off to the terminal slew
  arrivalTolerance: number     // projected-distance arrival check for the state
  speedMultiplier: number      // proximity slowdown applied to the terminal slew (≤ 1)
  floor: number                // min-radius floor for the planner (planet radius + margin)
  k: number                    // Keplerian constant
}

/** Transient per-maneuver state. Not persisted — re-created (re-planned) on load. */
export interface ManeuverState {
  phase: ManeuverPhase
  speed: number       // current scalar closing-speed cap along the travel
  timer: number       // remaining seconds in a timed phase (clearance/flip)
  timeInPhase: number // seconds held in the current phase (reset on phase change) — feeds
  //                     the phase-legality invariant (a transit must not stall in a phase)
  // Bookkeeping for the debug overlay's estimate-vs-actual readout:
  plannedEta: number
  plannedThruster: number
  plannedRcs: number
  thrusterBurned: number
  rcsBurned: number
  elapsed: number
}

/** Result of advancing one frame: the updated state, next elements, and per-phase draws. */
export interface ManeuverStep {
  state: ManeuverState
  next: OrbitalElements
  thrusterDraw: number // fuel consumed this frame (Ship subtracts)
  rcsDraw: number
  burning: boolean     // main-thruster plume on (departure/brake) — drives exhaust/underThrust
  arrived: boolean     // reached the state's arrival tolerance → Ship fires its onArrive
  // Intended hull facing (radians, 0 = +x): prograde on clearance/departure/coast/terminal,
  // retrograde (travel + π) on flip/brake so the hull turns around before braking and the
  // rear main plume points along travel. The Ship rotates toward this at a bounded RCS rate.
  headingTarget: number
  rotating: boolean    // true during the flip — drives RCS-puff particles (RCS-powered turn)
}

/** Brake distance from a given closing speed: v² / (2·a) — the WI 751 kinematics. */
function brakeDistance(speed: number, thrustAccel: number): number {
  return (speed * speed) / (2 * thrustAccel)
}

function planEnvelope(p: ExecutorParams): ManeuverEnvelope {
  // Fuel availability does not affect the plan's ETA/fuel *shape* (pure geometry), so the
  // reserves here are placeholders; only the rates/speeds/accel matter for the estimate.
  return {
    cruiseSpeed: p.cruiseSpeed,
    thrustAccel: p.thrustAccel,
    thrusterDrainPerSec: p.thrusterDrainPerSec,
    rcsDrainPerSec: p.rcsDrainPerSec,
    rcsSecondsPerLeg: p.clearanceSeconds + p.flipSeconds,
    thrusterFuel: Infinity,
    rcs: Infinity,
    emergencyReserve: 0,
  }
}

/**
 * Begin a maneuver, selecting the initial phase from *current conditions* (not assuming a
 * parked start) so that re-planning an in-flight trip on load resumes sensibly:
 * already within terminal range → terminal; already underway and far → coast; otherwise a
 * fresh parked order → clearance. `parked` is true only for a brand-new order from a body.
 */
export function beginManeuver(
  current: OrbitalElements,
  targetNow: OrbitalElements,
  targetRate: number,
  params: ExecutorParams,
  parked: boolean,
): ManeuverState {
  const plan = planManeuverLeg(current, targetNow, targetRate, planEnvelope(params), params.floor)
  const here = toCartesian(current)
  const there = toCartesian(targetNow)
  const remaining = Math.hypot(there.x - here.x, there.y - here.y)

  let phase: ManeuverPhase
  let speed: number
  let timer = 0
  if (remaining <= params.terminalCaptureRadius) {
    phase = 'terminal'
    speed = 0
  } else if (parked) {
    phase = 'clearance'
    speed = 0
    timer = params.clearanceSeconds
  } else if (remaining <= brakeDistance(params.cruiseSpeed, params.thrustAccel)) {
    phase = 'brake'
    speed = params.cruiseSpeed
  } else {
    phase = 'coast'
    speed = params.cruiseSpeed
  }

  return {
    phase,
    speed,
    timer,
    timeInPhase: 0,
    plannedEta: plan.eta,
    plannedThruster: plan.thrusterFuel,
    plannedRcs: plan.rcs,
    thrusterBurned: 0,
    rcsBurned: 0,
    elapsed: 0,
  }
}

/** Motion step toward the (moving) target at the given speed cap, via the lead-intercept. */
function closeStep(
  current: OrbitalElements,
  targetNow: OrbitalElements,
  cap: number,
  params: ExecutorParams,
  dt: number,
): OrbitalElements {
  return leadInterceptStep(current, targetNow, params.cruiseSpeed, cap, params.k, THRUST_EPSILON, dt).next
}

/**
 * Advance one frame. Re-evaluates the brake trigger against the target's *current* elements
 * each call (the design's per-frame brake-point), draws fuel by phase, and converges via the
 * terminal slew. Always advances the hull (no phase can freeze it — the no-frozen invariant).
 */
export function advanceManeuver(
  state: ManeuverState,
  current: OrbitalElements,
  targetNow: OrbitalElements,
  params: ExecutorParams,
  dt: number,
): ManeuverStep {
  const here = toCartesian(current)
  const there = toCartesian(targetNow)
  const remaining = Math.hypot(there.x - here.x, there.y - here.y)

  let { phase, speed, timer } = state
  let next = current
  let thrusterDraw = 0
  let rcsDraw = 0
  let burning = false
  let arrived = false

  switch (phase) {
    case 'clearance': {
      // Brief RCS station-clearance; drift on the orbit so the hull never freezes.
      rcsDraw = params.rcsDrainPerSec * dt
      next = advanceOrbit(current, params.k, dt)
      timer -= dt
      if (timer <= 0) { phase = 'departure'; speed = 0 }
      break
    }
    case 'departure': {
      // Main burn: accelerate toward cruise while closing on the lead-intercept.
      speed = Math.min(params.cruiseSpeed, speed + params.thrustAccel * dt)
      next = closeStep(current, targetNow, speed, params, dt)
      thrusterDraw = params.thrusterDrainPerSec * dt
      burning = true
      if (speed >= params.cruiseSpeed) phase = 'coast'
      break
    }
    case 'coast': {
      // Ballistic cruise — no thruster fuel. Re-evaluate the brake point each frame. The
      // flip is entered a flip's worth of coasting distance *before* the brake point, since
      // the hull keeps cruising while it turns around — otherwise the flip eats the braking
      // distance and the brake burn is vanishingly short (WI 770 follow-up).
      speed = params.cruiseSpeed
      next = closeStep(current, targetNow, speed, params, dt)
      const flipLead = params.cruiseSpeed * params.flipSeconds
      if (remaining <= brakeDistance(speed, params.thrustAccel) + flipLead) { phase = 'flip'; timer = params.flipSeconds }
      break
    }
    case 'flip': {
      // Reorient retrograde on RCS; coast on momentum (no thruster) meanwhile.
      rcsDraw = params.rcsDrainPerSec * dt
      next = closeStep(current, targetNow, params.cruiseSpeed, params, dt)
      timer -= dt
      if (timer <= 0) phase = 'brake'
      break
    }
    case 'brake': {
      // Main burn: decelerate as the target nears; hand off to terminal by distance.
      speed = Math.max(MIN_BRAKE_SPEED, speed - params.thrustAccel * dt)
      next = closeStep(current, targetNow, speed, params, dt)
      thrusterDraw = params.thrusterDrainPerSec * dt
      burning = true
      if (remaining <= params.terminalCaptureRadius) phase = 'terminal'
      break
    }
    case 'terminal': {
      // The reused Phase 6 bounded slew — the convergence guarantee. RCS-attributed.
      const cap = params.cruiseSpeed * params.speedMultiplier
      rcsDraw = params.rcsDrainPerSec * dt
      next = closeStep(current, targetNow, cap, params, dt)
      if (hasArrived(next, targetNow, params.arrivalTolerance)) arrived = true
      break
    }
  }

  // Intended facing: retrograde while flipping/braking (nose points back along travel),
  // prograde otherwise. Based on the direction to the target, not the frame delta, so it
  // stays stable at low speed.
  const travelAngle = Math.atan2(there.y - here.y, there.x - here.x)
  const retro = phase === 'flip' || phase === 'brake'
  const headingTarget = retro ? travelAngle + Math.PI : travelAngle

  return {
    state: {
      ...state,
      phase,
      speed,
      timer,
      timeInPhase: phase === state.phase ? state.timeInPhase + dt : 0,
      thrusterBurned: state.thrusterBurned + thrusterDraw,
      rcsBurned: state.rcsBurned + rcsDraw,
      elapsed: state.elapsed + dt,
    },
    next,
    thrusterDraw,
    rcsDraw,
    burning,
    arrived,
    headingTarget,
    rotating: phase === 'flip',
  }
}
