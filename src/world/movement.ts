import { SIZE_CONFIGS, ASTEROID_TEXTURE_SIZE, type SizeCategory } from './worldConfig'

// Pure movement-feel helpers (no Phaser). The scene owns the proximity-slowdown
// model and feeds these; keeping the mappings here makes them unit-testable.

/**
 * Display-scale factor for the fly-by "looming" effect: 1.0 at cruise
 * (speedMultiplier = 1) rising to `maxScale` at full slowdown
 * (speedMultiplier = minSpeed). `speedMultiplier` is clamped to [minSpeed, 1].
 */
export function flybyScale(speedMultiplier: number, minSpeed: number, maxScale: number): number {
  const clamped = Math.max(minSpeed, Math.min(1, speedMultiplier))
  const t = (1 - clamped) / (1 - minSpeed) // 0 at cruise → 1 at full slowdown
  return 1 + (maxScale - 1) * t
}

/**
 * Per-asteroid slowdown proximity radius, scaled by the asteroid's size category
 * so larger asteroids slow a passing ship over a wider radius (small < large).
 */
export function asteroidProximityRadius(baseRadius: number, size: SizeCategory): number {
  return baseRadius * SIZE_CONFIGS[size].scale
}

/**
 * An asteroid's full (undepleted) displayed radius in world px, derived purely from its size
 * category: `ASTEROID_TEXTURE_SIZE/2 × scale` (small 8, medium 16, large 25.6). Depletion only
 * shrinks a rock, so this maximum is the correct input to the WI 838 grip gate — a partially
 * mined rock never flips grippability. (The runtime sprite folds an art-normalisation factor so
 * it renders at exactly `ASTEROID_TEXTURE_SIZE × scale`; this mirrors that.)
 */
export function asteroidRadius(size: SizeCategory): number {
  return (ASTEROID_TEXTURE_SIZE / 2) * SIZE_CONFIGS[size].scale
}

// --- Orbital motion (shared substrate) ---
// Single source of truth for the orbital model: every dynamic entity's authoritative
// position is an OrbitalElements pair about the planet at the world origin, and the
// on-screen cartesian position is derived from it (never the reverse). Pure and
// Phaser-free so it is unit-testable and usable by the headless sim-test harness.

/**
 * An entity's authoritative orbital position about the planet (world origin): an
 * orbital `radius` and an angular `phase` in radians. The phase accumulates unbounded
 * over time exactly as the existing orbital loops allow — only `cos`/`sin` consume it,
 * so accumulation is harmless and is never wrapped by `advanceOrbit`.
 */
export interface OrbitalElements {
  radius: number
  phase: number
}

export interface Vec2 {
  x: number
  y: number
}

/** Per-ship maneuver limits for bounded-slew navigation. */
export interface ManeuverLimits {
  maxRadialRate: number  // world units per second
  maxAngularRate: number // radians per second
}

/**
 * Keplerian angular rate ω = K / r^1.5 — the single definition of orbital speed.
 * Radius is floored at 1 to avoid a divide blow-up near the origin; this matches the
 * existing free-orbit loops. (`Base.advanceOrbit` uses the unguarded form today, but
 * the base radius never approaches 1, so the values agree in practice.)
 */
export function keplerianRate(radius: number, k: number): number {
  return k / Math.max(radius, 1) ** 1.5
}

/** Advances the phase by one timestep at the Keplerian rate; radius is unchanged. */
export function advanceOrbit(elements: OrbitalElements, k: number, dt: number): OrbitalElements {
  return {
    radius: elements.radius,
    phase: elements.phase + keplerianRate(elements.radius, k) * dt,
  }
}

/** Projects orbital elements to a cartesian point. No presentation offset is applied. */
export function toCartesian(elements: OrbitalElements): Vec2 {
  return {
    x: Math.cos(elements.phase) * elements.radius,
    y: Math.sin(elements.phase) * elements.radius,
  }
}

/** Derives orbital elements from a cartesian point — the inverse of `toCartesian`. */
export function fromCartesian(x: number, y: number): OrbitalElements {
  return {
    radius: Math.hypot(x, y),
    phase: Math.atan2(y, x),
  }
}

/** Shortest signed angular difference from `a` to `b`, normalized to (-π, π]. */
export function shortestAngleDelta(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI)
  if (d <= -Math.PI) d += 2 * Math.PI
  else if (d > Math.PI) d -= 2 * Math.PI
  return d
}

