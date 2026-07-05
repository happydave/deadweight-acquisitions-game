// Pure geometry for the AutoMiner's articulated legs (WI 801 stage 2 / WI 805). Presentation
// only: the scene draws these polylines around the miner body each frame — nothing here touches
// simulation or persistence. The rig matches the WI 804 silhouette: legs root at the body radius
// on the same eight nub angles and extend outward, bent at the knee so they read as articulated.
// Stage 2 ships a single STATIC default pose (position-derived, no time), so it is trivially
// deterministic and pause/save-stable; per-state poses (WI 806) and shedding (WI 807) extend this
// module. The exported leg-span -> max-grippable-radius relationship is WI 746's size-gate input
// (initial proportion is a placeholder, calibrated when 746 is designed — design R4).

import type { AutoMinerState } from '../entities/AutoMiner'
import { CONDITION_GRACE_THRESHOLD, CONDITION_CAP_THRESHOLD } from '../state/entityConstants'
import { DEFAULT_ATTACH_ANGLE } from './minerAttach'

export const MINER_LEG_COUNT = 8

/** Leg stroke colour and width — matches the darker leg tone baked into the WI 804 silhouette.
 *  Used for the vector-stroke fallback when the WI 818 leg atlas is absent. */
export const MINER_LEG_COLOR = 0x2f4560
export const MINER_LEG_WIDTH = 2

/** WI 817: the asset-harness leg sprite (WI 818) — one whole-leg frame drawn as a bendable rope
 *  per leg. Frame is 256×88, long-axis +x (knuckle→drill), pivot ≈ (0.18, 0.5), teeth on +y. */
export const MINER_LEG_ATLAS_KEY = 'dwa_miner_leg'
export const MINER_LEG_ATLAS_FRAME = 'leg_segment'
export const MINER_LEG_FRAME_HEIGHT = 88
/** On-screen leg width (world px) for the sprite rope; the rope is scaled so its strip (= frame
 *  height) renders at this width, decoupling width from the leg's world length. */
export const MINER_LEG_SPRITE_WIDTH = 4
/** Points the leg polyline is resampled to for a smooth rope bend + even texture map. */
export const MINER_LEG_ROPE_POINTS = 9

/** World-space radius at which legs root on the body (the WI 804 hex-hub edge). */
export const MINER_BODY_RADIUS = 5.5

/** Default-pose segment lengths (world px): root -> knee, then knee -> tip. */
export const MINER_LEG_SEG1 = 7
export const MINER_LEG_SEG2 = 7

/** Tangential knee offset that gives the default pose its articulated bend (world px). */
export const MINER_LEG_KNEE_BEND = 3

/** Straightened outward reach of a leg from the body centre — the span the miner wraps a
 *  rock with (root radius + both segments). */
export const MINER_LEG_REACH = MINER_BODY_RADIUS + MINER_LEG_SEG1 + MINER_LEG_SEG2

/**
 * Largest asteroid radius a miner's legs can wrap and hold — WI 746's size gate reads this.
 * A miner can grip a rock up to (about) the span its legs reach, so the grippable radius is a
 * proportion of the leg reach. Calibrated by WI 838 to 1.0 (grippable exactly up to the leg
 * reach ⇒ radius ≈ 19.5), which sits between the `medium` displayed radius (16) and the `large`
 * displayed radius (25.6): `small`/`medium` are grippable, `large` is gated (WI 805 defined the
 * relationship with a placeholder 2.0). Consumed identically by the miner attach gate, the
 * dispatcher mine-capability, and (later) the fracture child-size guarantee.
 */
export const MINER_MAX_GRIP_PROPORTION = 1.0
export const MAX_GRIPPABLE_ASTEROID_RADIUS = MINER_LEG_REACH * MINER_MAX_GRIP_PROPORTION

/** The single grippability test (WI 838): a rock of the given radius can be wrapped and held iff
 *  its radius is at or below the leg-reach-derived maximum. Every consumer uses this comparison
 *  rather than testing `sizeCategory` directly, so the fiction and the number never diverge. */
export function isGrippableRadius(radius: number): boolean {
  return radius <= MAX_GRIPPABLE_ASTEROID_RADIUS
}

export interface Point {
  x: number
  y: number
}

/** A single leg as a polyline: root -> knee -> tip, in world space. */
export interface LegPose {
  points: Point[]
}

