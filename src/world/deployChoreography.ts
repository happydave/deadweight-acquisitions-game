// Pure geometry/timing for the WI 745 scripted deploy delivery. During the deploy window the
// scene layers this transform on top of the hauler's asteroid-relative parked orbit point: a
// lunge toward the rock (burn-in), an aside as the carried miner smacks into the surface and
// releases, a flip (retrograde), and a settle back to the parked point. No physics law here —
// the maneuver executor is untouched; this is the felt delivery, gated to the window, and the
// offset is ~0 at the start and end so it layers cleanly on the park. Phaser-free and unit-tested.

/** Total sequence length (seconds). Playtest-tunable feel knob. */
export const DEPLOY_SEQ_DURATION = 1.6
/** Lunge reach toward the asteroid (world px). */
export const DEPLOY_LUNGE_DIST = 10
/** Lateral aside translation (world px). */
export const DEPLOY_ASIDE_DIST = 12

// Phase boundaries as fractions of the total duration.
const LUNGE_END = 0.3
const ASIDE_END = 0.55
const FLIP_END = 0.8

export type DeployPhase = 'lunge' | 'aside' | 'flip' | 'settle' | 'done'

export interface DeployTransform {
  /** Offset (world px) to add to the parked orbit point. */
  dx: number
  dy: number
  /** Scripted hull heading (degrees, 0 = east). */
  headingDeg: number
  phase: DeployPhase
  done: boolean
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2)

/**
 * The hauler's scripted offset and heading at `elapsed` seconds into the deploy window. `inward`
 * is the angle (radians) from the hauler toward the asteroid centre captured at deploy start;
 * the lunge goes inward, the aside goes perpendicular, the flip rotates the hull to face outward,
 * and the settle eases the offset back to zero. Deterministic.
 */
export function deployTransform(elapsed: number, inward: number): DeployTransform {
  const inX = Math.cos(inward)
  const inY = Math.sin(inward)
  const perpX = -inY
  const perpY = inX
  const inwardDeg = (inward * 180) / Math.PI
  const outwardDeg = inwardDeg + 180

  const f = elapsed / DEPLOY_SEQ_DURATION
  if (f >= 1) return { dx: 0, dy: 0, headingDeg: outwardDeg, phase: 'done', done: true }

  let lunge = 0
  let aside = 0
  let headingDeg = inwardDeg
  let phase: DeployPhase

  if (f < LUNGE_END) {
    phase = 'lunge'
    lunge = easeInOut(clamp01(f / LUNGE_END)) * DEPLOY_LUNGE_DIST
  } else if (f < ASIDE_END) {
    phase = 'aside'
    lunge = DEPLOY_LUNGE_DIST
    aside = easeInOut(clamp01((f - LUNGE_END) / (ASIDE_END - LUNGE_END))) * DEPLOY_ASIDE_DIST
  } else if (f < FLIP_END) {
    phase = 'flip'
    lunge = DEPLOY_LUNGE_DIST
    aside = DEPLOY_ASIDE_DIST
    headingDeg = inwardDeg + 180 * easeInOut(clamp01((f - ASIDE_END) / (FLIP_END - ASIDE_END)))
  } else {
    phase = 'settle'
    const s = 1 - easeInOut(clamp01((f - FLIP_END) / (1 - FLIP_END)))
    lunge = DEPLOY_LUNGE_DIST * s
    aside = DEPLOY_ASIDE_DIST * s
    headingDeg = outwardDeg
  }

  return {
    dx: inX * lunge + perpX * aside,
    dy: inY * lunge + perpY * aside,
    headingDeg,
    phase,
    done: false,
  }
}
