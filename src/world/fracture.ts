// Pure fracture mechanic (WI 841): shatter a large, ungrippable asteroid into N minable children.
// Phaser-free and deterministic (seeded from the parent id + world seed) so it is unit-testable and
// save/reload-stable, consistent with the world-gen determinism. The scene (SpaceScene.fractureAsteroid)
// removes the parent, spawns these children as ordinary asteroids, and plays the detonation VFX.
//
// Invariants (WI 746 design R3 + value conservation):
//   - every child is grippable: child radius <= MAX_GRIPPABLE_ASTEROID_RADIUS (guaranteed by choosing
//     a grippable size), so the grippable guarantee dominates the child-count cap;
//   - sum(child.currentQuantity) === round(parent.currentQuantity * (1 - FRACTURE_DEBRIS_FRACTION));
//   - children inherit composition + resourceType, start scanned (known), and are not company rocks.
// Tuning knobs (WI 782): the child-count cap, the debris fraction, and the spawn spread.

import { nanoid } from 'nanoid'
import { createRng, rngInt, rngFloat, type Rng } from './rng'
import type { Composition } from './composition'
import type { AsteroidData } from './worldGenerator'
import type { ResourceType, SizeCategory } from './worldConfig'

/** A fracture yields at least this many and at most `FRACTURE_MAX_CHILDREN` children (WI 782 knob). */
export const FRACTURE_MIN_CHILDREN = 2
export const FRACTURE_MAX_CHILDREN = 4

/** Fraction of the parent's ore lost to debris on a fracture — the gate is an investment unlock,
 *  not a tax, so the loss is modest (WI 782 knob). */
export const FRACTURE_DEBRIS_FRACTION = 0.2

/** Children are `medium` (radius 16, comfortably <= MAX_GRIPPABLE_ASTEROID_RADIUS = 19.5): a large
 *  rock's post-debris shares sit in medium's natural quantity band, so size and ore read coherently.
 *  The design's "small/medium" is the grippable tier; medium satisfies R3. */
export const FRACTURE_CHILD_SIZE: SizeCategory = 'medium'

/** Per-child orbital-radius jitter (± world px) around the parent's radius, so fragments scatter. */
export const FRACTURE_RADIUS_SPREAD = 16
/** Half-arc (radians) the children are fanned across around the parent's orbital angle. Evenly
 *  spaced across [-FAN, +FAN] plus a small jitter ⇒ guaranteed distinct positions (no stacking, R5). */
export const FRACTURE_ANGLE_FAN = 0.045
/** Per-child multiplicative quantity jitter around the even share, before the sum is fixed to total. */
export const FRACTURE_SHARE_JITTER = 0.25

/** The parent fields the pure shatter reads (a structural subset of the Asteroid entity). */
export interface FractureParent {
  readonly id: string
  readonly orbitalRadius: number
  readonly orbitalAngle: number
  readonly resourceType: ResourceType
  readonly composition: Composition
  readonly currentQuantity: number
}

/** Fold a string id into a 32-bit int so `(worldSeed, parentId)` gives a stable RNG seed. */
function hashStringToInt(s: string): number {
  let h = 2166136261 >>> 0 // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** Split `total` into `n` positive integer shares, jittered but summing **exactly** to `total`
 *  (value conservation). Requires `1 <= n <= total`. Every child starts at 1 (so each is >= 1),
 *  then the surplus `total - n` is partitioned by weights via floor-plus-round-robin leftover, which
 *  is exact for any magnitude (no rounding drift, no clamping that could break the sum). */
function splitQuantity(rng: Rng, total: number, n: number): number[] {
  const shares = new Array<number>(n).fill(1)
  let surplus = total - n // >= 0 since n <= total
  if (surplus > 0) {
    const weights = Array.from({ length: n }, () => rngFloat(rng, 1 - FRACTURE_SHARE_JITTER, 1 + FRACTURE_SHARE_JITTER))
    const weightSum = weights.reduce((a, w) => a + w, 0)
    let distributed = 0
    for (let i = 0; i < n; i++) {
      const add = Math.floor((surplus * weights[i]) / weightSum)
      shares[i] += add
      distributed += add
    }
    // Hand out the floor remainder one unit at a time (deterministic round-robin) so the sum is exact.
    let leftover = surplus - distributed
    for (let i = 0; leftover > 0; i = (i + 1) % n, leftover--) shares[i] += 1
  }
  return shares
}

/**
 * Shatter a fractured parent into N grippable, known, value-conserving children on perturbed orbits.
 * Deterministic in `(parent.id, worldSeed)`. `nanoid` ids match world-gen (unique handles; the
 * determinism NFR covers N/split/positions, and children persist immediately so reload is exact).
 */
export function fractureChildren(parent: FractureParent, worldSeed: number): AsteroidData[] {
  const rng = createRng((worldSeed >>> 0) ^ hashStringToInt(parent.id))

  const total = Math.max(0, Math.round(parent.currentQuantity * (1 - FRACTURE_DEBRIS_FRACTION)))
  // No ore to conserve ⇒ nothing to shatter into (unreachable for a real large rock; total >= 320).
  if (total < 1) return []
  // N is capped [MIN, MAX] but yields to the "every child >= 1 ore" guarantee, so N <= total.
  const n = Math.max(1, Math.min(rngInt(rng, FRACTURE_MIN_CHILDREN, FRACTURE_MAX_CHILDREN), total))

  const shares = splitQuantity(rng, total, n)

  const children: AsteroidData[] = []
  for (let i = 0; i < n; i++) {
    // Evenly fan the child across the arc, then jitter, so positions are always distinct (R5).
    const fanT = n === 1 ? 0 : (i / (n - 1)) * 2 - 1 // -1..+1
    const angle = parent.orbitalAngle + fanT * FRACTURE_ANGLE_FAN + rngFloat(rng, -FRACTURE_ANGLE_FAN / 3, FRACTURE_ANGLE_FAN / 3)
    const radius = Math.max(1, parent.orbitalRadius + rngFloat(rng, -FRACTURE_RADIUS_SPREAD, FRACTURE_RADIUS_SPREAD))
    const qty = shares[i]
    children.push({
      id: nanoid(),
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      orbitalRadius: radius,
      orbitalAngle: angle,
      resourceType: parent.resourceType,
      composition: { ...parent.composition },
      scanned: true, // fragments of an already-investigated rock are known
      sizeCategory: FRACTURE_CHILD_SIZE,
      currentQuantity: qty,
      maxQuantity: qty,
      isCompany: false, // fragments are not company arrivals (frees the parent's company-cap slot)
    })
  }
  return children
}