/** Root angle of leg `i`, matching the WI 804 nub layout (starts at 0, even spacing). */
export function legRootAngle(i: number, legCount: number = MINER_LEG_COUNT): number {
  return (i / legCount) * Math.PI * 2
}

// WI 806: pose kinds and the per-state modulation of the idle leg build. Each kind scales the
// segment reach and knee bend (and, for grip, an inward asymmetry; for limp, a time sway), so
// every pose stays exactly translation-covariant and deterministic given its inputs.
export type MinerPoseKind = 'idle' | 'grip' | 'reach' | 'limp' | 'folded' | 'hauled'

/** How far the *reach* (agitated) pose extends legs vs idle. */
export const REACH_EXTEND = 1.25
/** How far the *folded* (station) pose retracts legs vs idle. */
export const FOLD_RETRACT = 0.5
/** How far the *limp* pose retracts legs vs idle (before sway). */
export const LIMP_RETRACT = 0.85
/** Grip reach asymmetry: legs pointing at the asteroid extend by up to this fraction more,
 *  outward-pointing legs by that much less, reading as the miner clutching the rock. */
export const GRIP_ASYMMETRY = 0.35
/** Limp sway amplitude (world px on the knee offset) and rate; the sway is bounded by the
 *  amplitude and driven by the scene clock (frozen by pause, cosmetic across reload). */
export const LIMP_SWAY_AMP = 2.5
export const LIMP_SWAY_FREQ = 2.5
export const LIMP_SWAY_PHASE = 0.8
/** How much a carried (hauled) miner's trailing-side legs extend past the leading side — the
 *  legs stream limp behind the direction of travel (WI 811). */
export const HAUL_TRAIL = 0.4

// WI 816/819: when a miner grips a real asteroid, ALL its legs wrap the rock (top-down). The
// scene supplies the asteroid centre + displayed radius and positions the body inset over the
// disk (world/minerAttach.gripAnchor). Each leg reaches from its root out toward just inside the
// rim, with a tangential twist so it curls around, and the two-bar-IK knee bows outward toward
// the rim. The scene then draws root→knee in front of the rock and knee→tip behind it (WI 819
// two-pass), so the distal segment tucks behind. Legs that can't reach (a rock past the
// size-gate limit) brace at finite extension. Pure and time-free, so grip stays deterministic
// and pause/save-stable.

/** Asteroid geometry (absolute world) the grip pose wraps around; omitted → legacy grip. */
export interface AsteroidGrip {
  x: number
  y: number
  radius: number
}

/** Tip radius as a fraction of the asteroid radius: < 1 puts each leg tip just inside the rim,
 *  so the distal (knee→tip) segment lies over the disk and is occluded by the rock. */
export const WRAP_TIP_FRAC = 0.8
/** Tangential twist (radians) on each leg's rim target, so the leg curls around the rock rather
 *  than pointing straight out. */
export const WRAP_TANGENT_TWIST = 0.4

/** Knee of a two-segment leg from `root` reaching `tip`, bowed to the side `(ox,oy)` points.
 *  If the tip is beyond `seg1+seg2`, the leg braces straight toward it at full extension. */
function legKneeAndTip(
  rootX: number, rootY: number,
  tipX: number, tipY: number,
  seg1: number, seg2: number,
  ox: number, oy: number,
): { knee: Point; tip: Point } {
  const dx = tipX - rootX
  const dy = tipY - rootY
  const d = Math.hypot(dx, dy)
  const reach = seg1 + seg2
  if (d < 1e-6) {
    return { knee: { x: rootX, y: rootY }, tip: { x: tipX, y: tipY } }
  }
  const ux = dx / d
  const uy = dy / d
  if (d >= reach) {
    // Unreachable: brace at full extension toward the target (finite, no wrap).
    return {
      knee: { x: rootX + ux * seg1, y: rootY + uy * seg1 },
      tip: { x: rootX + ux * reach, y: rootY + uy * reach },
    }
  }
  // Two-bar IK: knee at distance seg1 from root and seg2 from the tip.
  const m = (d * d + seg1 * seg1 - seg2 * seg2) / (2 * d)
  const h = Math.sqrt(Math.max(0, seg1 * seg1 - m * m))
  // Perp to the chord, signed toward (ox,oy) so the limb bows away from the rock.
  let px = -uy
  let py = ux
  if (px * ox + py * oy < 0) {
    px = -px
    py = -py
  }
  return {
    knee: { x: rootX + ux * m + px * h, y: rootY + uy * m + py * h },
    tip: { x: tipX, y: tipY },
  }
}

