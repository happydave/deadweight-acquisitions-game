import Phaser from 'phaser'
import { nanoid } from 'nanoid'
import { selectedShip, type ShipState } from '../state/shipStore'
import { ORBITAL_K, type ResourceType } from '../world/worldConfig'
import {
  type OrbitalElements,
  type ManeuverEnvelope,
  advanceOrbit,
  leadInterceptStep,
  toCartesian,
  fromCartesian,
  hasArrived,
  keplerianRate,
} from '../world/movement'
import {
  beginManeuver,
  advanceManeuver,
  type ManeuverState,
  type ExecutorParams,
} from '../world/maneuverExecutor'
import type { Base } from './Base'
import type { Asteroid } from './Asteroid'
import type { AutoMiner } from './AutoMiner'
import { makeDefaultLoadout, type AttachmentPoint } from '../state/attachmentTypes'
import { MINER_DEPLOY_PROXIMITY } from './AutoMiner'
import { PLANET_RADIUS } from './Planet'
import { DEFAULT_OWNER } from '../state/fleet'
import { HAULER_FUEL_MAX, HAULER_RCS_MAX, HAULER_BATTERY_MAX } from '../state/entityConstants'

export const SHIP_TEXTURE_KEY = 'ship'
// Generated atlas (asset-harness). When loaded, the hauler renders from this instead of the
// fallback triangle. The atlas art points "up"; in-game heading 0 = east, so a +90° render
// offset is applied, and the large frame is scaled down to SHIP_DISPLAY_LENGTH.
export const SHIP_ATLAS_KEY = 'dwa_ships'
export const SHIP_ATLAS_FRAME = 'hauler'
const SHIP_DISPLAY_LENGTH = 36   // px along the travel axis for the atlas sprite
const SHIP_ART_ANGLE_OFFSET = 90 // atlas art faces up; heading 0 faces east
export const SHIP_SPEED = 180          // world units per second (orbital closing speed)
export const ARRIVAL_RADIUS = 20       // world units — used for base arrival
export const DRAG_ORDER_THRESHOLD = 5  // screen pixels
export const UNLOAD_DURATION = 3       // seconds

export const ATTACHMENT_UNLOAD_DURATION = 1.5  // seconds; faster than cargo bay
export const UNLOAD_BAR_WIDTH = 32
export const UNLOAD_BAR_HEIGHT = 4
export const UNLOAD_BAR_Y_OFFSET = 18
export const ATTACH_BAR_Y_OFFSET = UNLOAD_BAR_Y_OFFSET + UNLOAD_BAR_HEIGHT + 4
export const ATTACH_BAR_COLOR = 0xffaa44

// Slot indicator markers drawn in a row below the hull.
export const SLOT_INDICATOR_Y_OFFSET = 14
export const SLOT_MARKER_SIZE = 5
export const SLOT_MARKER_GAP = 3
const SLOT_COLOR_MINER = 0x88ccee
const SLOT_COLOR_NET = 0xffcc44
const SLOT_COLOR_STORE = 0x99aabb
const SLOT_COLOR_EMPTY = 0x445566

export const MAX_UPGRADE_LEVEL = 3
export const CARGO_CAPACITY_TIERS = [200, 350, 550, 800] as const
export const CARGO_UPGRADE_COSTS  = [300, 600, 1000]     as const
export const UPGRADE_HANGAR_DURATION = 6  // seconds; halved by pressurization

export const HAULER_FUEL_DRAIN_PER_SEC = 3
export const HAULER_FUEL_EMERGENCY_RESERVE = 100
// Burn-coast-burn maneuver tuning (WI 752). THRUST_ACCEL is the WI 751 burn
// characterization the executor and estimator share (SHIP_SPEED / ACCEL = burn time ≈ 3s).
export const HAULER_THRUST_ACCEL = 60          // world units/sec²
export const HAULER_CLEARANCE_SECONDS = 0.5    // RCS station-clearance before departure
export const HAULER_FLIP_SECONDS = 1.2         // RCS reorient before braking (visible turn)
export const MANEUVER_ROTATE_RATE = 200        // deg/sec: bounded RCS rotation toward facing
export const MANEUVER_TERMINAL_CAPTURE = 45    // distance at which brake hands to the slew
export const MANEUVER_FLOOR_MARGIN = 60        // transfer min-radius = planet radius + margin
export const HAULER_BATTERY_CHARGE_RATE = 0.5
export const HAULER_RCS_DRAIN_MANEUVER = 2
// Tank/battery maxima live in state/entityConstants (Phaser-free, for the save layer — WI 774);
// re-exported here so existing importers of these names are unchanged.
export { HAULER_FUEL_MAX, HAULER_RCS_MAX, HAULER_BATTERY_MAX }
// Time a hauler spends maneuvering to attach/recover an autominer onto an
// attachment point. RCS is consumed during this hold via HAULER_RCS_DRAIN_MANEUVER.
export const HAULER_ATTACH_MANEUVER_MS = 1500
// Dock refuel/recharge rates (units/sec) — a gradual fill so resources are never topped
// up in one frame (WI 629). Tuned so a full tank fills in ~4s.
export const HAULER_REFUEL_FUEL_RATE = 75
export const HAULER_REFUEL_RCS_RATE = 25
export const HAULER_REFUEL_BATTERY_RATE = 25
export const HAULER_FIELD_CHARGE_FUEL_RATE = 5
export const HAULER_FIELD_CHARGE_BATTERY_RATE = 20

export function generateShipTexture(scene: Phaser.Scene): void {
  if (scene.textures.exists(SHIP_TEXTURE_KEY)) return
  const w = 24
  const h = 16
  const gfx = scene.make.graphics({ x: 0, y: 0 })
  // Triangle pointing east (right): tip at (w, h/2), base at (0, 0) and (0, h)
  gfx.fillStyle(0x88ddff, 1)
  gfx.fillTriangle(w, h / 2, 0, 0, 0, h)
  gfx.lineStyle(1, 0xffffff, 0.5)
  gfx.strokeTriangle(w, h / 2, 0, 0, 0, h)
  gfx.generateTexture(SHIP_TEXTURE_KEY, w, h)
  gfx.destroy()
}

