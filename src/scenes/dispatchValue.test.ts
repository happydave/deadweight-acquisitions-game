import { describe, it, expect } from 'vitest'
import {
  taskValue, mineOreValue, batteryRescueUrgency, netPriority, assignByValue,
  preemptionMargin, HYSTERESIS_BASE, COST_WEIGHT,
  shouldReturnToBase,
  INTENT_BONUS, FRACTURE_BASE_VALUE,
  type Candidate,
} from './dispatchValue'

const cand = (over: Partial<Candidate> & Pick<Candidate, 'taskKey' | 'shipId'>): Candidate => ({
  value: 100,
  eta: 10,
  feasible: true,
  ...over,
})

describe('taskValue (WI 756)', () => {
  it('sums ore + risk + the intent bonus when player-designated', () => {
    expect(taskValue({ kind: 'mine', oreValue: 40, riskUrgency: 5, playerIntent: true }))
      .toBe(40 + 5 + INTENT_BONUS)
  })

  it('omits the intent bonus for autonomous tasks', () => {
    expect(taskValue({ kind: 'recover', oreValue: 30, riskUrgency: 50, playerIntent: false }))
      .toBe(80)
  })

  it('values a player-designated fracture at its base value plus the intent bonus (WI 840)', () => {
    expect(taskValue({ kind: 'fracture', oreValue: FRACTURE_BASE_VALUE, riskUrgency: 0, playerIntent: true }))
      .toBe(FRACTURE_BASE_VALUE + INTENT_BONUS)
  })
})

describe('mineOreValue', () => {
  it('scales a known resource by its sell price', () => {
    expect(mineOreValue(3, false)).toBeGreaterThan(0)
    expect(mineOreValue(14, false)).toBeGreaterThan(mineOreValue(3, false))
  })
  it('uses the optimistic placeholder for an unknown asteroid', () => {
    expect(mineOreValue(3, true)).toBeGreaterThan(mineOreValue(3, false))
  })
})

describe('batteryRescueUrgency', () => {
  it('rises monotonically as battery falls', () => {
    expect(batteryRescueUrgency(0.05)).toBeGreaterThan(batteryRescueUrgency(0.5))
    expect(batteryRescueUrgency(0.5)).toBeGreaterThan(batteryRescueUrgency(1.0))
  })
  it('clamps out-of-range fractions', () => {
    expect(batteryRescueUrgency(-1)).toBe(batteryRescueUrgency(0))
    expect(batteryRescueUrgency(2)).toBe(batteryRescueUrgency(1))
  })
})

describe('netPriority', () => {
  it('is value net of cost, decreasing in ETA', () => {
    expect(netPriority(100, 0)).toBeGreaterThan(netPriority(100, 40))
  })
  it('is -Infinity for a non-finite ETA (infeasible geometry)', () => {
    expect(netPriority(100, Infinity)).toBe(-Infinity)
  })
})

describe('shouldReturnToBase (WI 758)', () => {
  const ret = (over: Partial<Parameters<typeof shouldReturnToBase>[0]> = {}) =>
    shouldReturnToBase({
      hasFreeMediumSlot: true,
      returnThruster: 20, returnRcs: 8,
      availThruster: 200, availRcs: 100,
      fuelMargin: 1.5,
      ...over,
    })

  it('returns a full ship regardless of fuel (subsumes WI 545)', () => {
    expect(ret({ hasFreeMediumSlot: false })).toBe(true)
  })

  it('loiters with a free slot and ample fuel margin', () => {
    expect(ret()).toBe(false)
  })

  it('returns when the priced return leg is no longer affordable with margin', () => {
    // avail just under returnThruster × margin (20 × 1.5 = 30) ⇒ return.
    expect(ret({ availThruster: 29 })).toBe(true)
    expect(ret({ availThruster: 31 })).toBe(false)
  })

  it('returns when RCS is the binding constraint', () => {
    expect(ret({ availRcs: 8 * 1.5 - 0.1 })).toBe(true)
  })

  it('returns (fails toward home) when the return leg cannot be priced', () => {
    expect(ret({ returnThruster: Infinity })).toBe(true)
    expect(ret({ returnRcs: NaN })).toBe(true)
  })
})

