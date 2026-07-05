import { describe, it, expect } from 'vitest'
import { Dispatcher, taskKey, type DispatchSnapshot } from './dispatcher'

const OWNER = 'player'

const emptySnap = (): DispatchSnapshot => ({
  mineDesignations: [],
  scanDesignations: [],
  fractureDesignations: [],
  miners: [],
  nets: [],
})

const mine = (asteroidId: string, over = {}) => ({
  asteroidId, owner: OWNER, asteroidExists: true, onCooldown: false, served: false, grippable: true, ...over,
})
const scan = (asteroidId: string, over = {}) => ({
  asteroidId, owner: OWNER, asteroidExists: true, scanned: false, served: false, ...over,
})
const fracture = (asteroidId: string, over = {}) => ({
  asteroidId, owner: OWNER, asteroidExists: true, ungrippable: true, served: false, ...over,
})
const miner = (id: string, over = {}) => ({
  id, owner: OWNER, asteroidId: null as string | null, asteroidExists: false,
  freeOrbitBeaconing: false, actionableAtAsteroid: false, shipEnRouteToAsteroid: false,
  beingRecovered: false, ...over,
})
const net = (id: string, over = {}) => ({
  id, owner: OWNER, collectable: true, beingCollected: false, ...over,
})

describe('Dispatcher.reconcile — task generation (WI 755)', () => {
  it('emits a mine task for a queued designation whose asteroid exists and is off cooldown', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), mineDesignations: [mine('a1')] })
    expect(d.openTasks()).toEqual([{ key: taskKey(OWNER, 'mine', 'a1'), kind: 'mine', owner: OWNER, targetId: 'a1' }])
  })

  it('suppresses a mine task that is on cooldown, served, or whose asteroid is gone', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), mineDesignations: [
      mine('a1', { onCooldown: true }),
      mine('a2', { served: true }),
      mine('a3', { asteroidExists: false }),
    ] })
    expect(d.taskCount).toBe(0)
  })

  it('suppresses a mine task for an ungrippable (large) asteroid but not a grippable one (WI 838)', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), mineDesignations: [
      mine('a1', { grippable: false }), // large → gated, needs fracture first
      mine('a2'),                       // grippable → normal mine task
    ] })
    expect(d.openTasks().map(t => t.targetId)).toEqual(['a2'])
  })

  it('emits a scan task only for an unscanned, unserved, existing asteroid', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), scanDesignations: [
      scan('a1'),
      scan('a2', { scanned: true }),
      scan('a3', { served: true }),
    ] })
    expect(d.openTasks().map(t => t.targetId)).toEqual(['a1'])
  })

  it('emits a fracture task only for an ungrippable, unserved, existing asteroid (WI 840)', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), fractureDesignations: [
      fracture('a1'),                          // ungrippable + unserved + exists → task
      fracture('a2', { ungrippable: false }),  // grippable → mine it, not fracture
      fracture('a3', { served: true }),        // a charge-hauler already en route
      fracture('a4', { asteroidExists: false }),
    ] })
    expect(d.openTasks()).toEqual([{ key: taskKey(OWNER, 'fracture', 'a1'), kind: 'fracture', owner: OWNER, targetId: 'a1' }])
  })

  it('recover: free-orbit beaconing miner keys on the miner; asteroid miner keys on the asteroid', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), miners: [
      miner('m1', { freeOrbitBeaconing: true }),
      miner('m2', { asteroidId: 'a9', asteroidExists: true, actionableAtAsteroid: true }),
    ] })
    const keys = d.openTasks().map(t => t.targetId)
    expect(keys).toContain('m1') // free-orbit → miner id
    expect(keys).toContain('a9') // asteroid-based → asteroid id
  })

  it('recover: dedups multiple actionable miners on the same asteroid to one task', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), miners: [
      miner('m1', { asteroidId: 'a9', asteroidExists: true, actionableAtAsteroid: true }),
      miner('m2', { asteroidId: 'a9', asteroidExists: true, actionableAtAsteroid: true }),
    ] })
    expect(d.openTasks()).toHaveLength(1)
    expect(d.openTasks()[0].targetId).toBe('a9')
  })

  it('recover: suppressed when a ship is en route, being recovered, or asteroid gone', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), miners: [
      miner('m1', { freeOrbitBeaconing: true, beingRecovered: true }),
      miner('m2', { asteroidId: 'a9', asteroidExists: true, actionableAtAsteroid: true, shipEnRouteToAsteroid: true }),
      miner('m3', { asteroidId: 'gone', asteroidExists: false, actionableAtAsteroid: true }),
    ] })
    expect(d.taskCount).toBe(0)
  })

  it('emits a collect-net task only when collectable and not already being collected', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), nets: [
      net('n1'),
      net('n2', { collectable: false }),
      net('n3', { beingCollected: true }),
    ] })
    expect(d.openTasks().map(t => t.targetId)).toEqual(['n1'])
  })

  it('orders open tasks by source priority: mine -> scan -> fracture -> recover -> collect-net', () => {
    const d = new Dispatcher()
    d.reconcile({
      mineDesignations: [mine('a1')],
      scanDesignations: [scan('a2')],
      fractureDesignations: [fracture('a5')],
      miners: [miner('m1', { freeOrbitBeaconing: true })],
      nets: [net('n1')],
    })
    expect(d.openTasks().map(t => t.kind)).toEqual(['mine', 'scan', 'fracture', 'recover', 'collect-net'])
  })

  it('re-running reconcile drops tasks no longer backed by world state (sweep authoritative)', () => {
    const d = new Dispatcher()
    d.reconcile({ ...emptySnap(), mineDesignations: [mine('a1')] })
    expect(d.taskCount).toBe(1)
    d.reconcile(emptySnap())
    expect(d.taskCount).toBe(0)
  })
})

describe('Dispatcher intake + dedup (WI 755)', () => {
  it('notify then reconcile of the same (owner,kind,target) yields one task, not two', () => {
    const d = new Dispatcher()
    d.notify(OWNER, 'mine', 'a1')
    d.reconcile({ ...emptySnap(), mineDesignations: [mine('a1')] })
    expect(d.taskCount).toBe(1)
    expect(d.openTasks()[0].targetId).toBe('a1')
  })

  it('cancel removes a notified task', () => {
    const d = new Dispatcher()
    d.notify(OWNER, 'scan', 'a5')
    expect(d.taskCount).toBe(1)
    d.cancel(OWNER, 'scan', 'a5')
    expect(d.taskCount).toBe(0)
  })

  it('a notified task not backed by world state is dropped on the next reconcile', () => {
    const d = new Dispatcher()
    d.notify(OWNER, 'mine', 'ghost')
    d.reconcile(emptySnap())
    expect(d.taskCount).toBe(0)
  })
})
