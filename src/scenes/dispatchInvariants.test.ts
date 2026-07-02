import { describe, it, expect } from 'vitest'
import { checkNoUnnecessaryIdleness, checkNoStranding } from './dispatchInvariants'

describe('checkNoUnnecessaryIdleness (WI 759)', () => {
  it('flags a still-idle ship that could serve an open task', () => {
    const v = checkNoUnnecessaryIdleness(['s1'], [{ key: 't1', feasibleShipIds: ['s1'] }])
    expect(v).toHaveLength(1)
    expect(v[0]).toContain('s1')
    expect(v[0]).toContain('t1')
  })

  it('is silent when no idle ship is feasible for any open task', () => {
    // s1 idle but not feasible for t1; s2 feasible but not idle (busy).
    expect(checkNoUnnecessaryIdleness(['s1'], [{ key: 't1', feasibleShipIds: ['s2'] }])).toEqual([])
  })

  it('does not flag economic abandonment (task feasible for no ship)', () => {
    expect(checkNoUnnecessaryIdleness(['s1'], [{ key: 'stranded', feasibleShipIds: [] }])).toEqual([])
  })

  it('flags each idle-serviceable pairing', () => {
    const v = checkNoUnnecessaryIdleness(
      ['s1', 's2'],
      [{ key: 't1', feasibleShipIds: ['s1', 's3'] }, { key: 't2', feasibleShipIds: ['s2'] }],
    )
    expect(v).toHaveLength(2)
  })

  it('is silent with no ships or no tasks', () => {
    expect(checkNoUnnecessaryIdleness([], [{ key: 't', feasibleShipIds: ['x'] }])).toEqual([])
    expect(checkNoUnnecessaryIdleness(['s'], [])).toEqual([])
  })
})

describe('checkNoStranding (WI 759)', () => {
  const ship = (over: Partial<Parameters<typeof checkNoStranding>[0][number]> = {}) => ({
    id: 's', idle: true, awayFromBase: true, shouldReturn: true, returning: false, ...over,
  })

  it('flags an idle, away-from-base ship that should have returned but did not', () => {
    const v = checkNoStranding([ship()])
    expect(v).toHaveLength(1)
    expect(v[0]).toContain('s')
  })

  it('does not flag a loitering ship with an affordable return (shouldReturn false)', () => {
    expect(checkNoStranding([ship({ shouldReturn: false })])).toEqual([])
  })

  it('does not flag a ship already returning', () => {
    expect(checkNoStranding([ship({ returning: true })])).toEqual([])
  })

  it('does not flag a busy (non-idle) ship, nor one near base', () => {
    expect(checkNoStranding([ship({ idle: false })])).toEqual([])
    expect(checkNoStranding([ship({ awayFromBase: false })])).toEqual([])
  })

  it('is silent for no ships', () => {
    expect(checkNoStranding([])).toEqual([])
  })
})
