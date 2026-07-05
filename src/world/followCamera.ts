// Pure follow-camera step (WI 845): keep the focused camera locked onto its subject as the subject
// travels its Keplerian orbit. Phaser-free and deterministic so the anti-lag contract is unit-testable
// and independent of the exact tuning numbers. The scene (SpaceScene) owns the camera-centre vector and
// calls `stepFollowCamera` each frame, then `centerOn(center)`.
//
// The old follow used Phaser's `startFollow(target, false, 0.12, 0.12)`. A constant lerp < 1 settles at
// a persistent offset *behind* a constant-speed (orbiting) target, so the subject trails and drifts.
// This module instead hard-locks the camera onto the subject in steady state (zero lag at any speed),
// while preserving a brief, time-boxed acquisition glide so selecting a new subject does not snap.
//
// Behaviour:
//   - Locked  -> centre == target exactly, every frame, for any target motion (the anti-lag guarantee).
//   - Unlocked (acquiring) -> ease the centre toward the (moving) target by `lerp` each frame; once the
//     gap is within `epsilon` OR the accumulated acquisition time reaches `maxMs`, switch to locked and
//     centre exactly on the target. The epsilon/time-cap pair guarantees acquisition always terminates,
//     even for a subject fleeing faster than the glide can close.

export interface Vec2 {
  readonly x: number
  readonly y: number
}

export interface FollowCameraState {
  /** Once true, the camera centres exactly on the subject every frame (steady-state lock). */
  readonly locked: boolean
  /** Accumulated acquisition time (ms); only meaningful while unlocked. */
  readonly elapsedMs: number
}

export interface FollowCameraConfig {
  /** Fraction of the remaining gap closed per frame while acquiring (0..1). */
  readonly lerp: number
  /** Lock once the acquisition gap is within this many world px of the subject. */
  readonly epsilon: number
  /** Lock once acquisition has run this long (ms), regardless of gap (termination guarantee). */
  readonly maxMs: number
}

/** Per-frame gap closed during the acquisition glide. */
export const FOLLOW_ACQUIRE_LERP = 0.18
/** World-px gap at or under which acquisition locks (sub-pixel residual after the glide). */
export const FOLLOW_LOCK_EPSILON = 0.5
/** Acquisition glide window (ms); after this the camera locks even if the subject is still fleeing. */
export const FOLLOW_ACQUIRE_MAX_MS = 600

export const DEFAULT_FOLLOW_CONFIG: FollowCameraConfig = {
  lerp: FOLLOW_ACQUIRE_LERP,
  epsilon: FOLLOW_LOCK_EPSILON,
  maxMs: FOLLOW_ACQUIRE_MAX_MS,
}

/** Fresh acquisition state: unlocked, no elapsed glide time. Reset on every new focus. */
export function initialFollowState(): FollowCameraState {
  return { locked: false, elapsedMs: 0 }
}

export interface FollowStep {
  readonly center: Vec2
  readonly state: FollowCameraState
}

/**
 * Advance the follow camera one frame. Returns the next camera centre and the next follow state.
 * `center` is the camera's current world centre, `target` the subject's current world position, and
 * `dtMs` the frame delta in milliseconds.
 */
export function stepFollowCamera(
  state: FollowCameraState,
  center: Vec2,
  target: Vec2,
  dtMs: number,
  cfg: FollowCameraConfig = DEFAULT_FOLLOW_CONFIG,
): FollowStep {
  // Steady-state lock: the subject's live position IS the camera centre, with no residual offset,
  // at any subject velocity. This is the whole point — no trailing, no drift (Behaviors 1, 6).
  if (state.locked) {
    return { center: { x: target.x, y: target.y }, state }
  }

  const dx = target.x - center.x
  const dy = target.y - center.y
  const dist = Math.hypot(dx, dy)
  const elapsedMs = state.elapsedMs + dtMs

  // Acquisition terminates when the gap is closed (epsilon) or the window elapses (fast-fleeing
  // subject). Snap exactly onto the target on lock so there is no residual offset (Behaviors 4, 5).
  if (dist <= cfg.epsilon || elapsedMs >= cfg.maxMs) {
    return { center: { x: target.x, y: target.y }, state: { locked: true, elapsedMs } }
  }

  // Glide: close a fixed fraction of the remaining gap this frame (Behaviors 2, 3).
  const t = Math.min(1, Math.max(0, cfg.lerp))
  return {
    center: { x: center.x + dx * t, y: center.y + dy * t },
    state: { locked: false, elapsedMs },
  }
}
