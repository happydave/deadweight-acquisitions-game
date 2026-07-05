// Value-based, cost-aware assignment (WI 756, pure) — the policy that replaces WI 755's
// parity nearest-idle selection. Each open task carries a value (ore/resource + risk urgency +
// a player-intent bonus, NOT an override); each candidate ship carries a cost-to-reach from the
// WI 751 estimator (via TripCost); feasible, capability-matching ships are matched to tasks
// greedily by net priority (value minus a cost weight times ETA), with round-trip feasibility a
// hard gate. Pure and Phaser-free (extends the dispatchLogic.ts pattern) so it is unit-testable
// and headless-ready; the scene supplies world data + the injected estimator (see SpaceScene).
//
// Calibration: the constants below are playtest-tunable magnitudes. Per project convention they
// are scale-relative to RESOURCE_SELL_PRICES (3..14) rather than unexplained absolutes. What the
// automated tests fix are the *relationships* — feasibility gates, intent-is-a-bonus (an urgent
// rescue can outrank a lucrative-but-safe designation), carrying-beats-fetching (via cost), and
// cost breaking ties — not the exact numbers. WI 757 sizes its preemption hysteresis against
// netPriority + the estimator errorBound, so netPriority is kept a reusable primitive.
import type { TaskKind } from './dispatcher'

// ---- Calibration (playtest-tunable; scale-relative to RESOURCE_SELL_PRICES) ----
/** Mine oreValue = resource sell price × this expected-yield-per-cycle proxy. */
export const MINE_YIELD_SCALE = 4
/** Unscanned large ("unknown") asteroid: optimistic placeholder value until scanned. */
export const UNKNOWN_MINE_VALUE = 40
/** Base value of a scan task (scanning has no direct ore payoff). */
export const SCAN_BASE_VALUE = 6
/** Base value of a fracture task (WI 840): unlocking a high-yield large rock for mining. A
 *  deliberate placeholder between a scan and an unknown-mine — the WI 782 balancing knob. */
export const FRACTURE_BASE_VALUE = 30
/** Additive player-designation bonus — a preference, never an absolute override. */
export const INTENT_BONUS = 10
/** Baseline urgency of any recover/collect task. */
export const RESCUE_BASE = 16
/** Added to a beaconing miner's urgency, scaled by (1 − batteryFrac): imminent loss ⇒ high. */
export const RESCUE_BATTERY_URGENCY = 80
/** Recoverable worth of a stranded miner's equipment. */
export const MINER_EQUIP_VALUE = 30
/** Worth of a full cargo net's contents (recover-at-asteroid / collect-net). */
export const NET_CONTENTS_VALUE = 40
/** Readiness bump for a ship already carrying an EMPTY auto-miner (preferred redeploy). */
export const EMPTY_MINER_BONUS = 6
/** Value-units subtracted per second of trip ETA (cost weight). Small: value dominates, cost
 *  breaks ties and gently favours nearer/cheaper ships. */
export const COST_WEIGHT = 0.25

/** Working-thruster headroom (× the bare return-leg cost) a ship keeps before the return-policy
 *  pass recalls it — a reachability-derived threshold, not a fixed fuel number (WI 758; the
 *  magnitude is playtest/WI 782-tunable). 1.5 ⇒ return once less than 1.5× the priced return leg
 *  remains above the emergency reserve. */
export const RETURN_FUEL_MARGIN = 1.5

export interface ReturnDecisionInputs {
  readonly hasFreeMediumSlot: boolean
  readonly returnThruster: number // priced ship→base leg thruster (WI 751)
  readonly returnRcs: number
  readonly availThruster: number  // working thruster above the emergency reserve
  readonly availRcs: number
  readonly fuelMargin: number     // headroom multiplier
}

/**
 * Whether an idle ship should return to base now rather than keep loitering (WI 758). True when
 * it is full (no free medium slot — nothing more to carry, subsuming WI 545), when the priced
 * return leg is no longer affordable with margin (recomputed each tick, so a drifting loiterer is
 * recalled before it strands — design Finding 5), or when the return leg cannot be priced (fail
 * toward home). Otherwise it loiters (coasts in place, free) as a cheap nearby-work candidate.
 */
export function shouldReturnToBase(i: ReturnDecisionInputs): boolean {
  if (!i.hasFreeMediumSlot) return true
  if (!Number.isFinite(i.returnThruster) || !Number.isFinite(i.returnRcs)) return true
  if (i.availThruster < i.returnThruster * i.fuelMargin) return true
  if (i.availRcs < i.returnRcs * i.fuelMargin) return true
  return false
}