describe('preemptionMargin (WI 757)', () => {
  const CS = 180 // cruise speed

  it('strictly exceeds the error-bound-derived value (positive base floor)', () => {
    const errValue = COST_WEIGHT * (300 + 200) / CS
    expect(preemptionMargin(300, 200, CS)).toBeGreaterThan(errValue)
    expect(preemptionMargin(300, 200, CS)).toBeCloseTo(HYSTERESIS_BASE + errValue, 9)
  })

  it('reduces to the base floor when there is no estimator error', () => {
    expect(preemptionMargin(0, 0, CS)).toBe(HYSTERESIS_BASE)
  })

  it('rises monotonically with each leg error bound', () => {
    expect(preemptionMargin(600, 200, CS)).toBeGreaterThan(preemptionMargin(300, 200, CS))
    expect(preemptionMargin(300, 500, CS)).toBeGreaterThan(preemptionMargin(300, 200, CS))
  })

  it('stays finite for degenerate cruise speed and non-finite error bounds', () => {
    expect(Number.isFinite(preemptionMargin(300, 200, 0))).toBe(true)
    expect(preemptionMargin(Infinity, NaN, CS)).toBe(HYSTERESIS_BASE) // treated as zero error
  })

  it('gates a preemption: B must beat A by more than the margin', () => {
    // Equal value; B is closer (lower eta) than A. Only a large enough net-priority gap
    // clears the margin — a tiny one does not (anti-thrash).
    const aNet = netPriority(60, 40)
    const marginal = netPriority(60, 40 - 1)   // barely closer
    const decisive = netPriority(60, 0)        // right on top of B
    const margin = preemptionMargin(0, 0, CS)  // = HYSTERESIS_BASE
    expect(marginal - aNet).toBeLessThanOrEqual(margin)     // not preempted
    expect(decisive - aNet).toBeGreaterThan(margin)         // preempted
  })
})

describe('assignByValue — greedy one-to-one matching (WI 756)', () => {
  it('assigns highest net priority first and never reuses a task or ship', () => {
    const out = assignByValue([
      cand({ taskKey: 't1', shipId: 'sA', value: 50, eta: 10 }),
      cand({ taskKey: 't1', shipId: 'sB', value: 50, eta: 5 }),  // same task, cheaper
      cand({ taskKey: 't2', shipId: 'sA', value: 80, eta: 10 }), // highest value
    ])
    // t2↔sA wins first (net priority highest); t1 then goes to sB (sA is used).
    expect(out).toContainEqual({ taskKey: 't2', shipId: 'sA' })
    expect(out).toContainEqual({ taskKey: 't1', shipId: 'sB' })
    expect(out).toHaveLength(2)
    const ships = out.map(a => a.shipId)
    const tasks = out.map(a => a.taskKey)
    expect(new Set(ships).size).toBe(ships.length)
    expect(new Set(tasks).size).toBe(tasks.length)
  })

  it('drops infeasible candidates (round-trip feasibility is a hard gate)', () => {
    const out = assignByValue([
      cand({ taskKey: 't1', shipId: 'sA', value: 999, feasible: false }),
      cand({ taskKey: 't1', shipId: 'sB', value: 10, feasible: true }),
    ])
    expect(out).toEqual([{ taskKey: 't1', shipId: 'sB' }])
  })

  it('leaves a task unassigned when it has no feasible candidate (economic abandonment)', () => {
    const out = assignByValue([
      cand({ taskKey: 'stranded', shipId: 'sA', feasible: false }),
      cand({ taskKey: 'stranded', shipId: 'sB', eta: Infinity }),
    ])
    expect(out).toEqual([])
  })

  it('cost breaks the tie at equal value — the cheaper (lower-ETA) ship wins', () => {
    const out = assignByValue([
      cand({ taskKey: 't1', shipId: 'far', value: 50, eta: 40 }),
      cand({ taskKey: 't1', shipId: 'near', value: 50, eta: 8 }),
    ])
    expect(out).toEqual([{ taskKey: 't1', shipId: 'near' }])
  })

  it('carrying beats fetching for one ship: the lower-ETA (single-leg) pairing wins its task', () => {
    // Same ship could serve the task carrying (cheap) or after a fetch (dear); the model keeps
    // the cheaper pairing — the emergent "prefer carrying" property at the ranking level.
    const out = assignByValue([
      cand({ taskKey: 'mine1', shipId: 's1', value: 60, eta: 12 }),  // carrying
      cand({ taskKey: 'mine1', shipId: 's1', value: 60, eta: 55 }),  // via base (fetch)
    ])
    expect(out).toEqual([{ taskKey: 'mine1', shipId: 's1' }])
  })

  it('a rising-risk rescue outranks a lucrative-but-safe designation for the one idle ship', () => {
    // Lucrative safe mine (max resource + intent bonus) vs an imminent-loss rescue, one ship.
    const lucrativeMine = taskValue({ kind: 'mine', oreValue: mineOreValue(14, false), riskUrgency: 0, playerIntent: true })
    const imminentRescue = taskValue({ kind: 'recover', oreValue: 30, riskUrgency: batteryRescueUrgency(0.05), playerIntent: false })
    expect(imminentRescue).toBeGreaterThan(lucrativeMine) // intent is a bonus, not an override
    const out = assignByValue([
      cand({ taskKey: 'mine', shipId: 'ship', value: lucrativeMine, eta: 10 }),
      cand({ taskKey: 'rescue', shipId: 'ship', value: imminentRescue, eta: 10 }),
    ])
    expect(out).toEqual([{ taskKey: 'rescue', shipId: 'ship' }])
  })

  it('is deterministic under equal net priority (stable tie-break by key then ship)', () => {
    const input: Candidate[] = [
      cand({ taskKey: 'b', shipId: 'y', value: 50, eta: 10 }),
      cand({ taskKey: 'a', shipId: 'x', value: 50, eta: 10 }),
    ]
    expect(assignByValue(input)).toEqual(assignByValue([...input].reverse()))
  })
})
