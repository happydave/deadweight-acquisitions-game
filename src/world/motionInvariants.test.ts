import { describe, it, expect } from 'vitest'
import { checkMotion, type MotionEntity, type Point } from './motionInvariants'

const prevOf = (entries: [string, Point][]): Map<string, Point> => new Map(entries)

describe('checkMotion', () => {
  it('flags a visible entity that has not moved since its prior sample', () => {
    const prev = prevOf([['s1', { x: 100, y: 100 }]])
    const ents: MotionEntity[] = [{ id: 's1', kind: 'ship', x: 100, y: 100 }]
    const v = checkMotion(ents, prev, 1)
    expect(v).toHaveLength(1)
    expect(v[0]).toContain('s1')
    expect(v[0]).toContain('ship')
  })

  it('passes an entity that has moved beyond epsilon', () => {
    const prev = prevOf([['s1', { x: 100, y: 100 }]])
    const ents: MotionEntity[] = [{ id: 's1', kind: 'ship', x: 140, y: 100 }]
    expect(checkMotion(ents, prev, 1)).toHaveLength(0)
  })

  it('skips an entity with no prior sample (newly created/revealed)', () => {
    const ents: MotionEntity[] = [{ id: 'new', kind: 'miner', x: 0, y: 0 }]
    expect(checkMotion(ents, new Map(), 1)).toHaveLength(0)
  })

  it('treats epsilon as the freeze threshold', () => {
    const prev = prevOf([['n1', { x: 0, y: 0 }]])
    expect(checkMotion([{ id: 'n1', kind: 'net', x: 0.5, y: 0 }], prev, 1)).toHaveLength(1) // < 1 → frozen
    expect(checkMotion([{ id: 'n1', kind: 'net', x: 2, y: 0 }], prev, 1)).toHaveLength(0)   // ≥ 1 → moving
  })

  it('reports each frozen entity independently', () => {
    const prev = prevOf([['a', { x: 0, y: 0 }], ['b', { x: 5, y: 5 }]])
    const ents: MotionEntity[] = [
      { id: 'a', kind: 'ship', x: 0, y: 0 },   // frozen
      { id: 'b', kind: 'miner', x: 80, y: 5 }, // moved
    ]
    const v = checkMotion(ents, prev, 1)
    expect(v).toHaveLength(1)
    expect(v[0]).toContain('a')
  })
})
