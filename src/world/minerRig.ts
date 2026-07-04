// Pure geometry for the AutoMiner's articulated legs (WI 801 stage 2 / WI 805). Presentation
// only: the scene draws these polylines around the miner body each frame — nothing here touches
// simulation or persistence. The rig matches the WI 804 silhouette: legs root at the body radius
// on the same eight nub angles and extend outward, bent at the knee so they read as articulated.
// Stage 2 ships a single STATIC default pose (position-derived, no time), so it is trivially
// deterministic and pause/save-stable; per-state poses (WI 806) and shedding (WI 807) extend this
// module. The exported leg-span -> max-grippable-radius relationship is WI 746's size-gate input
// (initial proportion is a placeholder, calibrated when 746 is designed — design R4).

export const MINER_LEG_COUNT = 8

/** Leg stroke colour and width — matches the darker leg tone baked into the WI 804 silhouette. */
export const MINER_LEG_COLOR = 0x2f4560
export const MINER_LEG_WIDTH = 2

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
 * Legs must reach around the near face, so the grippable radius is a proportion of the leg
 * reach. The proportion is a placeholder to be calibrated against the asteroid size model when
 * WI 746 is designed (design R4); 805 only defines and exports the relationship.
 */
export const MINER_MAX_GRIP_PROPORTION = 2
export const MAX_GRIPPABLE_ASTEROID_RADIUS = MINER_LEG_REACH * MINER_MAX_GRIP_PROPORTION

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

/**
 * The default (idle) pose for all legs, centred at (cx, cy). Static and position-derived: each
 * point is (centre + a fixed leg-local offset), which makes the pose deterministic and exactly
 * translation-covariant — posing at (cx, cy) equals posing at the origin then translating.
 */
export function defaultRigPose(cx: number, cy: number): LegPose[] {
  const legs: LegPose[] = []
  for (let i = 0; i < MINER_LEG_COUNT; i++) {
    const a = legRootAngle(i)
    const dirX = Math.cos(a)
    const dirY = Math.sin(a)
    const perpX = -dirY
    const perpY = dirX
    const rootR = MINER_BODY_RADIUS
    const kneeR = rootR + MINER_LEG_SEG1
    const tipR = kneeR + MINER_LEG_SEG2
    legs.push({
      points: [
        { x: cx + dirX * rootR, y: cy + dirY * rootR },
        {
          x: cx + dirX * kneeR + perpX * MINER_LEG_KNEE_BEND,
          y: cy + dirY * kneeR + perpY * MINER_LEG_KNEE_BEND,
        },
        { x: cx + dirX * tipR, y: cy + dirY * tipR },
      ],
    })
  }
  return legs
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
