// Pure, Phaser-free motion invariant for the F9 dev sweep. The planet sits at the world
// origin and every *visible* entity orbits (ships ride the base's orbit when parked/docked;
// miners ride their asteroid; free entities coast) — so there is no legitimate
// world-stationary visible state. A visible entity whose position is unchanged across a
// sample interval is therefore frozen (closes WI 620 Findings 1 & 2 as a standing guard).
// Detects and reports; never mutates or throws. Unit-tested.

export interface MotionEntity {
  readonly id: string
  readonly kind: string // 'ship' | 'miner' | 'net'
  readonly x: number
  readonly y: number
}

export interface Point {
  readonly x: number
  readonly y: number
}

/**
 * Returns a violation message for each entity that has a prior sample yet moved less than
 * `epsilon` since it (a freeze). Entities absent from `previous` (newly created/revealed)
 * are skipped this interval. The caller owns the sampling cadence (a fixed minimum
 * interval) so back-to-back calls cannot false-positive on a barely-moved entity.
 */
export function checkMotion(
  entities: readonly MotionEntity[],
  previous: ReadonlyMap<string, Point>,
  epsilon: number,
): string[] {
  const v: string[] = []
  for (const e of entities) {
    const prev = previous.get(e.id)
    if (prev === undefined) continue
    const moved = Math.hypot(e.x - prev.x, e.y - prev.y)
    if (moved < epsilon) {
      v.push(`${e.kind} ${e.id} frozen (moved ${moved.toFixed(2)}px since last sample)`)
    }
  }
  return v
}

/** A ship's current burn-coast-burn maneuver phase and how long it has held it. */
export interface ManeuverPhaseEntity {
  readonly id: string
  readonly phase: string
  readonly timeInPhase: number // seconds held in the current phase
}

/**
 * Phase-legality invariant (WI 753): the no-frozen guard extended to the maneuver machine.
 * Every burn-coast-burn phase must exit within a bounded time — a transit that sits in one
 * phase longer than `maxSeconds` has stalled (a soft-freeze the position-based `checkMotion`
 * can miss, since a stalled ship may still drift on its orbit). Detects and reports; never
 * mutates or throws. `maxSeconds` is a generous cap above the longest legitimate phase (a
 * full coast across the playfield), so a slow-but-legal transfer is not flagged.
 */
export function checkManeuverPhase(
  ships: readonly ManeuverPhaseEntity[],
  maxSeconds: number,
): string[] {
  const v: string[] = []
  for (const s of ships) {
    if (s.timeInPhase > maxSeconds) {
      // Message is stable (references the cap, not the live elapsed) so the F9 sweep's
      // dedup-by-message does not re-fire a notification every frame while stalled.
      v.push(`ship ${s.id} stalled in maneuver phase '${s.phase}' (> ${maxSeconds}s)`)
    }
  }
  return v
}
