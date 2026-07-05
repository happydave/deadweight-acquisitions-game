import { describe, it, expect } from 'vitest'
import {
  stepFollowCamera,
  initialFollowState,
  DEFAULT_FOLLOW_CONFIG,
  FOLLOW_LOCK_EPSILON,
  FOLLOW_ACQUIRE_MAX_MS,
  type FollowCameraState,
  type Vec2,
} from './followCamera'

const FRAME = 1000 / 60 // ~16.7 ms

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

describe('stepFollowCamera', () => {
  // Behavior 1: a locked state centres exactly on the target regardless of current centre / distance.
  it('locked returns the target exactly, from any centre', () => {
    const locked: FollowCameraState = { locked: true, elapsedMs: 999 }
    for (const [cx, cy, tx, ty] of [
      [0, 0, 0, 0],
      [-500, 300, 500, -300],
      [1e6, -1e6, 1, 1],
    ]) {
      const step = stepFollowCamera(locked, { x: cx, y: cy }, { x: tx, y: ty }, FRAME)
      expect(step.center).toEqual({ x: tx, y: ty })
      expect(step.state.locked).toBe(true)
    }
  })

  // Behavior 2: from far, one step moves partway (strictly between) and stays unlocked.
  it('glides partway toward a far target on the first step and stays unlocked', () => {
    const center = { x: 0, y: 0 }
    const target = { x: 1000, y: 0 }
    const step = stepFollowCamera(initialFollowState(), center, target, FRAME)
    expect(step.state.locked).toBe(false)
    // Strictly between current and target.
    expect(step.center.x).toBeGreaterThan(center.x)
    expect(step.center.x).toBeLessThan(target.x)
    // Exactly the configured fraction of the gap.
    expect(step.center.x).toBeCloseTo(1000 * DEFAULT_FOLLOW_CONFIG.lerp, 6)
    expect(step.state.elapsedMs).toBeCloseTo(FRAME, 6)
  })

  // Behavior 3: repeated steps toward a stationary far target reduce the gap monotonically and lock
  // within a bounded number of frames, centred exactly on the target.
  it('converges monotonically and locks on a stationary target', () => {
    const target = { x: 800, y: -600 }
    let state = initialFollowState()
    let center: Vec2 = { x: 0, y: 0 }
    let prevGap = dist(center, target)
    let locked = false
    for (let i = 0; i < 240; i++) {
      const step = stepFollowCamera(state, center, target, FRAME)
      const gap = dist(step.center, target)
      expect(gap).toBeLessThanOrEqual(prevGap + 1e-9) // monotone non-increasing
      prevGap = gap
      state = step.state
      center = step.center
      if (state.locked) { locked = true; break }
    }
    expect(locked).toBe(true)
    expect(center).toEqual(target)
  })

  // Behavior 4: an unlocked centre already within epsilon of the target locks and centres exactly.
  it('locks immediately when already within epsilon', () => {
    const target = { x: 100, y: 100 }
    const center = { x: 100 + FOLLOW_LOCK_EPSILON / 2, y: 100 } // inside epsilon
    const step = stepFollowCamera(initialFollowState(), center, target, FRAME)
    expect(step.state.locked).toBe(true)
    expect(step.center).toEqual(target)
  })

  // Behavior 5: acquisition locks once the time cap is reached even if the gap is never closed
  // (subject fleeing faster than the glide can catch). Guarantees termination.
  it('locks at the time cap for a subject fleeing faster than the glide', () => {
    let state = initialFollowState()
    let center: Vec2 = { x: 0, y: 0 }
    let target: Vec2 = { x: 0, y: 0 }
    const fleeStep = 100000 // world px/frame — far outruns the 18%/frame glide
    let locked = false
    let frames = 0
    for (let i = 0; i < 1000; i++) {
      target = { x: target.x + fleeStep, y: 0 }
      const step = stepFollowCamera(state, center, target, FRAME)
      state = step.state
      center = step.center
      frames++
      if (state.locked) { locked = true; break }
    }
    expect(locked).toBe(true)
    // Bounded by the acquisition window.
    expect(frames * FRAME).toBeGreaterThanOrEqual(FOLLOW_ACQUIRE_MAX_MS)
    expect(frames * FRAME).toBeLessThan(FOLLOW_ACQUIRE_MAX_MS + FRAME + 1e-6)
    // On lock, centred exactly on the (current) subject — no residual offset.
    expect(center).toEqual(target)
  })

  // Behavior 6: once locked, the centre stays exactly on a target that moves an arbitrary amount each
  // frame — no accumulated lag (the core anti-drift guarantee for a fast/curved orbit).
  it('stays exactly centred on a moving target once locked', () => {
    let state: FollowCameraState = { locked: true, elapsedMs: FOLLOW_ACQUIRE_MAX_MS }
    let center: Vec2 = { x: 0, y: 0 }
    for (let i = 0; i < 500; i++) {
      // Arbitrary large, curved motion.
      const target = { x: Math.cos(i * 0.3) * (200 + i * 5), y: Math.sin(i * 0.3) * (200 + i * 5) }
      const step = stepFollowCamera(state, center, target, FRAME)
      expect(step.center).toEqual(target) // zero lag, every frame
      state = step.state
      center = step.center
    }
  })

  // Guard: a zero-distance target (subject at centre) locks rather than dithering.
  it('locks when the target coincides with the centre', () => {
    const p = { x: 42, y: -7 }
    const step = stepFollowCamera(initialFollowState(), p, p, FRAME)
    expect(step.state.locked).toBe(true)
    expect(step.center).toEqual(p)
  })
})