export const PARTICLE_TEXTURE_KEY = 'fx-particle'
// Generated flame sprite (asset-harness vfx) for the thruster plume; additive on black, so it
// drops onto the ADD-blend emitter directly. Falls back to the procedural dot if absent.
export const FLAME_TEXTURE_KEY = 'fx-flame'
// Generated thruster SFX (asset-harness audio track: Stable Audio 3 -> ffmpeg). The loop is the
// sustained burn bed; start/stop are one-shot ignition/shutdown transients layered over it on the
// rising/falling edge of thrust. All absent-asset safe. See asset-harness/audio.
export const THRUSTER_SOUND_KEY = 'sfx-thruster'
export const THRUSTER_START_SOUND_KEY = 'sfx-thruster-start'
export const THRUSTER_STOP_SOUND_KEY = 'sfx-thruster-stop'

/** Soft round dot used (tinted) for both thruster exhaust and RCS puffs. */
export function generateParticleTexture(scene: Phaser.Scene): void {
  if (scene.textures.exists(PARTICLE_TEXTURE_KEY)) return
  const size = 12
  const c = size / 2
  const gfx = scene.make.graphics({ x: 0, y: 0 })
  // Layered translucent circles approximate a soft radial falloff.
  gfx.fillStyle(0xffffff, 0.25)
  gfx.fillCircle(c, c, c)
  gfx.fillStyle(0xffffff, 0.45)
  gfx.fillCircle(c, c, c * 0.6)
  gfx.fillStyle(0xffffff, 1)
  gfx.fillCircle(c, c, c * 0.3)
  gfx.generateTexture(PARTICLE_TEXTURE_KEY, size, size)
  gfx.destroy()
}

// Exhaust plume geometry/timing.
const EXHAUST_OFFSET = 24        // world units behind the hull center (plume sits further back)
const EXHAUST_SPREAD = 5         // degrees of cone half-angle (fallback soft-dot emitter only)
const PLUME_LENGTH = 72          // billboard plume length (world units) behind the nozzle
const PLUME_WIDTH = 15           // billboard plume width (world units) — slim
// RCS puff timing/geometry.
const RCS_PUFF_INTERVAL = 0.28   // seconds between maneuvering puffs
const RCS_FLANK_OFFSET = 7       // world units to the side of the hull

// Movement (px) below which the derived heading is held rather than recomputed, so a
// parked/near-stationary hull does not spin from sub-pixel jitter.
const SHIP_HEADING_EPSILON = 0.5
// Per-frame commanded motion (px) beyond a pure orbital coast, below which the hull is
// treated as coasting (engine plume off, no fuel burn) rather than actively thrusting.
const THRUST_EPSILON = 0.5

/** A ship's current dispatch commitment (WI 757). Kind mirrors the Dispatcher's TaskKind; kept
 *  as a local structural type so the entity layer does not import from the scenes layer. */
export interface AssignedTask {
  key: string
  kind: 'mine' | 'scan' | 'fracture' | 'recover' | 'collect-net'
  targetId: string
}

