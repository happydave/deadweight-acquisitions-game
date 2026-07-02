import { describe, it, expect } from 'vitest'
import {
  assignByValue, netPriority, preemptionMargin,
  type Candidate,
} from './dispatchValue'

// Headless dispatch policy sim (WI 759). Exercises the REAL pure primitives (assignByValue,
// netPriority, preemptionMargin) over a plain multi-tick world — no Phaser — to assert multi-ship
// contention, no-thrash under estimate noise, and preemption boundaries. The scene's candidate
// build is thin glue over these primitives; the in-game invariant sweep asserts the same
// guarantees on the live scene.

const CRUISE = 180
const ERR = 40 // representative per-leg positional error bound (world units)
const MARGIN = preemptionMargin(ERR, ERR, CRUISE)

interface SimShip { id: string; assigned: string | null }
interface SimTask { key: string; value: number; etaByShip: Record<string, number> } // absent ⇒ infeasible

/** Build candidates exactly as the scene does: idle ships bid on open tasks with no threshold;
 *  committed ships bid on OTHER open tasks only if they clear the hysteresis margin over their
 *  current task. Noise is added to the priced ETA (the estimator's uncertainty). */
function buildCandidates(
  ships: SimShip[],
  tasks: SimTask[],
  noise: (shipId: string, taskKey: string) => number,
): Candidate[] {
  const byKey = new Map(tasks.map(t => [t.key, t]))
  const assignedKeys = new Set(ships.map(s => s.assigned).filter((k): k is string => k !== null))
  const openTasks = tasks.filter(t => !assignedKeys.has(t.key))
  const out: Candidate[] = []
  for (const ship of ships) {
    for (const t of openTasks) {
      const baseEta = t.etaByShip[ship.id]
      if (baseEta === undefined) continue // infeasible for this ship
      const eta = baseEta + noise(ship.id, t.key)
      if (ship.assigned === null) {
        out.push({ taskKey: t.key, shipId: ship.id, value: t.value, eta, feasible: true })
      } else {
        const a = byKey.get(ship.assigned)!
        const aEta = a.etaByShip[ship.id]! + noise(ship.id, a.key)
        if (netPriority(t.value, eta) - netPriority(a.value, aEta) > MARGIN) {
          out.push({ taskKey: t.key, shipId: ship.id, value: t.value, eta, feasible: true })
        }
      }
    }
  }
  return out
}

function step(ships: SimShip[], tasks: SimTask[], noise: (s: string, t: string) => number) {
  const assignments = assignByValue(buildCandidates(ships, tasks, noise))
  for (const a of assignments) {
    const s = ships.find(x => x.id === a.shipId)!
    s.assigned = a.taskKey // committed ship winning a new task frees its old one (now open)
  }
  return assignments
}

const noNoise = () => 0

describe('dispatch sim — multi-ship contention (WI 759)', () => {
  it('assigns two capable idle ships to two feasible tasks (no idleness, no double-assign)', () => {
    const ships: SimShip[] = [{ id: 's1', assigned: null }, { id: 's2', assigned: null }]
    const tasks: SimTask[] = [
      { key: 't1', value: 50, etaByShip: { s1: 10, s2: 12 } },
      { key: 't2', value: 40, etaByShip: { s1: 11, s2: 10 } },
    ]
    step(ships, tasks, noNoise)
    const assigned = ships.map(s => s.assigned).sort()
    expect(assigned).toEqual(['t1', 't2']) // both ships working, distinct tasks
  })

  it('leaves the surplus ship idle when tasks < ships, serving the two tasks once each', () => {
    const ships: SimShip[] = [
      { id: 's1', assigned: null }, { id: 's2', assigned: null }, { id: 's3', assigned: null },
    ]
    const tasks: SimTask[] = [
      { key: 't1', value: 50, etaByShip: { s1: 10, s2: 10, s3: 10 } },
      { key: 't2', value: 40, etaByShip: { s1: 10, s2: 10, s3: 10 } },
    ]
    step(ships, tasks, noNoise)
    const working = ships.filter(s => s.assigned !== null)
    expect(working).toHaveLength(2)
    expect(new Set(working.map(s => s.assigned)).size).toBe(2) // no double-assignment
  })

  it('does not assign a ship to a task it cannot serve (feasibility gate)', () => {
    const ships: SimShip[] = [{ id: 's1', assigned: null }]
    const tasks: SimTask[] = [{ key: 't1', value: 99, etaByShip: { /* s1 absent ⇒ infeasible */ } }]
    step(ships, tasks, noNoise)
    expect(ships[0].assigned).toBeNull()
  })
})

describe('dispatch sim — no thrash under estimate noise (WI 757/759)', () => {
  it('keeps a committed ship on its task across many noisy ticks when no task decisively beats it', () => {
    const ships: SimShip[] = [{ id: 's1', assigned: 't1' }]
    // t2 is marginally better than t1 in true value, but within the margin.
    const tasks: SimTask[] = [
      { key: 't1', value: 50, etaByShip: { s1: 10 } },
      { key: 't2', value: 51, etaByShip: { s1: 10 } },
    ]
    // Deterministic bounded noise (±10 eta ⇒ ±2.5 net priority, well under the ~8 margin).
    const noise = (tick: number) => (s: string, t: string) =>
      10 * Math.sin(tick * 1.7 + s.length + t.charCodeAt(1))
    let flips = 0
    for (let tick = 0; tick < 60; tick++) {
      const before = ships[0].assigned
      step(ships, tasks, noise(tick))
      if (ships[0].assigned !== before) flips++
    }
    expect(flips).toBe(0) // noise alone never reassigns a committed ship
    expect(ships[0].assigned).toBe('t1')
  })

  it('DOES preempt when a task decisively exceeds the current one beyond the margin', () => {
    const ships: SimShip[] = [{ id: 's1', assigned: 't1' }]
    const tasks: SimTask[] = [
      { key: 't1', value: 50, etaByShip: { s1: 10 } },
      { key: 't2', value: 80, etaByShip: { s1: 10 } }, // +30 value ≫ margin
    ]
    step(ships, tasks, noNoise)
    expect(ships[0].assigned).toBe('t2') // reassigned; t1 is now open again
  })

  it('does not preempt when the gap is under the margin', () => {
    const ships: SimShip[] = [{ id: 's1', assigned: 't1' }]
    const tasks: SimTask[] = [
      { key: 't1', value: 50, etaByShip: { s1: 10 } },
      { key: 't2', value: 55, etaByShip: { s1: 10 } }, // +5 value < ~8 margin
    ]
    step(ships, tasks, noNoise)
    expect(ships[0].assigned).toBe('t1')
  })
})
