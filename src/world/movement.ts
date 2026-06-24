import { SIZE_CONFIGS, type SizeCategory } from './worldConfig'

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