/**
 * One bounded-slew navigation step toward `target`: radius moves toward `target.radius`
 * by at most `maxRadialRate · dt`, and phase moves toward `target.phase` along the
 * shortest direction by at most `maxAngularRate · dt`. Neither axis overshoots the
 * target. While thrusting, this overrides the Keplerian coast (it does not advance the
 * orbit). Non-positive rates simply hold that axis still.
 */
export function navigateToward(
  current: OrbitalElements,
  target: OrbitalElements,
  limits: ManeuverLimits,
  dt: number,
): OrbitalElements {
  const maxDr = Math.max(0, limits.maxRadialRate) * dt
  const maxDphi = Math.max(0, limits.maxAngularRate) * dt

  const dr = target.radius - current.radius
  const radius = current.radius + Math.sign(dr) * Math.min(Math.abs(dr), maxDr)

  const dphi = shortestAngleDelta(current.phase, target.phase)
  const phase = current.phase + Math.sign(dphi) * Math.min(Math.abs(dphi), maxDphi)

  return { radius, phase }
}

/** True when the projected positions of `current` and `target` are within `tolerance`. */
export function hasArrived(current: OrbitalElements, target: OrbitalElements, tolerance: number): boolean {
  const a = toCartesian(current)
  const b = toCartesian(target)
  return Math.hypot(a.x - b.x, a.y - b.y) <= tolerance
}

export interface InterceptStep {
  /** Next orbital elements after this frame's step. */
  next: OrbitalElements
  /** True when the commanded step departs from a pure coast (engine firing). */
  thrusting: boolean
}

/**
 * One lead-intercept navigation step toward a (possibly moving) `target`. Aims at where
 * the target will have orbited to over the rough crossing time (`distance / cruiseSpeed`),
 * then advances radius and phase toward that lead by the SAME fraction of their gaps so
 * the path is a single smooth arc (an intercept, not a tail-chase). The per-frame caps are
 * `maneuverSpeed` (radial) and `maneuverSpeed / radius` (angular), so linear closing speed
 * stays ≈ `maneuverSpeed` and dominates the orbital rate (intercept converges). `thrusting`
 * is true when the commanded step departs from a pure Keplerian coast by ≥ `thrustEpsilon`
 * (so a hull riding its orbit reads as coasting). Pure; the caller checks arrival.
 */
export function leadInterceptStep(
  current: OrbitalElements,
  target: OrbitalElements,
  cruiseSpeed: number,
  maneuverSpeed: number,
  k: number,
  thrustEpsilon: number,
  dt: number,
): InterceptStep {
  const here = toCartesian(current)
  const tgt = toCartesian(target)
  const dist = Math.hypot(tgt.x - here.x, tgt.y - here.y)
  const eta = cruiseSpeed > 0 ? dist / cruiseSpeed : 0
  const lead: OrbitalElements = {
    radius: target.radius,
    phase: target.phase + keplerianRate(target.radius, k) * eta,
  }

  const dr = lead.radius - current.radius
  const dphi = shortestAngleDelta(current.phase, lead.phase)
  const maxDr = maneuverSpeed * dt
  const maxDphi = (maneuverSpeed / Math.max(current.radius, 1)) * dt
  const fr = Math.abs(dr) > 1e-6 ? Math.min(1, maxDr / Math.abs(dr)) : 1
  const fphi = Math.abs(dphi) > 1e-6 ? Math.min(1, maxDphi / Math.abs(dphi)) : 1
  const f = Math.min(fr, fphi)
  const next: OrbitalElements = { radius: current.radius + dr * f, phase: current.phase + dphi * f }

  const coast = toCartesian(advanceOrbit(current, k, dt))
  const stepped = toCartesian(next)
  const thrusting = Math.hypot(stepped.x - coast.x, stepped.y - coast.y) >= thrustEpsilon

  return { next, thrusting }
}

// --- Maneuver planner + cost estimator (WI 751, pure) ---
// A burn-coast-burn *planner* and the cost *estimator* the dispatcher (WI 622) consumes.
// Given a ship's elements + performance envelope and a target's elements + Keplerian rate,
// it produces a plan (co-solved departure/brake burns, a predicted brake-point, a
// floor-respecting transfer) and prices it (ETA, thruster fuel, RCS, round-trip
// feasibility, error bound). Pure and Phaser-free — no behavior change until the executor
// (WI 752) consumes it. Design: design-orbital-transfer.md ("cinematic-but-honest").

