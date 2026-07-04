import { describe, it, expect } from 'vitest'
import {
  DEPLOY_SEQ_DURATION,
  DEPLOY_LUNGE_DIST,
  DEPLOY_ASIDE_DIST,
  deployTransform,
} from './deployChoreography'

const mag = (t: { dx: number; dy: number }): number => Math.hypot(t.dx, t.dy)

describe('deployChoreography — deployTransform', () => {
  const inward = 0 // toward +x, so inward unit = (1,0), perpendicular = (0,1)

  it('starts and ends with ~zero offset so it layers cleanly on the parked point', () => {
    expect(mag(deployTransform(0, inward))).toBeCloseTo(0, 6)
    const end = deployTransform(DEPLOY_SEQ_DURATION, inward)
    expect(end.done).toBe(true)
    expect(mag(end)).toBeCloseTo(0, 6)
    // Just before the end the offset is settling back toward zero.
    expect(mag(deployTransform(DEPLOY_SEQ_DURATION * 0.99, inward))).toBeLessThan(DEPLOY_LUNGE_DIST)
  })

  it('lunges toward the asteroid during the lunge phase', () => {
    const t = deployTransform(DEPLOY_SEQ_DURATION * 0.15, inward)
    expect(t.phase).toBe('lunge')
    expect(t.dx).toBeGreaterThan(0) // moving inward (+x)
    expect(Math.abs(t.dy)).toBeCloseTo(0, 6) // no lateral yet
    expect(t.dx).toBeLessThanOrEqual(DEPLOY_LUNGE_DIST + 1e-6)
  })

  it('adds a lateral aside (and holds the lunge) during the aside phase', () => {
    const t = deployTransform(DEPLOY_SEQ_DURATION * 0.45, inward)
    expect(t.phase).toBe('aside')
    expect(t.dx).toBeCloseTo(DEPLOY_LUNGE_DIST, 6) // lunge held
    expect(Math.abs(t.dy)).toBeGreaterThan(0) // lateral engaged
    expect(Math.abs(t.dy)).toBeLessThanOrEqual(DEPLOY_ASIDE_DIST + 1e-6)
  })

  it('rotates the hull from inward toward outward during the flip phase', () => {
    const t = deployTransform(DEPLOY_SEQ_DURATION * 0.675, inward) // midpoint of flip
    expect(t.phase).toBe('flip')
    expect(t.headingDeg).toBeGreaterThan(0)
    expect(t.headingDeg).toBeLessThan(180)
  })

  it('faces outward and eases the offset back to zero during settle', () => {
    const t = deployTransform(DEPLOY_SEQ_DURATION * 0.9, inward)
    expect(t.phase).toBe('settle')
    expect(t.headingDeg).toBeCloseTo(180, 6) // inward 0° → outward 180°
    expect(mag(t)).toBeLessThan(mag(deployTransform(DEPLOY_SEQ_DURATION * 0.55, inward)))
  })

  it('is deterministic and respects the inward direction', () => {
    expect(deployTransform(0.4, 1.1)).toEqual(deployTransform(0.4, 1.1))
    // For inward = π/2 (+y), the lunge points +y.
    const t = deployTransform(DEPLOY_SEQ_DURATION * 0.15, Math.PI / 2)
    expect(t.dy).toBeGreaterThan(0)
    expect(Math.abs(t.dx)).toBeCloseTo(0, 6)
  })
})