// WI 807: legs break off as condition drops and regrow on repair. Presence derives from the
// persisted `condition` (no schema): all legs at/above the grace threshold, a symmetric floor
// at/below the cap threshold, rounded-linear between — the same band the mining-penalty curve
// ramps over (WI 440/441).
export const MIN_LEGS_AT_CAP = 4
/** The order legs break off in; the first (COUNT − present) indices are shed. Chosen so the
 *  floor leaves the even legs {0,2,4,6} (a symmetric cross) and a 2-shed leaves {1,5}. */
export const LEG_SHED_ORDER = [1, 5, 3, 7, 2, 6, 0, 4] as const
/** Length (world px from the body root) of the stub drawn where a leg has broken off. */
export const MINER_LEG_STUB = 3

/** Legs present at the given condition — deterministic, monotonic non-decreasing in condition. */
export function presentLegCount(condition: number): number {
  if (condition >= CONDITION_GRACE_THRESHOLD) return MINER_LEG_COUNT
  if (condition <= CONDITION_CAP_THRESHOLD) return MIN_LEGS_AT_CAP
  const t = (condition - CONDITION_CAP_THRESHOLD) / (CONDITION_GRACE_THRESHOLD - CONDITION_CAP_THRESHOLD)
  return MIN_LEGS_AT_CAP + Math.round(t * (MINER_LEG_COUNT - MIN_LEGS_AT_CAP))
}

/** Whether leg `i` is present (vs shed) at the given condition. */
export function legIsPresent(i: number, condition: number): boolean {
  const shed = MINER_LEG_COUNT - presentLegCount(condition)
  for (let k = 0; k < shed; k++) if (LEG_SHED_ORDER[k] === i) return false
  return true
}

/** Map a miner's state to its leg pose. Pure; the sole state→pose contract. */
export function stateToPoseKind(state: AutoMinerState): MinerPoseKind {
  switch (state) {
    case 'attaching':
    case 'mining':
    case 'ejecting-net':
      return 'grip'
    case 'net-starved':
    case 'standby-beaconing':
    case 'stuck':
      return 'reach'
    case 'drifting':
    case 'dark':
      return 'limp'
    case 'station-stored':
    case 'station-repair':
      return 'folded'
    case 'in-transit':
      return 'hauled' // carried on a hauler hull, legs trailing (WI 811)
    default:
      return 'idle' // deploying (mid-tween to the surface) and any other
  }
}

/**
 * The leg pose for a miner centred at (cx, cy) in the given `kind`. `attachAngle` orients the
 * grip toward the asteroid (its centre lies inward, at `attachAngle + π`; null → the legacy
 * default angle); `time` drives only the bounded limp sway. Every point is (centre + a leg-local
 * offset that does not depend on the centre), so the pose is exactly translation-covariant, and
 * it is deterministic given (kind, attachAngle, time).
 */