/**
 * A ship's performance envelope, passed in rather than imported so the planner stays pure
 * and unit-testable. `thrustAccel` is the burn characterization this estimator introduces
 * (the runtime has no acceleration today — `SHIP_SPEED` is an instantaneous cap); the
 * WI 752 executor must burn by the same model or executed cost will not match the estimate.
 */
export interface ManeuverEnvelope {
  cruiseSpeed: number          // world units/sec — closing/coast speed (SHIP_SPEED)
  thrustAccel: number          // world units/sec² — main-thruster acceleration
  thrusterDrainPerSec: number  // thruster fuel drained per second of burn
  rcsDrainPerSec: number       // RCS drained per second of maneuver
  rcsSecondsPerLeg: number     // combined clearance+flip+terminal RCS seconds for one leg
  thrusterFuel: number         // currently available thruster fuel
  rcs: number                  // currently available RCS
  emergencyReserve: number     // thruster fuel held back as emergency reserve (unavailable)
}

/** Cost/plan of a single burn-coast-burn leg from one point to another. */
export interface ManeuverLeg {
  eta: number                  // seconds, coast+burns
  thrusterFuel: number         // total thruster fuel for the two burns
  rcs: number                  // RCS for clearance+flip+terminal
  departureBurn: number        // thruster fuel attributed to the departure burn
  brakeBurn: number            // thruster fuel attributed to the brake burn
  minRadius: number            // transfer minimum radius (never below the floor)
  brakePoint: OrbitalElements  // predicted elements where coast ends / braking begins
  errorBound: number           // positional uncertainty ≈ eta · |targetRate| · targetRadius
}

/** A full plan: the outbound trip the dispatcher prices, plus round-trip feasibility. */
export interface ManeuverPlan {
  eta: number                  // outbound ETA (the "time to reach")
  thrusterFuel: number         // outbound thruster fuel (the "fuel to reach")
  rcs: number                  // outbound RCS
  feasible: boolean            // reach target AND retain reserve to reach nearest refuel
  errorBound: number           // outbound error bound
  minRadius: number            // round-trip transfer minimum radius (never below floor)
  brakePoint: OrbitalElements  // outbound predicted brake-point
  departureBurn: number        // outbound departure-burn fuel
  brakeBurn: number            // outbound brake-burn fuel
  outbound: ManeuverLeg        // ship → target
  returnLeg: ManeuverLeg       // target(at arrival) → nearest refuel
}

/** Distance from the world origin to the closest point on segment A→B. */
function segmentMinRadius(a: Vec2, b: Vec2): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby
  if (len2 < 1e-12) return Math.hypot(a.x, a.y)
  let t = -(a.x * abx + a.y * aby) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(a.x + t * abx, a.y + t * aby)
}

/**
 * Path length and minimum radius of a transfer from A to B that must not dip below
 * `floor`. When the straight chord already clears the floor, the path is the chord. When
 * it would pass nearer the origin than the floor (a ballistic arc can, unlike the Phase 6
 * slew — review Finding 3), the path is the taut-string route grazing the floor circle, so
 * the reported minimum radius is exactly the floor. Endpoints at or inside the floor are
 * degenerate (real bodies orbit above the planet); handled defensively without wrapping.
 */
function transferGeometry(a: Vec2, b: Vec2, floor: number): { pathLength: number; minRadius: number } {
  const straight = Math.hypot(b.x - a.x, b.y - a.y)
  const segMin = segmentMinRadius(a, b)
  const ra = Math.hypot(a.x, a.y)
  const rb = Math.hypot(b.x, b.y)
  if (segMin >= floor) return { pathLength: straight, minRadius: segMin }
  if (ra <= floor || rb <= floor) return { pathLength: straight, minRadius: Math.max(floor, segMin) }
  // Taut-string detour around a disk of radius `floor`.
  const tangA = Math.sqrt(Math.max(0, ra * ra - floor * floor))
  const tangB = Math.sqrt(Math.max(0, rb * rb - floor * floor))
  const cosAB = Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / (ra * rb)))
  const angAB = Math.acos(cosAB)
  const arc = Math.max(0, angAB - Math.acos(floor / ra) - Math.acos(floor / rb))
  return { pathLength: tangA + tangB + floor * arc, minRadius: floor }
}

