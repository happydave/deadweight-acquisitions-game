// Dispatch invariants (WI 759, pure) — the no-unnecessary-idleness and no-stranding guarantees of
// the value-based, preemptive dispatcher (WI 755–758), asserted as detect-only sweeps in the
// dev/F9 invariant pass. Mirrors the motionInvariants pattern: each function takes plain data the
// scene assembles and returns a list of violation messages; it never mutates or throws.

/** An open task and the same-owner ship ids that could feasibly serve it (capability + round-trip
 *  reachable). An empty `feasibleShipIds` is legitimate economic abandonment, not a violation. */
export interface OpenTaskFeasibility {
  readonly key: string
  readonly feasibleShipIds: readonly string[]
}

/**
 * No-unnecessary-idleness invariant (design NFR): after an assignment pass, a ship that is
 * **still idle** must not be able to feasibly serve an **open** task of its owner — greedy
 * `assignByValue` would have matched that pair. A still-idle ship appearing in an open task's
 * feasible set therefore means a feasible candidate was dropped (a candidate-building bug).
 * Open tasks with no feasible ship (abandonment) are inert here. Detects and reports only.
 */
export function checkNoUnnecessaryIdleness(
  stillIdleShipIds: readonly string[],
  openTasks: readonly OpenTaskFeasibility[],
): string[] {
  const idle = new Set(stillIdleShipIds)
  const v: string[] = []
  for (const t of openTasks) {
    for (const shipId of t.feasibleShipIds) {
      if (idle.has(shipId)) {
        v.push(`idle ship ${shipId} could serve open task ${t.key} — unnecessary idleness`)
      }
    }
  }
  return v
}

/** A ship's post-pass return/loiter disposition (WI 758). */
export interface ShipDisposition {
  readonly id: string
  readonly idle: boolean
  readonly awayFromBase: boolean
  readonly shouldReturn: boolean // full / fuel-marginal per the return policy
  readonly returning: boolean    // already heading to base
}

/**
 * No-stranding invariant (design NFR / WI 620 surface): every ship is executing a task, loitering
 * with capacity and an affordable return, or returning — never left idle **away from base** when
 * the return policy says it should have gone home (full or fuel-marginal). After the return-policy
 * pass, such a ship should not exist; one that does means the pass missed it. A loitering ship
 * with an affordable return is **not** a violation, and open-but-infeasible recovery tasks are
 * exempt (this is asserted about ships, not assets — legitimate abandonment). Detects only.
 */
export function checkNoStranding(ships: readonly ShipDisposition[]): string[] {
  const v: string[] = []
  for (const s of ships) {
    if (s.idle && s.awayFromBase && s.shouldReturn && !s.returning) {
      v.push(`ship ${s.id} should have returned (full/fuel-marginal) but is idle away from base — stranding risk`)
    }
  }
  return v
}
