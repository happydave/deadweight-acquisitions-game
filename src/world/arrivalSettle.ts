// Pure helper for gliding a hull onto its rest point (park orbit / dock slot / hangar bay) instead
// of teleporting the residual gap when arrival is declared (WI 788). The rest-pin sites run every
// frame; replacing their `setPosition(rest)` with `stepToward(..., settleSpeed·dt)` makes a large
// gap (the arrival frame) glide, while a small gap (already parked, tracking the orbiting body)
// lands exactly on the rest point — bit-identical to the old pin. A non-finite cap also lands
// exactly, which is how init/load placement (no dt) keeps hard-pinning.

/** Glide speed cap (px/s) for closing the arrival gap — near the hull's speed at arrival so the
 *  settle reads continuous with the terminal approach. Playtest-tunable. */
export const SHIP_SETTLE_SPEED = 90

/**
 * Next position when moving from (fromX, fromY) toward (restX, restY) by at most `maxDist`:
 * never overshoots the rest point, and never moves more than `maxDist`. A gap at or below
 * `maxDist` (including a non-finite cap) returns the rest point exactly.
 */
export function stepToward(
  fromX: number,
  fromY: number,
  restX: number,
  restY: number,
  maxDist: number,
): { x: number; y: number } {
  const dx = restX - fromX
  const dy = restY - fromY
  const d = Math.hypot(dx, dy)
  if (d === 0 || d <= maxDist) return { x: restX, y: restY }
  const f = maxDist / d
  return { x: fromX + dx * f, y: fromY + dy * f }
}
