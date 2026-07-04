// Pure geometry for placing an attached auto-miner on the side of an asteroid it approached from
// (its first-contact surface point), rather than a fixed point above the asteroid centre. The
// miner sprite is drawn a constant offset from its logical anchor; historically that offset was a
// fixed screen-up vector (0, -20), which put every attached miner at "the top". Here the offset
// keeps the same magnitude but points along the stored approach direction, so deployment reads as
// landing where the ship arrived. A null angle falls back to straight-up, exactly reproducing the
// legacy placement (WI 787).

/** Distance from asteroid centre at which an attached miner's sprite anchor is drawn. */
export const MINER_ATTACH_OFFSET = 20

/** Straight-up (screen y-down): reproduces the legacy `centre + (0, -20)` top placement. */
export const DEFAULT_ATTACH_ANGLE = -Math.PI / 2

/** The draw offset vector for a given attach angle (null → straight up). */
export function attachOffsetVec(angle: number | null): { dx: number; dy: number } {
  const a = angle ?? DEFAULT_ATTACH_ANGLE
  return { dx: MINER_ATTACH_OFFSET * Math.cos(a), dy: MINER_ATTACH_OFFSET * Math.sin(a) }
}

/** Draw position for an attached miner: asteroid centre plus the attach offset vector. */
export function attachDrawPos(cx: number, cy: number, angle: number | null): { x: number; y: number } {
  const { dx, dy } = attachOffsetVec(angle)
  return { x: cx + dx, y: cy + dy }
}

/** Bearing from an asteroid centre to an approaching point — the first-contact surface direction. */
export function bearingTo(cx: number, cy: number, fromX: number, fromY: number): number {
  return Math.atan2(fromY - cy, fromX - cx)
}

/** Fraction of the asteroid radius a gripping miner's body sits from the centre, toward the
 *  approach side — small enough that the body overlaps/rests on the disk (WI 819), rather than
 *  perching at the fixed `MINER_ATTACH_OFFSET` rim distance. */
export const MINER_GRIP_INSET_FRAC = 0.4

/**
 * Body anchor for a miner *gripping* an asteroid (WI 819): the asteroid centre plus a short
 * offset along the attach direction, so the body overlaps the disk while leaning toward the side
 * the ship arrived from. Capped by `MINER_ATTACH_OFFSET` so it never sits further out than the
 * legacy rim placement (e.g. a huge rock). `radius` is the asteroid's displayed radius; a null
 * angle falls back to straight up, consistent with `attachDrawPos`.
 */
export function gripAnchor(cx: number, cy: number, angle: number | null, radius: number): { x: number; y: number } {
  const a = angle ?? DEFAULT_ATTACH_ANGLE
  const inset = Math.min(MINER_ATTACH_OFFSET, radius * MINER_GRIP_INSET_FRAC)
  return { x: cx + Math.cos(a) * inset, y: cy + Math.sin(a) * inset }
}