export function rigPose(
  cx: number,
  cy: number,
  kind: MinerPoseKind,
  attachAngle: number | null,
  time: number,
  condition: number = 1,
  grip: AsteroidGrip | null = null,
): LegPose[] {
  const inward = (attachAngle ?? DEFAULT_ATTACH_ANGLE) + Math.PI
  // WI 816/819: when gripping a real asteroid, every leg wraps its rim (computed per leg below).
  const wrapGrip = kind === 'grip' && grip !== null && grip.radius > 0 ? grip : null
  const legs: LegPose[] = []
  for (let i = 0; i < MINER_LEG_COUNT; i++) {
    const a = legRootAngle(i)
    const dirX = Math.cos(a)
    const dirY = Math.sin(a)
    const perpX = -dirY
    const perpY = dirX

    const rootX = cx + dirX * MINER_BODY_RADIUS
    const rootY = cy + dirY * MINER_BODY_RADIUS
    if (!legIsPresent(i, condition)) {
      // Shed (WI 807): a short stub at the root where the leg broke off.
      legs.push({
        points: [
          { x: rootX, y: rootY },
          { x: rootX + dirX * MINER_LEG_STUB, y: rootY + dirY * MINER_LEG_STUB },
        ],
      })
      continue
    }

    // WI 819: every present leg wraps the rock. It reaches from its root out toward just inside
    // the rim in its own sector (bearing from the asteroid centre to the root), with a tangential
    // twist so it curls around; the knee bows outward toward the rim. The scene splits root→knee
    // (front) from knee→tip (behind the rock) for the two-pass hug.
    if (wrapGrip) {
      const outAngle = Math.atan2(rootY - wrapGrip.y, rootX - wrapGrip.x)
      const rimAngle = outAngle + WRAP_TANGENT_TWIST
      const tipR = wrapGrip.radius * WRAP_TIP_FRAC
      const tx = wrapGrip.x + Math.cos(rimAngle) * tipR
      const ty = wrapGrip.y + Math.sin(rimAngle) * tipR
      const { knee, tip } = legKneeAndTip(
        rootX, rootY, tx, ty,
        MINER_LEG_SEG1, MINER_LEG_SEG2,
        rootX - wrapGrip.x, rootY - wrapGrip.y, // bow the knee outward toward the rim
      )
      legs.push({ points: [{ x: rootX, y: rootY }, knee, tip] })
      continue
    }

    let seg1 = MINER_LEG_SEG1
    let seg2 = MINER_LEG_SEG2
    let bend = MINER_LEG_KNEE_BEND

    switch (kind) {
      case 'reach':
        seg1 *= REACH_EXTEND
        seg2 *= REACH_EXTEND
        bend *= 1.4
        break
      case 'folded':
        seg1 *= FOLD_RETRACT
        seg2 *= FOLD_RETRACT
        bend = -MINER_LEG_KNEE_BEND * 1.5 // tuck the knee back toward the body
        break
      case 'grip': {
        const align = Math.cos(a - inward) // +1 pointing at the rock, -1 pointing away
        const g = 1 + GRIP_ASYMMETRY * align
        seg1 *= g
        seg2 *= g
        bend = MINER_LEG_KNEE_BEND * (1 + 0.5 * align) // wrap tighter on the inward side
        break
      }
      case 'limp':
        seg1 *= LIMP_RETRACT
        seg2 *= LIMP_RETRACT
        bend = MINER_LEG_KNEE_BEND + LIMP_SWAY_AMP * Math.sin(time * LIMP_SWAY_FREQ + i * LIMP_SWAY_PHASE)
        break
      case 'hauled': {
        // Carried on a hull: the orient angle is the ship heading, so `inward` (heading + π)
        // points behind travel. Legs on the trailing side stream out; the leading side pulls in,
        // and all droop/sway limp (WI 811).
        const align = Math.cos(a - inward) // +1 pointing behind travel, -1 leading
        const g = LIMP_RETRACT + HAUL_TRAIL * Math.max(0, align)
        seg1 *= g
        seg2 *= g
        bend = MINER_LEG_KNEE_BEND + LIMP_SWAY_AMP * 0.6 * Math.sin(time * LIMP_SWAY_FREQ + i * LIMP_SWAY_PHASE)
        break
      }
      case 'idle':
      default:
        break
    }

    const rootR = MINER_BODY_RADIUS
    const kneeR = rootR + seg1
    const tipR = kneeR + seg2
    legs.push({
      points: [
        { x: cx + dirX * rootR, y: cy + dirY * rootR },
        { x: cx + dirX * kneeR + perpX * bend, y: cy + dirY * kneeR + perpY * bend },
        { x: cx + dirX * tipR, y: cy + dirY * tipR },
      ],
    })
  }
  return legs
}

/**
 * The default (idle) pose — the WI 805 static splay, now expressed as the idle case of
 * `rigPose`. Kept for callers/tests that want the resting pose directly.
 */
export function defaultRigPose(cx: number, cy: number): LegPose[] {
  return rigPose(cx, cy, 'idle', null, 0)
}

/** Camera zoom at/above which legs are drawn; below it, only the body renders (LOD). */
export const MINER_RIG_MIN_ZOOM = 0.5

/** Off-screen cull margin (world px) around the camera view within which legs still draw. */
export const MINER_RIG_CULL_MARGIN = 40

export interface ViewRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Whether to draw a miner's legs: it must be visible, the camera zoom at/above the LOD
 * threshold, and the miner within the camera view expanded by the cull margin. Pure so the
 * cull rule is testable; the scene supplies live camera values.
 */
export function shouldDrawLegs(
  visible: boolean,
  zoom: number,
  view: ViewRect,
  minerX: number,
  minerY: number,
): boolean {
  if (!visible) return false
  if (zoom < MINER_RIG_MIN_ZOOM) return false
  const m = MINER_RIG_CULL_MARGIN
  return (
    minerX >= view.x - m &&
    minerX <= view.x + view.width + m &&
    minerY >= view.y - m &&
    minerY <= view.y + view.height + m
  )
}