export class Ship extends Phaser.GameObjects.Sprite {
  readonly id: string
  owner: string = DEFAULT_OWNER // Fleet ownership (WI 754); single-player default until MP
  readonly shipName: string
  cargoCapacity: number
  cargoUpgradeLevel: number
  readonly basePosition: { x: number; y: number }
  readonly base: Base
  cargoContents: Partial<Record<ResourceType, number>>
  shipState: ShipState
  target: { x: number; y: number } | null
  heading: number   // degrees, 0 = east
  attachmentPoints: AttachmentPoint[]
  asteroidTarget: Asteroid | null
  isScanJob: boolean = false // travelling to the asteroidTarget to scan it, not mine it
  isFractureJob: boolean = false // travelling to the asteroidTarget to detonate a charge on it (WI 840)
  speedMultiplier = 1.0
  unloadTimer: number
  attachUnloadTimer: number = 0
  attachUnloadActive: boolean = false
  waitOrbitalAngle: number | null = null
  dockSlotIndex: number | null = null
  dockIsPublic: boolean = false // docked at a public (fee) dock vs a free owned one
  hangarSlotIndex: number | null = null
  hangarServiceTimer: number = 0
  minerTarget: AutoMiner | null = null
  thrusterFuel: number
  rcsFuel: number
  battery: number
  chargeToggle: boolean
  collectSlotProgress: Map<number, number> = new Map()
  private progressBarGfx: Phaser.GameObjects.Graphics | null = null
  private attachUnloadGfx: Phaser.GameObjects.Graphics | null = null
  private slotGfx: Phaser.GameObjects.Graphics | null = null
  private exhaustEmitter: Phaser.GameObjects.Particles.ParticleEmitter | null = null
  private exhaustPlume: Phaser.GameObjects.Image | null = null
  private thrusterSound: Phaser.Sound.BaseSound | null = null
  private thrusterStartSound: Phaser.Sound.BaseSound | null = null
  private thrusterStopSound: Phaser.Sound.BaseSound | null = null
  private rcsEmitter: Phaser.GameObjects.Particles.ParticleEmitter | null = null
  private rcsPuffCooldown = 0
  private artAngleOffset = 0  // render offset for atlas art orientation (0 for fallback)
  private baseScale = 1       // spawn (1.0×) reference scale; fly-by looming multiplies this
  isSelected: boolean
  // Authoritative orbital position about the planet (world origin) during free flight /
  // coast; re-synced from (x, y) each frame so parented (scene-positioned) states stay
  // consistent. Persisted (save schema v29).
  orbitalRadius: number
  orbitalAngle: number
  // Set each frame by the scene's station-keep: true while the scene is parking this ship
  // near the base, so idle coasting yields to station-keeping.
  stationKept = false
  // True on frames where the hull is actively burning (commanded motion exceeds a pure
  // coast). Drives fuel/battery draw and the exhaust plume; a coasting transfer is false.
  private underThrust = false
  // Burn-coast-burn maneuver state for a tasked transfer (WI 752). Transient — never
  // persisted; re-created (re-planned) on load and whenever a new tasked transit begins.
  private executor: ManeuverState | null = null
  // Whether the ship was in a tasked transit last frame — gates the executor's `parked`
  // flag (a fresh order clears its body; an in-flight resume skips straight to coast).
  private prevTaskedTransit = false
  // True while the maneuver executor is flipping the hull (RCS rotation) — fires RCS puffs.
  private maneuverRotating = false
  // The dispatch task this ship is currently committed to (WI 757 preemption hint). Transient:
  // set on every dispatch, cleared when the ship goes idle / departs for base; NOT serialized
  // (re-derived after load — a freshly-loaded in-transit ship is simply non-preemptible until it
  // completes and is re-tasked). Lets the Dispatcher compare a committed ship's current task (A)
  // against a newly-open task (B) without deriving it from state + side maps.
  assignedTask: AssignedTask | null = null

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    name: string,
    basePosition: { x: number; y: number },
    base: Base,
    id?: string,
  ) {
    super(
      scene, x, y,
      scene.textures.exists(SHIP_ATLAS_KEY) ? SHIP_ATLAS_KEY : SHIP_TEXTURE_KEY,
      scene.textures.exists(SHIP_ATLAS_KEY) ? SHIP_ATLAS_FRAME : undefined,
    )
    this.id = id ?? nanoid()
    this.shipName = name
    this.cargoCapacity = CARGO_CAPACITY_TIERS[0]
    this.cargoUpgradeLevel = 0
    this.basePosition = basePosition
    this.base = base
    this.cargoContents = {}
    this.shipState = 'idle'
    this.target = null
    this.heading = 0
    this.attachmentPoints = makeDefaultLoadout()
    this.asteroidTarget = null
    this.unloadTimer = 0
    this.thrusterFuel = HAULER_FUEL_MAX
    this.rcsFuel = HAULER_RCS_MAX
    this.battery = HAULER_BATTERY_MAX
    this.chargeToggle = false
    this.isSelected = false

    scene.add.existing(this)
    this.setOrigin(0.5, 0.5)
    if (this.texture.key === SHIP_ATLAS_KEY) {
      this.artAngleOffset = SHIP_ART_ANGLE_OFFSET
      this.setScale(SHIP_DISPLAY_LENGTH / this.height)
    }
    this.baseScale = this.scaleX
    const el = fromCartesian(x, y)
    this.orbitalRadius = el.radius
    this.orbitalAngle = el.phase
    this.setAngle(this.heading + this.artAngleOffset)
    this.setInteractive()
  }

  /** Applies the fly-by looming factor on top of the spawn scale (1.0 = cruise). */
  setFlybyScale(factor: number): void {
    this.setScale(this.baseScale * factor)
  }

  issueMoveTo(worldX: number, worldY: number): void {
    this.target = { x: worldX, y: worldY }
    this.shipState = 'moving'
    this.pushToStore()
  }

  /** True while the hull is under main-thruster transit (burns thrusterFuel). */
  private inTransit(): boolean {
    return (
      this.shipState === 'traveling-to-asteroid' ||
      this.shipState === 'traveling-to-base' ||
      this.shipState === 'responding-to-beacon' ||
      this.shipState === 'traveling-to-hangar' ||
      this.shipState === 'fetching-station-miner' ||
      this.shipState === 'moving'
    )
  }

  /** True while the hull is holding position on RCS (drains rcsFuel). */
  private inManeuver(): boolean {
    return (
      this.shipState === 'entering-hangar' ||
      this.shipState === 'deploying-miner' ||
      this.shipState === 'delivering-charge' ||
      this.shipState === 'waiting-at-asteroid' ||
      this.shipState === 'collecting-nets' ||
      this.shipState === 'resupplying-miner' ||
      this.shipState === 'loading-miner'
    )
  }

  /** Gate for fly-by looming + proximity slowdown: true while on a powered transit. Uses
   *  the stable transit STATE, not the per-frame `underThrust` gate — the latter flickers
   *  as the lead-intercept course-corrects, which would pulse the hull's display size. */
  isThrusting(): boolean {
    return this.inTransit()
  }

  updateSteering(dt: number): void {
    // Re-sync authoritative elements from the actual position so parented (scene-set)
    // states leave the elements consistent for a later free-flight departure.
    const here = fromCartesian(this.x, this.y)
    this.orbitalRadius = here.radius
    this.orbitalAngle = here.phase
    this.underThrust = false // set true only by an actively-burning steer this frame

    // Drop any maneuver plan when not on a tasked transfer, so a new order re-plans fresh
    // (and the fuel-dry / retask paths below never resume a stale phase).
    if (!this.inTaskedTransit()) this.executor = null

    if (this.inTransit() && this.thrusterFuel <= 0) {
      this.thrusterFuel = HAULER_FUEL_EMERGENCY_RESERVE
      this.shipState = 'coasting'
      this.executor = null
      this.pushToStore()
      this.emit('fuel-dry')
      this.prevTaskedTransit = false
      return
    }

    // The five tasked transit states fly the burn-coast-burn phase machine (WI 752); manual
    // `moving` keeps the Phase 6 slew (design: manual move-to unchanged). `executorFrame`
    // marks that fuel/battery were already drawn per-phase, so the generic tail is skipped.
    let executorFrame = false
    switch (this.shipState) {
      case 'moving':
        this.steerTowardTarget(dt, ARRIVAL_RADIUS, () => this.arriveIdle())
        break
      case 'traveling-to-base':
        executorFrame = this.stepManeuver(dt, ARRIVAL_RADIUS, () => this.beginUnloading())
        break
      case 'unloading':
        this.updateUnloading(dt)
        break
      case 'traveling-to-asteroid':
        // SpaceScene updates this.target each frame to the asteroid's current position.
        // On arrival, SpaceScene detects the deploying-miner state and calls performDeploy.
        executorFrame = this.stepManeuver(dt, MINER_DEPLOY_PROXIMITY, () => {
          this.shipState = this.isFractureJob ? 'delivering-charge' : this.isScanJob ? 'scanning' : 'deploying-miner'
          this.pushToStore()
        })
        break
      case 'responding-to-beacon':
        // SpaceScene updates this.target each frame to the miner's current position.
        // On arrival, transitions to loading-miner; SpaceScene detects and calls performRecovery.
        executorFrame = this.stepManeuver(dt, MINER_DEPLOY_PROXIMITY, () => {
          this.shipState = 'loading-miner'
          this.pushToStore()
        })
        break
      case 'in-hangar':
        // Scene positions the hull in its bay; just run the service timer.
        this.updateHangarService(dt)
        break
      case 'traveling-to-hangar':
        executorFrame = this.stepManeuver(dt, ARRIVAL_RADIUS, () => {
          this.shipState = 'entering-hangar'
          this.pushToStore()
        })
        break
      case 'fetching-station-miner':
        // SpaceScene detects proximity to base and calls handleFetchStationMinerArrival.
        // This steer handles movement; the callback is a safe fallback that should not fire.
        executorFrame = this.stepManeuver(dt, ARRIVAL_RADIUS, () => this.arriveIdle())
        break
      case 'entering-hangar':
      case 'deploying-miner':
      case 'scanning':
      case 'delivering-charge':
      case 'waiting-at-asteroid':
      case 'collecting-nets':
      case 'resupplying-miner':
      case 'loading-miner':
        // Maneuvering on RCS; the scene holds the hull in place (asteroid/miner park-orbit
        // or hangar slot). Just drain RCS.
        this.rcsFuel = Math.max(0, this.rcsFuel - HAULER_RCS_DRAIN_MANEUVER * dt)
        break
      case 'coasting':
        // Out of fuel and adrift — keep coasting on the orbit until the scene tasks it home.
        this.coastOnOrbit(dt)
        break
      case 'idle':
        // Untasked: coast on the orbit so the hull never freezes at a fixed world point
        // (WI 620 Finding 1). Near the base the scene station-keeps instead (stationKept).
        if (!this.stationKept) this.coastOnOrbit(dt)
        break
    }

    // Generic thruster/battery draw for the manual `moving` slew only (set by
    // steerTowardTarget). Phased transfers already drew per-phase inside stepManeuver.
    if (!executorFrame && this.underThrust) {
      this.thrusterFuel = Math.max(0, this.thrusterFuel - HAULER_FUEL_DRAIN_PER_SEC * dt)
      this.battery = Math.min(HAULER_BATTERY_MAX, this.battery + HAULER_BATTERY_CHARGE_RATE * dt)
    }

    this.prevTaskedTransit = this.inTaskedTransit()
  }

  /** The five tasked transit states that fly the burn-coast-burn phase machine (WI 752). */
  private inTaskedTransit(): boolean {
    return (
      this.shipState === 'traveling-to-asteroid' ||
      this.shipState === 'traveling-to-base' ||
      this.shipState === 'responding-to-beacon' ||
      this.shipState === 'traveling-to-hangar' ||
      this.shipState === 'fetching-station-miner'
    )
  }

  /**
   * Performance envelope for the WI 751 cost estimator (`planManeuver`/`planTrip`), built from
   * the same burn model the executor uses so priced cost matches executed cost. Carries the
   * ship's *current* thruster/RCS and the real emergency reserve, so round-trip feasibility
   * (WI 756) reflects this ship's live fuel state. `rcsSecondsPerLeg` mirrors the executor's
   * planEnvelope (clearance + flip).
   */
  maneuverEnvelope(): ManeuverEnvelope {
    return {
      cruiseSpeed: SHIP_SPEED,
      thrustAccel: HAULER_THRUST_ACCEL,
      thrusterDrainPerSec: HAULER_FUEL_DRAIN_PER_SEC,
      rcsDrainPerSec: HAULER_RCS_DRAIN_MANEUVER,
      rcsSecondsPerLeg: HAULER_CLEARANCE_SECONDS + HAULER_FLIP_SECONDS,
      thrusterFuel: this.thrusterFuel,
      rcs: this.rcsFuel,
      emergencyReserve: HAULER_FUEL_EMERGENCY_RESERVE,
    }
  }

  /** Performance envelope + tuning for the maneuver executor, per tasked transit. */
  private execParams(arrivalRadius: number): ExecutorParams {
    return {
      cruiseSpeed: SHIP_SPEED,
      thrustAccel: HAULER_THRUST_ACCEL,
      thrusterDrainPerSec: HAULER_FUEL_DRAIN_PER_SEC,
      rcsDrainPerSec: HAULER_RCS_DRAIN_MANEUVER,
      clearanceSeconds: HAULER_CLEARANCE_SECONDS,
      flipSeconds: HAULER_FLIP_SECONDS,
      terminalCaptureRadius: Math.max(MANEUVER_TERMINAL_CAPTURE, arrivalRadius * 1.5),
      arrivalTolerance: arrivalRadius,
      speedMultiplier: this.speedMultiplier,
      floor: PLANET_RADIUS + MANEUVER_FLOOR_MARGIN,
      k: ORBITAL_K,
    }
  }

  /**
   * One burn-coast-burn frame toward `this.target` (a live cartesian point the scene keeps
   * tracking). Lazily plans the maneuver from current conditions, advances the phase, draws
   * thruster/RCS per phase, faces the hull along travel, and fires `onArrive` at the state's
   * arrival tolerance. Returns true (an executor frame) so the caller skips generic drain.
   */
  private stepManeuver(dt: number, arrivalRadius: number, onArrive: () => void): boolean {
    if (this.target === null) {
      this.executor = null
      this.shipState = 'idle'
      this.pushToStore()
      return true
    }
    const current: OrbitalElements = { radius: this.orbitalRadius, phase: this.orbitalAngle }
    const targetNow = fromCartesian(this.target.x, this.target.y)
    const params = this.execParams(arrivalRadius)
    if (this.executor === null) {
      const rate = keplerianRate(targetNow.radius, ORBITAL_K)
      this.executor = beginManeuver(current, targetNow, rate, params, !this.prevTaskedTransit)
    }
    const step = advanceManeuver(this.executor, current, targetNow, params, dt)
    this.executor = step.state
    this.thrusterFuel = Math.max(0, this.thrusterFuel - step.thrusterDraw)
    this.rcsFuel = Math.max(0, this.rcsFuel - step.rcsDraw)
    this.underThrust = step.burning
    this.maneuverRotating = step.rotating
    if (step.burning) {
      this.battery = Math.min(HAULER_BATTERY_MAX, this.battery + HAULER_BATTERY_CHARGE_RATE * dt)
    }
    // Position from the executor; heading rotates toward the phase's intended facing
    // (retrograde while flipping/braking) at a bounded RCS rate — not snapped to travel — so
    // the hull visibly turns around before braking rather than flipping instantly (WI 770).
    this.setPosition(toCartesian(step.next).x, toCartesian(step.next).y)
    this.orbitalRadius = step.next.radius
    this.orbitalAngle = step.next.phase
    this.rotateHeadingToward(Phaser.Math.RadToDeg(step.headingTarget), dt)
    if (step.arrived) {
      this.executor = null
      this.maneuverRotating = false
      onArrive()
    }
    return true
  }

  /** Sets the hull heading (degrees) directly and updates the rendered angle. Used by scripted
   *  sequences (WI 745 deploy choreography) that drive the transform outside normal steering. */
  setHeadingDeg(deg: number): void {
    this.heading = Phaser.Math.Angle.WrapDegrees(deg)
    this.setAngle(this.heading + this.artAngleOffset)
  }

  /** Rotates `heading` toward `targetDeg` by at most `MANEUVER_ROTATE_RATE·dt` (RCS turn). */
  private rotateHeadingToward(targetDeg: number, dt: number): void {
    const diff = Phaser.Math.Angle.ShortestBetween(this.heading, targetDeg) // degrees, [-180,180]
    const maxStep = MANEUVER_ROTATE_RATE * dt
    this.heading = Phaser.Math.Angle.WrapDegrees(
      this.heading + Math.sign(diff) * Math.min(Math.abs(diff), maxStep),
    )
    this.setAngle(this.heading + this.artAngleOffset)
  }

  /**
   * Marks a ship restored mid-transit so its first frame resumes the maneuver in-flight
   * (skips body clearance) rather than re-planning from a parked start. Called by the load
   * path (WI 752 re-plan-on-load); no schema field is persisted.
   */
  markManeuverResumed(): void {
    this.prevTaskedTransit = true
  }

  /**
   * Debug-overlay readout (WI 752, review Finding 4): the selected ship's current maneuver
   * phase and planned-vs-actual burn, or null when not on a phased transfer.
   */
  maneuverDebug(): string | null {
    const e = this.executor
    if (e === null) return null
    return `${e.phase} eta${e.plannedEta.toFixed(1)} th${e.thrusterBurned.toFixed(0)}/${e.plannedThruster.toFixed(0)} rc${e.rcsBurned.toFixed(0)}/${e.plannedRcs.toFixed(0)}`
  }

  /**
   * Current maneuver phase + time-in-phase for the phase-legality invariant sweep (WI 753),
   * or null when not on a phased transfer. Read-only; no transient state is persisted.
   */
  maneuverPhaseInfo(): { phase: string; timeInPhase: number } | null {
    const e = this.executor
    if (e === null) return null
    return { phase: e.phase, timeInPhase: e.timeInPhase }
  }

  /** Advances the hull along its orbit at the Keplerian rate (coast — no thrust). */
  private coastOnOrbit(dt: number): void {
    this.applyElements(advanceOrbit({ radius: this.orbitalRadius, phase: this.orbitalAngle }, ORBITAL_K, dt))
  }

  /** Projects elements to position, stores them, and faces the hull along its travel. */
  private applyElements(next: OrbitalElements): void {
    const prevX = this.x
    const prevY = this.y
    const p = toCartesian(next)
    this.setPosition(p.x, p.y)
    this.orbitalRadius = next.radius
    this.orbitalAngle = next.phase
    const dx = this.x - prevX
    const dy = this.y - prevY
    if (Math.hypot(dx, dy) >= SHIP_HEADING_EPSILON) {
      this.heading = Phaser.Math.RadToDeg(Math.atan2(dy, dx))
    }
    this.setAngle(this.heading + this.artAngleOffset)
  }

  enterHangar(_slotPos: { x: number; y: number }, duration: number): void {
    // Position is owned by the scene's per-frame bay pin, which now glides the hull onto the bay
    // rather than snapping (WI 788) — so entry no longer hard-sets position here.
    this.hangarServiceTimer = duration
    this.shipState = 'in-hangar'
    this.pushToStore()
  }

  private updateHangarService(dt: number): void {
    this.hangarServiceTimer -= dt
    if (this.hangarServiceTimer <= 0) {
      this.hangarServiceTimer = 0
      this.shipState = 'idle'
      this.pushToStore()
      this.emit('hangar-service-complete')
    }
  }

  /**
   * Lead-intercept orbital navigation toward `this.target` (a live cartesian point the
   * scene keeps tracking for moving destinations). The hull aims at where the target will
   * have orbited to over the rough crossing time (an intercept, not a tail-chase), and
   * closes radius and phase by the SAME fraction of their gaps each frame so it flies one
   * smooth arc rather than burning out to the orbit and then chasing along it. Arrival is a
   * projected-distance check at `arrivalRadius`. The per-axis caps scale as speed (radial)
   * and speed/radius (angular), so linear closing speed stays ≈ SHIP_SPEED and always
   * dominates the orbital rate (the intercept converges).
   */
  private steerTowardTarget(
    dt: number,
    arrivalRadius: number,
    onArrive: () => void,
  ): void {
    if (this.target === null) {
      this.shipState = 'idle'
      this.pushToStore()
      return
    }

    const current: OrbitalElements = { radius: this.orbitalRadius, phase: this.orbitalAngle }
    const targetNow = fromCartesian(this.target.x, this.target.y)
    if (hasArrived(current, targetNow, arrivalRadius)) {
      onArrive()
      return
    }

    // Lead-intercept toward the (moving) target with coupled radial/angular slew — a
    // single arc to where the target will be, not a tail-chase. `cruiseSpeed` (SHIP_SPEED)
    // sizes the lead; `maneuverSpeed` (slowed near bodies) sizes the per-frame step.
    const { next, thrusting } = leadInterceptStep(
      current,
      targetNow,
      SHIP_SPEED,
      SHIP_SPEED * this.speedMultiplier,
      ORBITAL_K,
      THRUST_EPSILON,
      dt,
    )
    this.underThrust = thrusting
    this.applyElements(next)
  }

  private arriveIdle(): void {
    this.shipState = 'idle'
    this.target = null
    this.isScanJob = false
    this.pushToStore()
  }

  beginCollecting(): void {
    this.collectSlotProgress.clear() // callers must init progress entries AFTER this call
    this.shipState = 'collecting-nets'
    this.pushToStore()
  }

  /** Abandon the in-flight maneuver so the next tasked leg re-plans from current conditions
   *  (WI 757 preemption): drop the executor and clear the rotation flag; position is unchanged. */
  abortManeuver(): void {
    this.executor = null
    this.maneuverRotating = false
  }

  departForBase(slotTarget?: { x: number; y: number }): void {
    this.collectSlotProgress.clear()
    this.assignedTask = null // no longer on a dispatch task (WI 757)
    this.shipState = 'traveling-to-base'
    // Fall back to the live base position (the base orbits); the scene also
    // re-targets in-flight ships each frame to track the moving slot/base.
    this.target = slotTarget ? { ...slotTarget } : { x: this.base.x, y: this.base.y }
    this.asteroidTarget = null
    this.isScanJob = false
    this.waitOrbitalAngle = null
    this.minerTarget = null
    this.pushToStore()
  }

  private beginUnloading(): void {
    this.emit('begin-unloading')
    this.shipState = 'unloading'
    this.target = null
    this.collectSlotProgress.clear() // drop stale collection progress; unload sets its own
    const hasCargoContents = Object.values(this.cargoContents).some(v => (v ?? 0) > 0)
    if (hasCargoContents) {
      this.unloadTimer = 0
      this.progressBarGfx = this.scene.add.graphics()
      this.progressBarGfx.setDepth(this.depth + 1)
    } else {
      this.unloadTimer = UNLOAD_DURATION
    }
    // A cargo-net slot, or a carried (in-transit) auto-miner, is a timed
    // attachment-unload item handled one-per-interval by the scene.
    const hasAttachItems = this.attachmentPoints.some(
      ap => ap.payload?.kind === 'cargo-net' || ap.payload?.kind === 'auto-miner',
    )
    if (hasAttachItems) {
      this.attachUnloadActive = true
      this.attachUnloadTimer = 0
      this.attachUnloadGfx = this.scene.add.graphics()
      this.attachUnloadGfx.setDepth(this.depth + 1)
    } else {
      this.attachUnloadActive = false
      this.attachUnloadTimer = ATTACHMENT_UNLOAD_DURATION
    }
    this.pushToStore()
  }

  /**
   * Called by the scene after each attachment net is drained: re-arm the per-net
   * timer if more nets remain, otherwise end the attach-unload phase.
   */
  armNextAttachUnload(hasMore: boolean): void {
    if (hasMore) {
      this.attachUnloadTimer = 0
    } else {
      this.attachUnloadActive = false
      this.collectSlotProgress.clear()
      if (this.attachUnloadGfx !== null) {
        this.attachUnloadGfx.destroy()
        this.attachUnloadGfx = null
      }
    }
    this.pushToStore()
  }

  private updateUnloading(dt: number): void {
    // Draw attachment net bar (above cargo bar)
    if (this.attachUnloadGfx !== null) {
      const fill = Math.min(this.attachUnloadTimer / ATTACHMENT_UNLOAD_DURATION, 1)
      const barX = this.x - UNLOAD_BAR_WIDTH / 2
      const barY = this.y - ATTACH_BAR_Y_OFFSET
      this.attachUnloadGfx.clear()
      this.attachUnloadGfx.fillStyle(0x222222, 0.7)
      this.attachUnloadGfx.fillRect(barX, barY, UNLOAD_BAR_WIDTH, UNLOAD_BAR_HEIGHT)
      this.attachUnloadGfx.fillStyle(ATTACH_BAR_COLOR, 1)
      this.attachUnloadGfx.fillRect(barX, barY, UNLOAD_BAR_WIDTH * fill, UNLOAD_BAR_HEIGHT)
    }

    // Draw cargo bay bar
    if (this.progressBarGfx !== null) {
      const fill = Math.min(this.unloadTimer / UNLOAD_DURATION, 1)
      const barX = this.x - UNLOAD_BAR_WIDTH / 2
      const barY = this.y - UNLOAD_BAR_Y_OFFSET
      this.progressBarGfx.clear()
      this.progressBarGfx.fillStyle(0x222222, 0.7)
      this.progressBarGfx.fillRect(barX, barY, UNLOAD_BAR_WIDTH, UNLOAD_BAR_HEIGHT)
      this.progressBarGfx.fillStyle(0x88ccff, 1)
      this.progressBarGfx.fillRect(barX, barY, UNLOAD_BAR_WIDTH * fill, UNLOAD_BAR_HEIGHT)
    }

    // Silo soft-caps: in-flight cargo always unloads (never stranded), even if it
    // pushes the silo transiently over capacity. Back-pressure is applied upstream
    // by halting new acquisition (auto-designate) once the silo is full.

    // Advance attachment timer — one item drains per ATTACHMENT_UNLOAD_DURATION.
    // The scene drains an item on each tick and re-arms via armNextAttachUnload.
    if (this.attachUnloadActive) {
      this.attachUnloadTimer = Math.min(this.attachUnloadTimer + dt, ATTACHMENT_UNLOAD_DURATION)
      // Show per-slot progress on the current item (first net, else first miner).
      this.collectSlotProgress.clear()
      let curIdx = this.attachmentPoints.findIndex(ap => ap.payload?.kind === 'cargo-net')
      if (curIdx === -1) curIdx = this.attachmentPoints.findIndex(ap => ap.payload?.kind === 'auto-miner')
      if (curIdx !== -1) this.collectSlotProgress.set(curIdx, this.attachUnloadTimer / ATTACHMENT_UNLOAD_DURATION)
      if (this.attachUnloadTimer >= ATTACHMENT_UNLOAD_DURATION) {
        this.emit('attachment-unload-tick')
      }
    }

    // Advance cargo timer
    this.unloadTimer += dt
    this.pushToStore()
    if (this.unloadTimer < UNLOAD_DURATION) return
    if (this.attachUnloadActive) return

    // Cargo + attachments done — deposit once (idempotent after the bay is emptied).
    if (Object.values(this.cargoContents).some(v => (v ?? 0) > 0)) {
      this.base.acceptCargo(this.cargoContents)
      this.cargoContents = {}
    }
    // Stay docked until the tanks are topped — the scene refuels them gradually (WI 629).
    if (
      this.thrusterFuel < HAULER_FUEL_MAX ||
      this.rcsFuel < HAULER_RCS_MAX ||
      this.battery < HAULER_BATTERY_MAX
    ) {
      this.pushToStore()
      return
    }
    this.unloadTimer = 0
    this.destroyProgressBar()
    this.shipState = 'idle'
    this.pushToStore()
    this.emit('unload-complete')
  }

  private destroyProgressBar(): void {
    if (this.progressBarGfx !== null) {
      this.progressBarGfx.destroy()
      this.progressBarGfx = null
    }
    if (this.attachUnloadGfx !== null) {
      this.attachUnloadGfx.destroy()
      this.attachUnloadGfx = null
    }
  }

  /**
   * Draws a row of markers below the hull, one per attachment point, so the
   * payload aboard each slot is legible: empty (faint outline), reserved/incoming
   * (hollow, colored by target kind), carried auto-miner (cyan), cargo-net
   * (amber), net-store (grey). Called each frame; follows the hull.
   */
  destroy(fromScene?: boolean): void {
    this.destroyProgressBar()
    if (this.slotGfx !== null) {
      this.slotGfx.destroy()
      this.slotGfx = null
    }
    if (this.exhaustPlume !== null) {
      this.exhaustPlume.destroy()
      this.exhaustPlume = null
    }
    if (this.thrusterSound !== null) {
      this.thrusterSound.destroy()
      this.thrusterSound = null
    }
    if (this.thrusterStartSound !== null) {
      this.thrusterStartSound.destroy()
      this.thrusterStartSound = null
    }
    if (this.thrusterStopSound !== null) {
      this.thrusterStopSound.destroy()
      this.thrusterStopSound = null
    }
    if (this.exhaustEmitter !== null) {
      this.exhaustEmitter.destroy()
      this.exhaustEmitter = null
    }
    if (this.rcsEmitter !== null) {
      this.rcsEmitter.destroy()
      this.rcsEmitter = null
    }
    super.destroy(fromScene)
  }

  private ensureEmitters(): void {
    if (this.exhaustPlume !== null || this.exhaustEmitter !== null) return
    if (!this.scene.textures.exists(PARTICLE_TEXTURE_KEY)) return
    if (this.scene.textures.exists(FLAME_TEXTURE_KEY)) {
      // Generated flame as a stretched additive billboard: a directional jet straight out the
      // back (not a radial puff). Origin near the hot end so it attaches at the nozzle.
      this.exhaustPlume = this.scene.add
        .image(0, 0, FLAME_TEXTURE_KEY)
        .setBlendMode(Phaser.BlendModes.ADD)
        .setOrigin(0.5, 0.15)
        .setVisible(false)
        .setDepth(this.depth - 1)
    } else {
      // Fallback: the procedural soft-dot exhaust (tinted) when the flame sprite is absent.
      this.exhaustEmitter = this.scene.add.particles(0, 0, PARTICLE_TEXTURE_KEY, {
        lifespan: 420,
        speed: { min: 30, max: 70 },
        scale: { start: 0.55, end: 0 },
        alpha: { start: 0.85, end: 0 },
        tint: [0xffffff, 0xffd27f, 0xff8a3c],
        blendMode: 'ADD',
        frequency: 28,
        quantity: 1,
        emitting: false,
      })
      this.exhaustEmitter.setDepth(this.depth - 1)
    }
    this.rcsEmitter = this.scene.add.particles(0, 0, PARTICLE_TEXTURE_KEY, {
      lifespan: 260,
      speed: { min: 10, max: 30 },
      scale: { start: 0.3, end: 0 },
      alpha: { start: 0.7, end: 0 },
      tint: [0xcfe8ff, 0xffffff],
      blendMode: 'ADD',
      emitting: false,
    })
    this.rcsEmitter.setDepth(this.depth - 1)
    // Thruster audio: looping burn bed + ignition/shutdown one-shot transients. Each asset-absent safe.
    if (this.thrusterSound === null && this.scene.cache.audio.exists(THRUSTER_SOUND_KEY)) {
      this.thrusterSound = this.scene.sound.add(THRUSTER_SOUND_KEY, { loop: true, volume: 0.35 })
    }
    if (this.thrusterStartSound === null && this.scene.cache.audio.exists(THRUSTER_START_SOUND_KEY)) {
      this.thrusterStartSound = this.scene.sound.add(THRUSTER_START_SOUND_KEY, { volume: 0.4 })
    }
    if (this.thrusterStopSound === null && this.scene.cache.audio.exists(THRUSTER_STOP_SOUND_KEY)) {
      this.thrusterStopSound = this.scene.sound.add(THRUSTER_STOP_SOUND_KEY, { volume: 0.4 })
    }
  }

  /**
   * Drive thruster exhaust and RCS-puff particles from the current motion state.
   * Called each frame by the scene after updateSteering. Exhaust streams behind
   * the hull while in transit; RCS fires intermittent flank puffs while
   * maneuvering (holding station on RCS).
   */
  updateThrusters(dt: number): void {
    this.ensureEmitters()
    if (this.rcsEmitter === null) return

    const rad = Phaser.Math.DegToRad(this.heading)

    // Continuous exhaust plume behind the hull while actively burning (not while coasting).
    if (this.underThrust) {
      const rearX = this.x - Math.cos(rad) * EXHAUST_OFFSET
      const rearY = this.y - Math.sin(rad) * EXHAUST_OFFSET
      if (this.exhaustPlume !== null) {
        // Directional billboard: local +Y points along (heading+180), i.e. straight out the back;
        // flicker the length a little for life.
        const flick = 0.8 + Math.random() * 0.35
        this.exhaustPlume.setPosition(rearX, rearY)
        this.exhaustPlume.setAngle(this.heading + 90)
        this.exhaustPlume.setDisplaySize(PLUME_WIDTH, PLUME_LENGTH * flick)
        this.exhaustPlume.setAlpha(0.8 + Math.random() * 0.2)
        this.exhaustPlume.setVisible(true)
      } else if (this.exhaustEmitter !== null) {
        this.exhaustEmitter.setPosition(rearX, rearY)
        const back = this.heading + 180
        this.exhaustEmitter.setEmitterAngle({ min: back - EXHAUST_SPREAD, max: back + EXHAUST_SPREAD })
        this.exhaustEmitter.emitting = true
      }
    } else {
      if (this.exhaustPlume !== null) this.exhaustPlume.setVisible(false)
      if (this.exhaustEmitter !== null) this.exhaustEmitter.emitting = false
    }

    // Engine audio is gated on the transit STATE, not the per-frame `underThrust` gate:
    // the latter flickers as the lead-intercept makes tiny course corrections across
    // THRUST_EPSILON, which would rapid-fire the ignition/shutdown one-shots and chop the
    // loop. Tied to inTransit it fires once per trip — ignition on departure, shutdown on
    // arrival. (The plume above stays on `underThrust` so it still cuts during a coast.)
    if (this.inTransit()) {
      if (this.thrusterSound !== null && !this.thrusterSound.isPlaying) {
        this.thrusterSound.play()
        this.thrusterStartSound?.play()
      }
    } else {
      if (this.thrusterSound !== null && this.thrusterSound.isPlaying) {
        this.thrusterSound.stop()
        this.thrusterStopSound?.play()
      }
    }

    // Intermittent RCS puffs from a flank while maneuvering on RCS, or while flipping the
    // hull retrograde before a brake burn (WI 770 — reads as an RCS-powered rotation).
    if (this.inManeuver() || this.maneuverRotating) {
      this.rcsPuffCooldown -= dt
      if (this.rcsPuffCooldown <= 0) {
        this.rcsPuffCooldown = RCS_PUFF_INTERVAL
        const side = Math.random() < 0.5 ? 1 : -1
        const px = this.x + Math.cos(rad + Math.PI / 2) * RCS_FLANK_OFFSET * side
        const py = this.y + Math.sin(rad + Math.PI / 2) * RCS_FLANK_OFFSET * side
        this.rcsEmitter.explode(Phaser.Math.Between(1, 3), px, py)
      }
    } else {
      this.rcsPuffCooldown = 0
    }
  }

  drawSlotIndicators(): void {
    if (this.slotGfx === null) {
      this.slotGfx = this.scene.add.graphics()
      this.slotGfx.setDepth(this.depth + 1)
    }
    const g = this.slotGfx
    g.clear()

    const n = this.attachmentPoints.length
    const s = SLOT_MARKER_SIZE
    const totalW = n * s + (n - 1) * SLOT_MARKER_GAP
    let mx = this.x - totalW / 2
    const my = this.y + SLOT_INDICATOR_Y_OFFSET

    for (let i = 0; i < n; i++) {
      const p = this.attachmentPoints[i].payload
      const progress = this.collectSlotProgress.get(i)
      const color =
        p?.kind === 'auto-miner' || (p?.kind === 'reserved' && p.forKind === 'auto-miner') ? SLOT_COLOR_MINER
        : p?.kind === 'net-store' ? SLOT_COLOR_STORE
        : p === null ? SLOT_COLOR_EMPTY
        : SLOT_COLOR_NET // cargo-net or reserved-for-net
      if (progress !== undefined) {
        // Operation in progress: outline + fill. Loading fills bottom-up; unloading
        // drains (empties) the slot as it goes.
        const c = p === null ? SLOT_COLOR_NET : color
        g.lineStyle(1, c, 0.9)
        g.strokeRect(mx, my, s, s)
        const clamped = Math.min(Math.max(progress, 0), 1)
        const fh = s * (this.shipState === 'unloading' ? 1 - clamped : clamped)
        g.fillStyle(c, 1)
        g.fillRect(mx, my + (s - fh), s, fh)
      } else if (p === null) {
        g.lineStyle(1, SLOT_COLOR_EMPTY, 0.5)
        g.strokeRect(mx, my, s, s)
      } else if (p.kind === 'reserved') {
        g.lineStyle(1, color, 0.9)
        g.strokeRect(mx, my, s, s)
      } else {
        g.fillStyle(color, p.kind === 'net-store' ? 0.9 : 1)
        g.fillRect(mx, my, s, s)
      }
      mx += s + SLOT_MARKER_GAP
    }
  }

  select(): void {
    this.isSelected = true
    this.pushToStore()
  }

  deselect(): void {
    this.isSelected = false
    selectedShip.set(null)
  }

  pushToStore(): void {
    if (!this.isSelected) return
    selectedShip.set({
      id: this.id,
      name: this.shipName,
      state: this.shipState,
      cargoCapacity: this.cargoCapacity,
      cargoUpgradeLevel: this.cargoUpgradeLevel,
      cargoContents: { ...this.cargoContents },
      // Reservations are in-flight claims, not real payloads — serialize as empty
      // so a reloaded slot is released (the target miner/net re-advertises).
      attachmentPoints: this.attachmentPoints.map(ap => ({
        ...ap,
        payload: ap.payload && ap.payload.kind !== 'reserved' ? { ...ap.payload } : null,
      })),
      unloadProgress: this.shipState === 'unloading'
        ? Math.min(this.unloadTimer / UNLOAD_DURATION, 1)
        : 0,
      attachUnloadProgress: Math.min(this.attachUnloadTimer / ATTACHMENT_UNLOAD_DURATION, 1),
      collectSlotProgress: Object.fromEntries(this.collectSlotProgress) as Record<number, number>,
      thrusterFuel: this.thrusterFuel,
      rcsFuel: this.rcsFuel,
      battery: this.battery,
      chargeToggle: this.chargeToggle,
    })
  }
}
