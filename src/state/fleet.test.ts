import { describe, it, expect } from 'vitest'
import { Fleet, DEFAULT_OWNER, withOwnerDefault, type FleetMember } from './fleet'

// Plain stand-ins for Ship / AutoMiner — the registry only needs { id, owner }.
const ship = (id: string, owner = DEFAULT_OWNER): FleetMember => ({ id, owner })
const miner = (id: string, owner = DEFAULT_OWNER): FleetMember => ({ id, owner })

describe('Fleet registry (WI 754)', () => {
  it('registers and looks up ships and miners by id', () => {
    const f = new Fleet<FleetMember, FleetMember>()
    f.registerShip(ship('s1'))
    f.registerMiner(miner('m1'))
    expect(f.getShip('s1')?.id).toBe('s1')
    expect(f.getMiner('m1')?.id).toBe('m1')
    expect(f.getShip('nope')).toBeUndefined()
    expect(f.shipCount).toBe(1)
    expect(f.minerCount).toBe(1)
  })

  it('deregisters an entity so it is no longer present', () => {
    const f = new Fleet<FleetMember, FleetMember>()
    f.registerShip(ship('s1'))
    f.registerShip(ship('s2'))
    f.deregisterShip('s1')
    expect(f.getShip('s1')).toBeUndefined()
    expect(f.allShips().map(s => s.id)).toEqual(['s2'])
    expect(f.shipCount).toBe(1)
  })

  it('re-registering the same id replaces, not duplicates (idempotent key)', () => {
    const f = new Fleet<FleetMember, FleetMember>()
    f.registerMiner(miner('m1', 'player'))
    f.registerMiner(miner('m1', 'player'))
    expect(f.minerCount).toBe(1)
  })

  it('lists members by owner and excludes other owners', () => {
    const f = new Fleet<FleetMember, FleetMember>()
    f.registerShip(ship('s1', 'player'))
    f.registerShip(ship('s2', 'rival'))
    f.registerMiner(miner('m1', 'player'))
    expect(f.shipsOf('player').map(s => s.id)).toEqual(['s1'])
    expect(f.shipsOf('rival').map(s => s.id)).toEqual(['s2'])
    expect(f.shipsOf('nobody')).toEqual([])
    expect(f.minersOf('player').map(m => m.id)).toEqual(['m1'])
  })

  it('deregistering an absent id is a no-op', () => {
    const f = new Fleet<FleetMember, FleetMember>()
    f.registerShip(ship('s1'))
    f.deregisterShip('ghost')
    expect(f.shipCount).toBe(1)
  })
})

describe('withOwnerDefault (WI 754 save migration v29 → v30)', () => {
  it('defaults owner on a record that lacks it', () => {
    const out = withOwnerDefault({ id: 's1', name: 'Hauler-01' })
    expect(out.owner).toBe(DEFAULT_OWNER)
    expect(out.id).toBe('s1') // other fields preserved
    expect(out.name).toBe('Hauler-01')
  })

  it('preserves an owner already present (does not overwrite)', () => {
    expect(withOwnerDefault({ id: 'm1', owner: 'rival' }).owner).toBe('rival')
  })

  it('does not mutate the input record', () => {
    const input = { id: 's1' }
    withOwnerDefault(input)
    expect((input as { owner?: string }).owner).toBeUndefined()
  })
})