/**
 * Burn kinematics for covering `pathLength` at the envelope's acceleration and cruise
 * speed: a trapezoidal accelerate→cruise→brake profile when the path is long enough to
 * reach cruise, otherwise a triangular accelerate→brake profile. Returns the travel ETA,
 * total burn fuel (split evenly between departure and brake), and the brake distance.
 */
function burnKinematics(
  pathLength: number,
  env: ManeuverEnvelope,
): { eta: number; thrusterFuel: number; brakeDist: number } {
  const cs = env.cruiseSpeed
  const a = env.thrustAccel
  const fullDist = (cs * cs) / a // accel distance + brake distance at full cruise
  if (pathLength >= fullDist) {
    const burnTime = cs / a
    return {
      eta: pathLength / cs + burnTime,
      thrusterFuel: env.thrusterDrainPerSec * 2 * burnTime,
      brakeDist: (cs * cs) / (2 * a),
    }
  }
  const peak = Math.sqrt(a * pathLength)
  const halfTime = peak / a
  return {
    eta: 2 * halfTime,
    thrusterFuel: env.thrusterDrainPerSec * 2 * halfTime,
    brakeDist: pathLength / 2,
  }
}

/** A fresh, well-defined infeasible leg (no shared mutable state — the planner is pure). */
function infeasibleLeg(): ManeuverLeg {
  return {
    eta: Infinity,
    thrusterFuel: Infinity,
    rcs: Infinity,
    departureBurn: Infinity,
    brakeBurn: Infinity,
    minRadius: 0,
    brakePoint: { radius: 0, phase: 0 },
    errorBound: Infinity,
  }
}

/**
 * Plan and price one burn-coast-burn leg from `from` to a target moving at `targetRate`.
 * The aim point leads the target by its Keplerian advance over the (co-solved) ETA — the
 * same lead model as `leadInterceptStep` — found by a few fixed-point iterations. The
 * transfer respects the min-radius `floor`; the predicted brake-point sits `brakeDist`
 * short of the aim point along the approach. A non-positive cruise speed or acceleration
 * yields a well-defined infeasible leg rather than a divide-by-zero.
 */
export function planManeuverLeg(
  from: OrbitalElements,
  target: OrbitalElements,
  targetRate: number,
  env: ManeuverEnvelope,
  floor: number,
): ManeuverLeg {
  if (env.cruiseSpeed <= 0 || env.thrustAccel <= 0) return infeasibleLeg()

  const here = toCartesian(from)
  let eta = 0
  let geom = { pathLength: 0, minRadius: floor }
  let kin = { eta: 0, thrusterFuel: 0, brakeDist: 0 }
  let aim: OrbitalElements = target
  for (let i = 0; i < 6; i++) {
    aim = { radius: target.radius, phase: target.phase + targetRate * eta }
    geom = transferGeometry(here, toCartesian(aim), floor)
    kin = burnKinematics(geom.pathLength, env)
    eta = kin.eta
  }

  const aimC = toCartesian(aim)
  const dx = aimC.x - here.x
  const dy = aimC.y - here.y
  const chord = Math.hypot(dx, dy)
  const back = Math.min(kin.brakeDist, chord)
  const brakePoint =
    chord > 1e-9
      ? fromCartesian(aimC.x - (dx / chord) * back, aimC.y - (dy / chord) * back)
      : aim
  const rcs = geom.pathLength > 1e-6 ? env.rcsDrainPerSec * env.rcsSecondsPerLeg : 0

  return {
    eta,
    thrusterFuel: kin.thrusterFuel,
    rcs,
    departureBurn: kin.thrusterFuel / 2,
    brakeBurn: kin.thrusterFuel / 2,
    minRadius: geom.minRadius,
    brakePoint,
    errorBound: eta * Math.abs(targetRate) * target.radius,
  }
}

/**
 * Plan and price a full trip: the outbound leg to the target (what the dispatcher's cost
 * function reads) plus a round-trip feasibility check that the ship, once at the target,
 * still retains enough thruster (above its emergency reserve) and RCS to reach the nearest
 * refuel point (review Finding 2 — one-way reachability can strand a ship). The refuel
 * leg starts from the target's *predicted arrival* elements; the refuel point's own motion
 * is derived from `k` and is second-order for feasibility (absorbed by the error bound).
 */
