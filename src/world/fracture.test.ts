import { describe, it, expect } from 'vitest'
import {
  fractureChildren,
  FRACTURE_MIN_CHILDREN,
  FRACTURE_MAX_CHILDREN,
  FRACTURE_DEBRIS_FRACTION,
  type FractureParent,
} from './fracture'
import { asteroidRadius } from './movement'
import { isGrippableRadius } from './minerRig'
import type { Composition } from './composition'

const comp: Composition = { iron: 0.7, ice: 0.1, silicates: 0.15, 'rare-metals': 0.05 }

const parent = (over: Partial<FractureParent> = {}): FractureParent => ({
  id: 'parent-xyz',
  orbitalRadius: 2200,
  orbitalAngle: 1.0,
  resourceType: 'iron',
  composition: comp,
  currentQuantity: 800,
  ...over,
})

const expectedTotal = (q: number): number => Math.round(q * (1 - FRACTURE_DEBRIS_FRACTION))

describe('fractureChildren — counts and value conservation', () => {
  it('spawns between MIN and MAX children', () => {
    for (let seed = 0; seed < 50; seed++) {
      const kids = fractureChildren(parent(), seed)
      expect(kids.length).toBeGreaterThanOrEqual(FRACTURE_MIN_CHILDREN)
      expect(kids.length).toBeLessThanOrEqual(FRACTURE_MAX_CHILDREN)
    }
  })

  it('conserves parent quantity minus the debris fraction, exactly', () => {
    for (let seed = 0; seed < 50; seed++) {
      const kids = fractureChildren(parent({ currentQuantity: 950 }), seed)
      const sum = kids.reduce((s, k) => s + k.currentQuantity, 0)
      expect(sum).toBe(expectedTotal(950))
    }
  })

  it('conserves exactly across small quantities and many seeds (rounding-drift guard)', () => {
    for (let q = 3; q <= 40; q++) {
      for (let seed = 0; seed < 20; seed++) {
        const kids = fractureChildren(parent({ currentQuantity: q }), seed)
        const sum = kids.reduce((s, k) => s + k.currentQuantity, 0)
        expect(sum).toBe(expectedTotal(q))
        for (const k of kids) expect(k.currentQuantity).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('gives every child currentQuantity === maxQuantity and >= 1', () => {
    const kids = fractureChildren(parent(), 7)
    for (const k of kids) {
      expect(k.currentQuantity).toBe(k.maxQuantity)
      expect(k.currentQuantity).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('fractureChildren — child guarantees (R3 + inheritance)', () => {
  it('makes every child grippable (radius <= MAX_GRIPPABLE_ASTEROID_RADIUS)', () => {
    for (let seed = 0; seed < 30; seed++) {
      for (const k of fractureChildren(parent(), seed)) {
        expect(isGrippableRadius(asteroidRadius(k.sizeCategory))).toBe(true)
      }
    }
  })

  it('marks children scanned/known, non-company, and inherits composition + resourceType', () => {
    const kids = fractureChildren(parent(), 3)
    for (const k of kids) {
      expect(k.scanned).toBe(true)
      expect(k.isCompany).toBe(false)
      expect(k.resourceType).toBe('iron')
      expect(k.composition).toEqual(comp)
      // inherited composition is a copy, not the same reference
      expect(k.composition).not.toBe(comp)
    }
  })

  it('places children on the derived cartesian of their perturbed orbit', () => {
    for (const k of fractureChildren(parent(), 9)) {
      expect(k.x).toBeCloseTo(Math.cos(k.orbitalAngle) * k.orbitalRadius, 6)
      expect(k.y).toBeCloseTo(Math.sin(k.orbitalAngle) * k.orbitalRadius, 6)
    }
  })
})

describe('fractureChildren — determinism and non-stacking (R5)', () => {
  it('is deterministic for the same parent id + seed', () => {
    expect(fractureChildren(parent(), 42).map(k => ({ ...k, id: '' })))
      .toEqual(fractureChildren(parent(), 42).map(k => ({ ...k, id: '' })))
  })

  it('changes layout for a different seed or a different parent id', () => {
    const posKey = (ks: ReturnType<typeof fractureChildren>) => ks.map(k => `${k.orbitalRadius.toFixed(3)}:${k.orbitalAngle.toFixed(4)}`).join('|')
    expect(posKey(fractureChildren(parent(), 1))).not.toBe(posKey(fractureChildren(parent(), 2)))
    expect(posKey(fractureChildren(parent({ id: 'other' }), 1))).not.toBe(posKey(fractureChildren(parent({ id: 'parent-xyz' }), 1)))
  })

  it('gives children distinct positions (no exact overlap)', () => {
    for (let seed = 0; seed < 30; seed++) {
      const kids = fractureChildren(parent(), seed)
      const keys = new Set(kids.map(k => `${k.x},${k.y}`))
      expect(keys.size).toBe(kids.length)
    }
  })
})

describe('fractureChildren — low-quantity edge', () => {
  it('never spawns a zero-ore child (N yields to the >= 1 guarantee)', () => {
    const kids = fractureChildren(parent({ currentQuantity: 3 }), 5)
    const sum = kids.reduce((s, k) => s + k.currentQuantity, 0)
    expect(sum).toBe(expectedTotal(3))
    for (const k of kids) expect(k.currentQuantity).toBeGreaterThanOrEqual(1)
    expect(kids.length).toBeGreaterThanOrEqual(1)
  })
})