export interface TaskValueInputs {
  readonly kind: TaskKind
  readonly oreValue: number
  readonly riskUrgency: number
  readonly playerIntent: boolean
}

/** A task's base value: ore/resource payoff + risk urgency + the player-intent bonus. */
export function taskValue(t: TaskValueInputs): number {
  return t.oreValue + t.riskUrgency + (t.playerIntent ? INTENT_BONUS : 0)
}

/** Mine oreValue from a resource sell price, or the optimistic placeholder for an unknown. */
export function mineOreValue(sellPrice: number, unknown: boolean): number {
  return unknown ? UNKNOWN_MINE_VALUE : sellPrice * MINE_YIELD_SCALE
}

/** Rescue urgency for a beaconing miner: rises as its battery approaches empty. */
export function batteryRescueUrgency(batteryFrac: number): number {
  const f = Math.max(0, Math.min(1, batteryFrac))
  return RESCUE_BASE + RESCUE_BATTERY_URGENCY * (1 - f)
}

/** Net priority = value net of cost. Non-finite ETA (infeasible geometry) ⇒ never chosen. */
export function netPriority(value: number, etaSeconds: number): number {
  if (!Number.isFinite(etaSeconds)) return -Infinity
  return value - COST_WEIGHT * etaSeconds
}

/** Value-unit floor a preemption must clear beyond the estimator error, so a bare tie never
 *  reassigns even at zero estimate uncertainty (calibration; playtest/WI 782-tunable). */
export const HYSTERESIS_BASE = 8

/**
 * The hysteresis margin (value units) a candidate task B must beat the ship's current task A by
 * before a committed ship is reassigned (WI 757). It **strictly exceeds** the WI 751 estimator
 * error bound, the load-bearing anti-thrash constraint (orbital-transfer review Finding 1): the
 * two legs' positional `errorBound`s (world units) are converted to value units through the same
 * cost model — extra seconds ≈ errorBound / cruiseSpeed, value ≈ COST_WEIGHT × seconds — and a
 * positive `HYSTERESIS_BASE` is added on top, so `margin > errorValue` always. Monotonic in both
 * error bounds. Degenerate cruiseSpeed is guarded.
 */
export function preemptionMargin(errorBoundA: number, errorBoundB: number, cruiseSpeed: number): number {
  const errA = Number.isFinite(errorBoundA) ? Math.max(0, errorBoundA) : 0
  const errB = Number.isFinite(errorBoundB) ? Math.max(0, errorBoundB) : 0
  const errorValue = COST_WEIGHT * (errA + errB) / Math.max(cruiseSpeed, 1e-6)
  return HYSTERESIS_BASE + errorValue
}

/** A scored pairing of an open task with a capability-matching ship. `value` is the effective
 *  value for THIS pairing (task base value + any ship-specific readiness bonus). */
export interface Candidate {
  readonly taskKey: string
  readonly shipId: string
  readonly value: number
  readonly eta: number
  readonly feasible: boolean
}

export interface Assignment {
  readonly taskKey: string
  readonly shipId: string
}

/**
 * Greedy value-net-of-cost matcher. Considers only feasible, finite-ETA candidates, orders them
 * by net priority (descending), and assigns one-to-one — each task and each ship used at most
 * once per pass. Ties break deterministically (taskKey then shipId) so a pass is stable
 * frame-to-frame. Since the scene only ever offers idle ships and unserved tasks as candidates,
 * committed ships are never re-bound here — stickiness holds; preemption is WI 757.
 */
export function assignByValue(candidates: readonly Candidate[]): Assignment[] {
  const scored = candidates
    .filter(c => c.feasible && Number.isFinite(c.eta))
    .map(c => ({ c, score: netPriority(c.value, c.eta) }))
    .sort((a, b) =>
      b.score - a.score ||
      a.c.taskKey.localeCompare(b.c.taskKey) ||
      a.c.shipId.localeCompare(b.c.shipId))

  const usedTasks = new Set<string>()
  const usedShips = new Set<string>()
  const out: Assignment[] = []
  for (const { c } of scored) {
    if (usedTasks.has(c.taskKey) || usedShips.has(c.shipId)) continue
    usedTasks.add(c.taskKey)
    usedShips.add(c.shipId)
    out.push({ taskKey: c.taskKey, shipId: c.shipId })
  }
  return out
}