export function planManeuver(
  ship: OrbitalElements,
  target: OrbitalElements,
  targetRate: number,
  refuel: OrbitalElements,
  env: ManeuverEnvelope,
  floor: number,
  k: number,
): ManeuverPlan {
  const outbound = planManeuverLeg(ship, target, targetRate, env, floor)
  const arrival: OrbitalElements = {
    radius: target.radius,
    phase: target.phase + targetRate * outbound.eta,
  }
  const returnLeg = planManeuverLeg(arrival, refuel, keplerianRate(refuel.radius, k), env, floor)

  const thrusterNeeded = outbound.thrusterFuel + returnLeg.thrusterFuel
  const rcsNeeded = outbound.rcs + returnLeg.rcs
  const workingThruster = env.thrusterFuel - env.emergencyReserve
  const feasible =
    Number.isFinite(thrusterNeeded) &&
    Number.isFinite(rcsNeeded) &&
    workingThruster >= thrusterNeeded &&
    env.rcs >= rcsNeeded

  return {
    eta: outbound.eta,
    thrusterFuel: outbound.thrusterFuel,
    rcs: outbound.rcs,
    feasible,
    errorBound: outbound.errorBound,
    minRadius: Math.min(outbound.minRadius, returnLeg.minRadius),
    brakePoint: outbound.brakePoint,
    departureBurn: outbound.departureBurn,
    brakeBurn: outbound.brakeBurn,
    outbound,
    returnLeg,
  }
}

/** The dispatch-facing cost of a full assignment trip and its round-trip feasibility (WI 756). */
export interface TripCost {
  eta: number          // total outbound time-to-reach (fetch leg + delivery leg, when fetching)
  thrusterFuel: number // total outbound thruster fuel
  rcs: number          // total outbound RCS
  feasible: boolean    // round-trip reachable over the whole (possibly composed) trip
  errorBound: number   // positional uncertainty of the delivery arrival (WI 757 hysteresis input)
}

/**
 * Price an assignment trip for the value-based dispatcher (WI 756). When `viaBase` is null the
 * trip is the single outbound leg ship→target and this is exactly `planManeuver`. When `viaBase`
 * is provided (the ship must fetch a consumable — a miner or scanner — from the base first), the
 * trip is composed ship→base→target: the fetch leg's fuel/RCS are consumed *before* the delivery
 * leg's own round-trip feasibility is evaluated, so a fetch that would strand the ship reads as
 * infeasible. This is how "prefer a ship already carrying the consumable" emerges from cost —
 * the single-leg case is strictly cheaper than the composed two-leg case (review Finding 2).
 */
export function planTrip(
  ship: OrbitalElements,
  target: OrbitalElements,
  targetRate: number,
  refuel: OrbitalElements,
  env: ManeuverEnvelope,
  floor: number,
  k: number,
  viaBase: OrbitalElements | null,
): TripCost {
  if (viaBase === null) {
    const plan = planManeuver(ship, target, targetRate, refuel, env, floor, k)
    return { eta: plan.eta, thrusterFuel: plan.thrusterFuel, rcs: plan.rcs, feasible: plan.feasible, errorBound: plan.errorBound }
  }

  const baseRate = keplerianRate(viaBase.radius, k)
  const fetch = planManeuverLeg(ship, viaBase, baseRate, env, floor)
  const baseArrival: OrbitalElements = { radius: viaBase.radius, phase: viaBase.phase + baseRate * fetch.eta }
  // Delivery + round-trip planned on the fuel/RCS remaining after the fetch leg.
  const afterFetch: ManeuverEnvelope = {
    ...env,
    thrusterFuel: env.thrusterFuel - fetch.thrusterFuel,
    rcs: env.rcs - fetch.rcs,
  }
  const deliver = planManeuver(baseArrival, target, targetRate, refuel, afterFetch, floor, k)
  const feasible =
    Number.isFinite(fetch.eta) &&
    Number.isFinite(fetch.thrusterFuel) &&
    Number.isFinite(fetch.rcs) &&
    deliver.feasible
  return {
    eta: fetch.eta + deliver.eta,
    thrusterFuel: fetch.thrusterFuel + deliver.thrusterFuel,
    rcs: fetch.rcs + deliver.rcs,
    feasible,
    errorBound: deliver.errorBound, // uncertainty is dominated by the (moving) task-arrival leg
  }
}
