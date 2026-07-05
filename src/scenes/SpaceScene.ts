import Phaser from 'phaser'
import { shipHasFreeMediumSlot, shipHasFreeSmallSlot, shipCarriesScanner, shipCarriesCharge } from './dispatchLogic'
import {
  taskValue, mineOreValue, batteryRescueUrgency, assignByValue, netPriority, preemptionMargin,
  shouldReturnToBase, RETURN_FUEL_MARGIN,
  type Candidate,
  MINER_EQUIP_VALUE, NET_CONTENTS_VALUE, RESCUE_BASE, SCAN_BASE_VALUE, FRACTURE_BASE_VALUE, EMPTY_MINER_BONUS,
} from './dispatchValue'
import { checkNoUnnecessaryIdleness, checkNoStranding } from './dispatchInvariants'
// Dispatch-policy helpers are owned by the Dispatcher module (WI 755); it re-exports them
// from simLogic (unchanged logic).
import { Dispatcher, type DispatchSnapshot, type Task, designationsToRevert, chooseDock, shouldReleaseWaitingHauler, planNetCollection } from './dispatcher'
import type { AttachmentPayload } from '../state/attachmentTypes'
import { nanoid } from 'nanoid'
import { get } from 'svelte/store'
import { generateWorld, generateCompanyAsteroid } from '../world/worldGenerator'
import { computeServiceSlots, SERVICE_SLOT_COUNT, type SlotPosition } from '../world/serviceSlots'
import { computeHangarBays, HANGAR_BAY_COUNT, HANGAR_PRESSURIZED_FACTOR, type HangarPosition } from '../world/hangarBays'
import {
  ASTEROID_TEXTURE_SIZE,
  RESOURCE_COLORS,
  RESOURCE_SELL_PRICES,
  COMPANY_ARRIVAL_BASE_INTERVAL,
  COMPANY_ARRIVAL_MIN_INTERVAL,
  COMPANY_ASTEROID_MAX_COUNT,
  ORBITAL_K,
  SHIP_PARK_RADIUS,
  SHIP_PARK_ORBIT_RATE,
  AUTO_DISPATCH_INTERVAL,
  type ResourceType,
} from '../world/worldConfig'
import { Asteroid } from '../entities/Asteroid'
import { Base, generateBaseTexture, BASE_STORAGE_CAPACITY, ORE_SILO_CAPACITY } from '../entities/Base'
import { Planet, generatePlanetTexture, PLANET_VARIANT_COUNT, PLANET_RADIUS } from '../entities/Planet'
import {
  Ship,
  generateShipTexture,
  generateParticleTexture,
  DRAG_ORDER_THRESHOLD,
  CARGO_CAPACITY_TIERS,
  CARGO_UPGRADE_COSTS,
  MAX_UPGRADE_LEVEL,
  UPGRADE_HANGAR_DURATION,
  HAULER_FUEL_MAX,
  HAULER_RCS_MAX,
  HAULER_BATTERY_MAX,
  HAULER_REFUEL_FUEL_RATE,
  HAULER_REFUEL_RCS_RATE,
  HAULER_REFUEL_BATTERY_RATE,
  HAULER_FIELD_CHARGE_FUEL_RATE,
  HAULER_FIELD_CHARGE_BATTERY_RATE,
  HAULER_ATTACH_MANEUVER_MS,
  MANEUVER_FLOOR_MARGIN,
  PARTICLE_TEXTURE_KEY,
} from '../entities/Ship'
import { refuelStep, refuelCharge } from '../world/refuel'

import {
  AutoMiner,
  generateAutoMinerTexture,
  MINER_INITIAL_NETS,
  MINER_DEPLOY_DURATION_MS,
  MINER_DEPLOY_PROXIMITY,
  RESUPPLY_DURATION_MS,
  ATTACH_FAILURE_PROB,
  ATTACH_MAX_RETRIES,
  ATTACH_DRIFT_DURATION_MS,
  ATTACH_RETRY_DELAY_MS,
  ATTACH_COOLDOWN_MS,
  CONDITION_DEGRADE_PER_FAIL,
  CONDITION_MAX_PENALTY,
  CONDITION_CAP_THRESHOLD,
  CATASTROPHIC_FAIL_PROB,
  MINER_REPAIR_DURATION_MS,
  MINER_BATTERY_MAX,
  MINER_BATTERY_DRAIN_BEACONING,
  conditionPenaltyFraction,
  type AutoMinerState,
} from '../entities/AutoMiner'
import {
  CargoNet,
  generateCargoNetTexture,
  NET_LEAKAGE_FRACTION,
  NET_COLLECT_DURATION_MS,
  TETHER_LINE_COLOR,
  TETHER_LINE_ALPHA,
} from '../entities/CargoNet'
import { gameState, type SaveState } from '../state/gameState'
import { commandQueue, type GameCommand } from '../state/commandStore'
import { selectedAsteroid, selectedShip } from '../state/shipStore'
import { basePanelOpen, stationUsage } from '../state/baseStore'
import { fleetSummary } from '../state/fleetStore'
import { Fleet, DEFAULT_OWNER } from '../state/fleet'
import { designationQueue, type MiningDesignation } from '../state/designationStore'
import {
  activeBeacons,
  autoMinerSummary,
  attachNotifications,
  minerAvailability,
  type BeaconData,
  type AttachNotification,
} from '../state/autoMinerStore'
import { GameSaveService } from '../services/GameSaveService'
import { getPrice } from '../world/pricingSeam'
import { flybyScale, asteroidProximityRadius, asteroidRadius, keplerianRate, toCartesian, fromCartesian, planTrip, planManeuverLeg, type OrbitalElements } from '../world/movement'
import { fractureChildren } from '../world/fracture'
import { effectivePrice } from '../world/infrastructure'
import { attachOffsetVec, bearingTo, gripAnchor } from '../world/minerAttach'
import { DEPTH_LEG_BACK, DEPTH_LEG_FRONT, DEPTH_NET } from '../state/entityConstants'
import {
  rigPose,
  stateToPoseKind,
  presentLegCount,
  shouldDrawLegs,
  MINER_LEG_COLOR,
  MINER_LEG_WIDTH,
  MINER_LEG_ATLAS_KEY,
  MINER_LEG_ATLAS_FRAME,
  MINER_LEG_FRAME_HEIGHT,
  MINER_LEG_SPRITE_WIDTH,
  MINER_LEG_ROPE_POINTS,
  isGrippableRadius,
  type AsteroidGrip,
} from '../world/minerRig'
import { stepToward, SHIP_SETTLE_SPEED } from '../world/arrivalSettle'
import { deployTransform, DEPLOY_SEQ_DURATION } from '../world/deployChoreography'
import { stepFollowCamera, initialFollowState, type FollowCameraState } from '../world/followCamera'
import { infrastructure } from '../state/infrastructureStore'
import type { LeverKey } from '../entities/Base'
import { createRng } from '../world/rng'
import {
  type MarketEvent, rollEvent, nextInterval, isExpired, combinedMultiplier,
} from '../world/marketEvents'
import { activeMarketEvents } from '../state/marketEventStore'
import { currentPrice } from '../world/market'
import { pushBounded } from '../world/history'
import { priceHistory, type PriceSample } from '../state/metricsStore'
import { checkEconomy } from '../world/economyInvariants'
import { checkIndustry } from '../world/industryInvariants'
import { checkMotion, checkManeuverPhase, type MotionEntity, type ManeuverPhaseEntity } from '../world/motionInvariants'
import { logInvariant } from '../state/invariantStore'
import { separate, PROCESSING_RATE } from '../world/processing'
import { oreSilo } from '../state/oreSiloStore'
import { helpOpen } from '../state/helpStore'

const METRICS_SAMPLE_INTERVAL = 1
const METRICS_MAX_SAMPLES = 180
const SCAN_DURATION_MS = 3000 // time a scanner-hauler holds at an asteroid to reveal its composition

const NOTIFICATION_DURATION_MS = 4000
const WORLD_SIZE = 8500
const MAX_ZOOM = 2
const PAN_SPEED = 500 // world units per second
const STAR_TEXTURE_SIZE = 2048
const BASE_X = 0
const BASE_Y = 650   // GEO orbit south of planet (planet center at 0,0)
const AUTO_SAVE_INTERVAL = 60 // real-world seconds

const STAR_LAYERS = [
  { key: 'stars-far',  count: 88, parallax: 0.07, brightMin: 120, largeChance: 0.00 },
  { key: 'stars-mid',  count: 60, parallax: 0.10, brightMin: 160, largeChance: 0.00 },
  { key: 'stars-near', count: 32, parallax: 0.14, brightMin: 200, largeChance: 0.40 },
] as const

const SELECTION_RING_COLOR = 0x44ffaa
const SELECTION_RING_RADIUS = 20
const SELECTION_RING_ALPHA = 0.8

// WI 817: resample a leg polyline into `n` points evenly spaced by arc length, returned in a
// rope's local space (each point = (world − root) / scale). Even arc spacing makes the leg
// texture map ~proportionally along the bent limb. Degenerate (zero-length) legs collapse to the
// root so the rope stays finite.
function resampleLocal(
  pts: { x: number; y: number }[],
  n: number,
  root: { x: number; y: number },
  scale: number,
): { x: number; y: number }[] {
  const segLen: number[] = []
  let total = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const d = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
    segLen.push(d)
    total += d
  }
  const toLocal = (p: { x: number; y: number }) => ({ x: (p.x - root.x) / scale, y: (p.y - root.y) / scale })
  if (total < 1e-6) return new Array(n).fill(0).map(() => toLocal(pts[0]))
  const out: { x: number; y: number }[] = []
  for (let k = 0; k < n; k++) {
    let target = (total * k) / (n - 1)
    let seg = 0
    while (seg < segLen.length - 1 && target > segLen[seg]) {
      target -= segLen[seg]
      seg++
    }
    const t = segLen[seg] > 1e-6 ? target / segLen[seg] : 0
    out.push(toLocal({
      x: pts[seg].x + (pts[seg + 1].x - pts[seg].x) * t,
      y: pts[seg].y + (pts[seg + 1].y - pts[seg].y) * t,
    }))
  }
  return out
}

const PROXIMITY_PLANET_RADIUS = 600
const PROXIMITY_BASE_RADIUS = 250
const PROXIMITY_ASTEROID_RADIUS = 120  // base radius; scaled per-asteroid by size category
const PROXIMITY_MIN_SPEED = 0.25
// Fly-by "looming": a hauler scales up to this multiple of its spawn size at full slowdown.
const SHIP_FLYBY_MAX_SCALE = 1.5
// No-frozen-entity dev check (WI 627): sample visible entity positions no more often than
// this (game seconds); flag any that moved less than the epsilon since their prior sample.
const MOTION_SAMPLE_INTERVAL = 1.0
const MOTION_EPSILON = 1 // px; far below the slowest entity's per-interval orbital travel
// Max seconds any single burn-coast-burn phase may legitimately last (WI 753). The longest
// legit phase is a full coast across the playfield (~2×2550px ÷ 180px/s ≈ 28s); 60s is a
// generous cap so a slow-but-legal transfer never false-positives, but a true stall trips it.
const MANEUVER_PHASE_MAX_SECONDS = 60

const MINIMAP_SIZE = 180
const MINIMAP_MARGIN = 10
const MINIMAP_ALPHA = 0.65
const MINIMAP_DOT_PLANET = 6
const MINIMAP_DOT_BASE = 4
const MINIMAP_DOT_SHIP = 3
const MINIMAP_DOT_ASTEROID = 2
const MINIMAP_COLOR_BG = 0x050a14
const MINIMAP_COLOR_BORDER = 0x334466
const MINIMAP_COLOR_PLANET = 0x3a6090
const MINIMAP_COLOR_BASE = 0x88ccff
const MINIMAP_COLOR_ASTEROID = 0x777788
const MINIMAP_COLOR_COMPANY = 0x44ffdd
const MINIMAP_COLOR_SHIP = 0xffee44
const MINIMAP_COLOR_BEACON = 0xffaa44

export class SpaceScene extends Phaser.Scene {
  private starLayers: Phaser.GameObjects.TileSprite[] = []
  private asteroids: Asteroid[] = []
  private asteroidMap: Map<string, Asteroid> = new Map()
  private ships: Ship[] = []
  private autoMiners: AutoMiner[] = []
  private autoMinerMap: Map<string, AutoMiner> = new Map()
  // Authoritative keyed registry of owned ships + miners (WI 754); the Dispatcher (WI 755+)
  // will operate over it. Populated in parallel with the arrays above; not yet consumed.
  private fleet = new Fleet<Ship, AutoMiner>()
  // Owns the unified dispatch task list (WI 755): reconcile sweep + event intake, one
  // assignment pass in source-priority order; execution stays in the per-kind helpers below.
  private dispatcher = new Dispatcher()
  private cargoNets: CargoNet[] = []
  private cargoNetMap: Map<string, CargoNet> = new Map()
  private shipMinerRecoveryTargets: Map<string, string> = new Map()
  // shipId -> orphaned cargo-net id the ship is travelling to collect.
  private shipNetRecoveryTargets: Map<string, string> = new Map()
  // Ships currently performing the timed attach/recovery maneuver (one-shot guard).
  private shipAttachManeuver: Map<string, number> = new Map() // shipId -> maneuver start (ms)
  // WI 745: ships mid deploy-delivery choreography. shipId -> { start ms, inward angle (rad,
  // toward the asteroid at deploy start) }. Transient (not persisted); drives the scripted
  // offset/heading layered on the parked orbit point, and guards return/collect while it runs.
  private shipDeploySeq: Map<string, { start: number; inward: number }> = new Map()
  // asteroidId -> scene time (ms) until which the asteroid is undeployable after an
  // attach-retry exhaustion. Transient (not persisted). See ATTACH_COOLDOWN_MS.
  private attachCooldowns: Map<string, number> = new Map()
  private attachRetryCount: Map<string, number> = new Map()
  private base!: Base
  private selectedShip: Ship | null = null
  private selectedAutoMinerEntity: AutoMiner | null = null
  private selectedCargoNetEntity: CargoNet | null = null
  private tetherGfx: Phaser.GameObjects.Graphics | null = null
  // WI 805/819: presentation-only articulated legs drawn around each visible miner each frame.
  // Two pooled layers for the WI 819 two-pass hug: `minerRigBackGfx` (behind asteroids) draws
  // non-grip legs whole and the distal (knee→tip) of gripping legs; `minerRigFrontGfx` (above
  // asteroids, below bodies) draws the proximal (root→knee) of gripping legs, connected to the
  // body. Created in create() before any dynamic miner.
  private minerRigGfx: Phaser.GameObjects.Graphics | null = null
  private minerRigFrontGfx: Phaser.GameObjects.Graphics | null = null
  // WI 817: pooled leg ropes (one per drawn leg) when the WI 818 leg atlas is loaded; grown on
  // demand, reused each frame, tail hidden. Empty (and unused) in the stroke-fallback path.
  private minerLegRopes: Phaser.GameObjects.Rope[] = []
  // WI 811: heading (radians) of the hauler each carried (in-transit) miner clings to, so the
  // rig draws its `hauled` legs trailing behind travel. Rebuilt each frame; transient.
  private haulOrientByMiner: Map<string, number> = new Map()
  private selectionRing: Phaser.GameObjects.Graphics | null = null
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys
  private wasd!: {
    up: Phaser.Input.Keyboard.Key
    down: Phaser.Input.Keyboard.Key
    left: Phaser.Input.Keyboard.Key
    right: Phaser.Input.Keyboard.Key
  }
  private isDragging = false
  private dragLastX = 0
  private dragLastY = 0
  private rightDownX = 0
  private rightDownY = 0
  private minZoom = 0.1
  private gameClock = 0
  private autoSaveAccumulator = 0
  private marketPushAccumulator = 0
  private marketEvents: MarketEvent[] = []
  private nextEventAt = 0
  private eventSeed = 0
  private metricsSampleAccumulator = 0
  private shipScanStart = new Map<string, number>()
  // WI 840: fracture-hauler ids whose charge-delivery choreography has begun this arrival, so the
  // scene fires the 745 verb + schedules detonation exactly once per delivery.
  private shipChargeDeliveryStarted = new Set<string>()
  private priceSeries: Record<ResourceType, PriceSample[]> = {
    iron: [], ice: [], silicates: [], 'rare-metals': [],
  }
  private companyArrivalAccumulator = 0
  private followCam = false
  private followTarget: (Phaser.GameObjects.GameObject & { x: number; y: number }) | null = null
  // WI 845: scene-owned follow so the focused subject stays locked to screen centre while it orbits
  // (Phaser's lerp-follow trailed a fast/curved target). `followState` gates the brief acquisition
  // glide → hard lock; `followCenter` is the camera centre we advance each frame via stepFollowCamera.
  private followState: FollowCameraState = initialFollowState()
  private followCenter = { x: 0, y: 0 }
  private minimap!: Phaser.GameObjects.Graphics
  // Service-slot / hangar geometry stored as offsets from the base center; live
  // positions = base position + offset (the base orbits, so these are dynamic).
  private slotOffsets: SlotPosition[] = []
  private slotOccupants: Array<string | null> = []
  private hangarOffsets: HangarPosition[] = []
  private hangarOccupants: Array<string | null> = []
  private slotMarkerGfx: Phaser.GameObjects.Graphics | null = null
  private hangarMarkerGfx: Phaser.GameObjects.Graphics | null = null
  private baseLabel: Phaser.GameObjects.Text | null = null
  // Ships parked/holding at the base keep a fixed offset from it so they orbit with
  // the base (idle haulers, and slot-less haulers waiting to unload).
  private shipParkOffsets: Map<string, { dx: number; dy: number }> = new Map()
  private shipPendingUpgrades: Map<string, 'cargo'> = new Map()
  private shipPendingDesignationAsteroid: Map<string, string> = new Map()
  private designations: MiningDesignation[] = []
  private minerRepairs: Map<string, { slotIndex: number }> = new Map()
  private beforeUnloadHandler!: () => void

  constructor() {
    super({ key: 'SpaceScene' })
  }

  create(): void {
    this.gameClock = 0
    this.autoSaveAccumulator = 0
    this.buildStarLayers()
    this.generateAsteroidTextures()
    generateShipTexture(this)
    generateParticleTexture(this)
    generateBaseTexture(this)
    generatePlanetTexture(this)
    generateAutoMinerTexture(this)
    generateCargoNetTexture(this)
    this.tetherGfx = this.add.graphics()
    this.minerRigGfx = this.add.graphics()
    this.minerRigGfx.setDepth(DEPTH_LEG_BACK)
    this.minerRigFrontGfx = this.add.graphics()
    this.minerRigFrontGfx.setDepth(DEPTH_LEG_FRONT)

    const save = GameSaveService.load()
    if (save !== null) {
      this.loadFromSave(save)
    } else {
      this.spawnBase()
      this.spawnWorld()
      this.spawnStarterShip()
      this.eventSeed = gameState.worldSeed >>> 0
      this.advanceSchedule(false) // schedule the first market event
      this.pushOreSiloStore(false)
    }

    // After the world (and thus worldSeed) is established in either path, so the planet
    // variant is deterministic and stable across reload.
    this.spawnPlanet()

    this.minimap = this.add.graphics()
    this.minimap.setScrollFactor(0)
    this.minimap.setDepth(1000)

    this.setupCamera()
    this.setupInput()
    this.scale.on('resize', (size: Phaser.Structs.Size) => this.onResize(size))

    this.beforeUnloadHandler = () => {
      GameSaveService.save(this.buildSaveState())
    }
    window.addEventListener('beforeunload', this.beforeUnloadHandler)

    this.time.addEvent({
      delay: AUTO_DISPATCH_INTERVAL * 1000,
      callback: this.autoDispatch,
      callbackScope: this,
      loop: true,
    })
  }

  shutdown(): void {
    window.removeEventListener('beforeunload', this.beforeUnloadHandler)
    // WI 794: drop the help subscription and force the overlay closed so it can't linger over the
    // menu after leaving play.
    this.helpUnsub?.()
    this.helpUnsub = null
    helpOpen.set(false)
  }

  private loadFromSave(save: SaveState): void {
    gameState.worldSeed = save.worldSeed
    gameState.gameClock = save.gameClock
    this.gameClock = save.gameClock

    // Restore asteroids from save (bypasses generateWorld — IDs and depletion are in save)
    this.asteroids = save.asteroids.map(data => new Asteroid(this, data))
    this.asteroidMap = new Map(this.asteroids.map(a => [a.id, a]))

    // Restore base
    this.base = new Base(this, BASE_X, BASE_Y)
    this.base.storage = { ...save.base.storage }
    this.base.storageCapacity = save.base.storageCapacity ?? BASE_STORAGE_CAPACITY
    for (const type of ['iron', 'ice', 'silicates', 'rare-metals'] as ResourceType[]) {
      this.base.markets[type].pressure = save.base.marketPressure?.[type] ?? 0
    }
    this.base.pushMarketToStore()
    this.base.solarCapacity = save.base.solarCapacity ?? 0
    this.base.propellantCapacity = save.base.propellantCapacity ?? 0
    this.base.foundryCapacity = save.base.foundryCapacity ?? 0
    this.base.oreQuantity = save.base.oreQuantity ?? 0
    this.base.oreComposition = save.base.oreComposition ?? { iron: 0, ice: 0, silicates: 0, 'rare-metals': 0 }
    this.base.oreSiloCapacity = save.base.oreSiloCapacity ?? ORE_SILO_CAPACITY
    this.pushOreSiloStore(false)
    // Restore market-event schedule (legacy/unscheduled saves get a fresh schedule).
    const me = save.marketEvents
    this.marketEvents = me?.active ? [...me.active] : []
    this.eventSeed = me?.seed ?? (save.worldSeed >>> 0)
    this.nextEventAt = me?.nextEventAt ?? 0
    if (this.nextEventAt === 0) this.advanceSchedule(false)
    activeMarketEvents.set([...this.marketEvents])
    this.base.credits = save.base.credits
    this.base.ownedDockCount = save.base.ownedDockCount ?? 0
    this.base.ownedHangarCount = save.base.ownedHangarCount ?? 0
    this.base.hangarPressurized = save.base.hangarPressurized ?? false
    this.base.stationMinerSlotCount = save.base.stationMinerSlotCount ?? 0
    this.base.stationMinerIds = [...(save.base.stationMinerIds ?? [])]
    this.base.autoDesignate = save.base.autoDesignate ?? false
    this.base.scannerCount = save.base.scannerCount ?? 0
    this.base.chargeCount = save.base.chargeCount ?? 0
    if (save.base.orbitalAngle !== undefined) this.base.orbitalAngle = save.base.orbitalAngle
    this.base.advanceOrbit(0) // reposition to the restored orbital angle
    this.base.pushToStore()

    this.baseLabel = this.add
      .text(this.base.x, this.base.y + 40, 'BASE', {
        color: '#88ccff',
        fontSize: '12px',
        fontFamily: 'monospace',
      })
      .setOrigin(0.5, 0)
    this.initSlots()
    this.initHangars()
    this.updateBaseAttachments()

    // Restore AutoMiners
    for (const snap of save.autoMiners) {
      const miner = new AutoMiner(this, snap.id)
      miner.owner = snap.owner ?? DEFAULT_OWNER
      miner.state = snap.state
      miner.condition = snap.condition ?? 1
      miner.battery = snap.battery ?? MINER_BATTERY_MAX
      miner.beaconReason = snap.beaconReason ?? null
      miner.activeResourceType = snap.activeResourceType ?? null
      miner.activeComposition = snap.activeComposition ?? null
      miner.asteroidId = snap.asteroidId
      miner.attachAngle = snap.attachAngle ?? null
      miner.spareNetCount = snap.spareNetCount
      miner.activeNetFill = snap.activeNetFill
      miner.tetheredNetIds = [...snap.tetheredNetIds]

      if (snap.asteroidId !== null) {
        const asteroid = this.asteroidMap.get(snap.asteroidId)
        if (asteroid) {
          const pos = gripAnchor(asteroid.x, asteroid.y, miner.attachAngle, asteroid.displayWidth / 2)
          miner.setPosition(pos.x, pos.y)
          miner.setVisible(true)
        } else {
          console.warn(`AutoMiner ${snap.id}: asteroid ${snap.asteroidId} not found, skipping`)
          miner.destroy()
          continue
        }
      } else if (snap.freeOrbitalRadius !== null && snap.freeOrbitalAngle !== null) {
        miner.freeOrbitalRadius = snap.freeOrbitalRadius
        miner.freeOrbitalAngle = snap.freeOrbitalAngle
        miner.setPosition(
          Math.cos(snap.freeOrbitalAngle) * snap.freeOrbitalRadius,
          Math.sin(snap.freeOrbitalAngle) * snap.freeOrbitalRadius - 20,
        )
        miner.setVisible(true)
      }

      this.autoMiners.push(miner)
      this.autoMinerMap.set(miner.id, miner)
      this.fleet.registerMiner(miner)
      this.attachMinerEvents(miner)
    }

    // Restore CargoNets (only full-tethered nets are persisted)
    for (const snap of save.cargoNets) {
      const net = new CargoNet(
        this,
        snap.composition,
        snap.quantity,
        snap.asteroidId,
        snap.id,
      )
      net.state = snap.state
      net.designatedForCollection = snap.designatedForCollection ?? false
      if (snap.freeOrbitalRadius != null && snap.freeOrbitalAngle != null) {
        // Orphaned net: restore its free-orbit position.
        net.freeOrbitalRadius = snap.freeOrbitalRadius
        net.freeOrbitalAngle = snap.freeOrbitalAngle
        net.setPosition(
          Math.cos(snap.freeOrbitalAngle) * snap.freeOrbitalRadius,
          Math.sin(snap.freeOrbitalAngle) * snap.freeOrbitalRadius,
        )
      } else if (snap.asteroidId) {
        const asteroid = this.asteroidMap.get(snap.asteroidId)
        if (asteroid) {
          const siblingCount = this.cargoNets.filter(n => n.asteroidId === snap.asteroidId).length
          const angle = (siblingCount / 4) * Math.PI * 2
          net.setPosition(asteroid.x + Math.cos(angle) * 18, asteroid.y + Math.sin(angle) * 18)
        }
      }
      this.cargoNets.push(net)
      this.cargoNetMap.set(net.id, net)
    }

    // Reposition nets belonging to free-orbiting miners (their asteroid is no longer in scene)
    for (const net of this.cargoNets) {
      const owningMiner = this.autoMiners.find(m => m.tetheredNetIds.includes(net.id))
      if (owningMiner && owningMiner.freeOrbitalRadius !== null) {
        const idx = owningMiner.tetheredNetIds.indexOf(net.id)
        const count = owningMiner.tetheredNetIds.length
        const angle = (idx / Math.max(1, count)) * Math.PI * 2
        net.setPosition(owningMiner.x + Math.cos(angle) * 18, owningMiner.y + Math.sin(angle) * 18)
        net.setVisible(true)
      }
    }

    // Restore ships — loop 1: create entities and reconstruct slot occupancy
    for (const snap of save.ships) {
      const ship = new Ship(
        this,
        snap.x,
        snap.y,
        snap.name,
        { x: BASE_X, y: BASE_Y },
        this.base,
        snap.id,
      )
      ship.owner = snap.owner ?? DEFAULT_OWNER
      ship.orbitalRadius = snap.orbitalRadius
      ship.orbitalAngle = snap.orbitalAngle
      ship.heading = snap.heading
      ship.shipState = snap.shipState
      ship.target = snap.target
      // Re-plan-on-load (WI 752): a ship restored mid-transit resumes its maneuver in-flight
      // (skips body clearance) rather than re-planning from a parked start. Harmless for
      // non-transit ships (the flag is recomputed each steering frame).
      ship.markManeuverResumed()
      ship.cargoContents = { ...snap.cargoContents }
      ship.unloadTimer = snap.unloadTimer
      ship.attachUnloadTimer = snap.attachUnloadTimer
      // Resume the timed attach-unload if mid-unload with nets or a carried miner aboard.
      ship.attachUnloadActive =
        snap.shipState === 'unloading' &&
        snap.attachmentPoints.some(ap => ap.payload?.kind === 'cargo-net' || ap.payload?.kind === 'auto-miner')
      ship.thrusterFuel = snap.thrusterFuel ?? HAULER_FUEL_MAX
      ship.rcsFuel = snap.rcsFuel ?? HAULER_RCS_MAX
      ship.battery = snap.battery ?? HAULER_BATTERY_MAX
      ship.chargeToggle = snap.chargeToggle ?? false
      ship.isScanJob = snap.isScanJob ?? false
      ship.cargoUpgradeLevel = snap.cargoUpgradeLevel
      ship.cargoCapacity = CARGO_CAPACITY_TIERS[snap.cargoUpgradeLevel]
      ship.attachmentPoints = snap.attachmentPoints
      ship.setAngle(snap.heading)

      if (snap.asteroidTargetId !== null) {
        ship.asteroidTarget = this.asteroidMap.get(snap.asteroidTargetId) ?? null
      }
      ship.waitOrbitalAngle = snap.waitOrbitalAngle

      // Restore dock slot assignment (public docks don't reserve occupancy)
      const savedSlot = snap.dockSlotIndex ?? null
      ship.dockIsPublic = snap.dockIsPublic ?? false
      if (savedSlot !== null && savedSlot >= 0 && savedSlot < this.slotOccupants.length) {
        ship.dockSlotIndex = savedSlot
        if (!ship.dockIsPublic) this.slotOccupants[savedSlot] = ship.id
      }

      // Restore hangar slot assignment
      const savedHangarSlot = snap.hangarSlotIndex ?? null
      if (savedHangarSlot !== null && savedHangarSlot >= 0 && savedHangarSlot < this.hangarOccupants.length) {
        ship.hangarSlotIndex = savedHangarSlot
        ship.hangarServiceTimer = snap.hangarServiceTimer ?? 0
        this.hangarOccupants[savedHangarSlot] = ship.id
      }

      this.ships.push(ship)
      this.base.registerShip(ship.id)
      this.fleet.registerShip(ship)
      this.attachShipEvents(ship)
    }

    // Rescue ships stuck in mid-animation states — loop 2: runs after slot occupancy is reconstructed
    for (const ship of this.ships) {
      if (ship.shipState === 'in-hangar') {
        // Hangar service timers are not resumed across sessions; rescue to idle and release slot
        this.releaseHangarSlot(ship)
        ship.shipState = 'idle'
        ship.pushToStore()
      } else if (ship.shipState === 'coasting') {
        ship.shipState = 'traveling-to-base'
        ship.target = { x: this.base.x, y: this.base.y }
        ship.pushToStore()
      } else if (ship.shipState === 'fetching-station-miner') {
        ship.shipState = 'idle'
        ship.target = null
        ship.pushToStore()
      } else if (ship.shipState === 'collecting-nets') {
        this.departShipForBase(ship)
      } else if (ship.shipState === 'resupplying-miner' && ship.asteroidTarget !== null) {
        // Complete the resupply immediately
        const miner = this.autoMiners.find(m => m.asteroidId === ship.asteroidTarget!.id)
        const netStoreSlot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'net-store')
        const transferred =
          netStoreSlot?.payload?.kind === 'net-store'
            ? Math.min(MINER_INITIAL_NETS + 1, netStoreSlot.payload.currentNets)
            : 0
        if (miner && transferred > 0 && netStoreSlot?.payload?.kind === 'net-store') {
          netStoreSlot.payload.currentNets -= transferred
          miner.spareNetCount += transferred - 1
          miner.state = 'mining'
        }
        ship.shipState = 'waiting-at-asteroid'
      } else if (ship.shipState === 'resupplying-miner') {
        ship.shipState = 'waiting-at-asteroid'
      } else if (ship.shipState === 'responding-to-beacon' || ship.shipState === 'loading-miner') {
        ship.shipState = 'idle'
        ship.asteroidTarget = null
        // Clear any pre-assigned auto-miner slot so the miner can re-beacon
        for (const ap of ship.attachmentPoints) {
          if (ap.payload?.kind === 'auto-miner') {
            const miner = this.autoMinerMap.get(ap.payload.minerId)
            if (miner && miner.state === 'in-transit') {
              miner.state = 'standby-beaconing'
              miner.beaconReason = 'depleted'
              miner.setVisible(true)
            }
            ap.payload = null
          }
        }
      }
    }

    // Rescue drifting miners: treat as standby-beaconing (retry is lost but miner is recoverable)
    // Rescue station-repair miners: timer is not resumed; try re-store or eject to beacon
    for (const miner of this.autoMiners) {
      if (miner.state === 'drifting') {
        miner.state = 'standby-beaconing'
        miner.beaconReason = 'stuck'
      } else if (miner.state === 'station-repair') {
        if (this.base.storeAutoMiner(miner.id)) {
          miner.state = 'station-stored'
        } else {
          miner.freeOrbitalRadius = this.base.orbitalRadius
          miner.freeOrbitalAngle = this.base.orbitalAngle + 0.15
          miner.setPosition(
            Math.cos(miner.freeOrbitalAngle) * miner.freeOrbitalRadius,
            Math.sin(miner.freeOrbitalAngle) * miner.freeOrbitalRadius - 20,
          )
          miner.state = 'standby-beaconing'
          miner.beaconReason = 'depleted'
          miner.setVisible(true)
        }
      }
    }

    // Populate active beacons from miners still beaconing after rescue
    const beaconList: BeaconData[] = []
    for (const miner of this.autoMiners) {
      if (miner.state === 'standby-beaconing') {
        beaconList.push({ id: miner.id, x: miner.x, y: miner.y })
        miner.startBeacon()
      }
    }
    activeBeacons.set(beaconList)

    // Restore designations; drop any whose asteroid is gone; demote claimed with missing ship
    const shipIds = new Set(this.ships.map(s => s.id))
    const asteroidIds = new Set(this.asteroids.map(a => a.id))
    this.designations = (save.designations ?? [])
      .filter(d => asteroidIds.has(d.asteroidId))
      .map(d => {
        if (d.status === 'claimed' && d.claimedByShipId !== null && !shipIds.has(d.claimedByShipId)) {
          return { ...d, status: 'queued' as const, claimedByShipId: null }
        }
        return { ...d }
      })
    designationQueue.set([...this.designations])
  }

  private buildSaveState(): SaveState {
    return {
      schemaVersion: 32,
      worldSeed: gameState.worldSeed,
      gameClock: this.gameClock,
      base: {
        storage: { ...this.base.storage },
        storageCapacity: this.base.storageCapacity,
        marketPressure: {
          iron:          this.base.markets.iron.pressure,
          ice:           this.base.markets.ice.pressure,
          silicates:     this.base.markets.silicates.pressure,
          'rare-metals': this.base.markets['rare-metals'].pressure,
        },
        solarCapacity: this.base.solarCapacity,
        propellantCapacity: this.base.propellantCapacity,
        foundryCapacity: this.base.foundryCapacity,
        oreQuantity: this.base.oreQuantity,
        oreComposition: this.base.oreComposition,
        oreSiloCapacity: this.base.oreSiloCapacity,
        credits: this.base.credits,
        ownedDockCount: this.base.ownedDockCount,
        ownedHangarCount: this.base.ownedHangarCount,
        hangarPressurized: this.base.hangarPressurized,
        stationMinerSlotCount: this.base.stationMinerSlotCount,
        stationMinerIds: [...this.base.stationMinerIds],
        autoDesignate: this.base.autoDesignate,
        scannerCount: this.base.scannerCount,
        chargeCount: this.base.chargeCount,
        orbitalAngle: this.base.orbitalAngle,
      },
      asteroids: this.asteroids.map(a => ({
        id: a.id,
        x: a.x,
        y: a.y,
        orbitalRadius: a.orbitalRadius,
        orbitalAngle: a.orbitalAngle,
        resourceType: a.resourceType,
        composition: a.composition,
        scanned: a.scanned,
        sizeCategory: a.sizeCategory,
        currentQuantity: a.currentQuantity,
        maxQuantity: a.maxQuantity,
        isCompany: a.isCompany,
      })),
      ships: this.ships.map(s => ({
        id: s.id,
        owner: s.owner,
        name: s.shipName,
        x: s.x,
        y: s.y,
        orbitalRadius: s.orbitalRadius,
        orbitalAngle: s.orbitalAngle,
        heading: s.heading,
        shipState: s.shipState,
        target: s.target,
        asteroidTargetId: s.asteroidTarget?.id ?? null,
        cargoContents: { ...s.cargoContents },
        cargoCapacity: s.cargoCapacity,
        cargoUpgradeLevel: s.cargoUpgradeLevel,
        attachmentPoints: s.attachmentPoints,
        unloadTimer: s.unloadTimer,
        attachUnloadTimer: s.attachUnloadTimer,
        waitOrbitalAngle: s.waitOrbitalAngle,
        dockSlotIndex: s.dockSlotIndex,
        dockIsPublic: s.dockIsPublic,
        hangarSlotIndex: s.hangarSlotIndex,
        hangarServiceTimer: s.hangarServiceTimer,
        thrusterFuel: s.thrusterFuel,
        rcsFuel: s.rcsFuel,
        battery: s.battery,
        chargeToggle: s.chargeToggle,
        isScanJob: s.isScanJob,
      })),
      autoMiners: this.autoMiners.map(m => ({
        id: m.id,
        owner: m.owner,
        state: m.state,
        condition: m.condition,
        asteroidId: m.asteroidId,
        freeOrbitalRadius: m.freeOrbitalRadius,
        freeOrbitalAngle: m.freeOrbitalAngle,
        attachAngle: m.attachAngle,
        technologyLevel: m.technologyLevel,
        spareNetCount: m.spareNetCount,
        activeNetFill: m.activeNetFill,
        tetheredNetIds: [...m.tetheredNetIds],
        battery: m.battery,
        beaconReason: m.beaconReason,
        activeResourceType: m.activeResourceType,
        activeComposition: m.activeComposition,
      })),
      cargoNets: this.cargoNets
        .filter(n => n.state === 'full-tethered')
        .map(n => ({
          id: n.id,
          state: n.state,
          resourceType: n.resourceType,
          composition: n.composition,
          quantity: n.quantity,
          asteroidId: n.asteroidId,
          freeOrbitalRadius: n.freeOrbitalRadius,
          freeOrbitalAngle: n.freeOrbitalAngle,
          designatedForCollection: n.designatedForCollection,
        })),
      designations: this.designations.map(d => ({
        id: d.id,
        asteroidId: d.asteroidId,
        kind: d.kind,
        status: d.status,
        claimedByShipId: d.claimedByShipId,
      })),
      marketEvents: { active: [...this.marketEvents], nextEventAt: this.nextEventAt, seed: this.eventSeed },
    }
  }

  private generateAsteroidTextures(): void {
    const resourceTypes = Object.keys(RESOURCE_COLORS) as ResourceType[]
    for (const type of resourceTypes) {
      const key = `asteroid-${type}`
      if (this.textures.exists(key)) continue
      const color = RESOURCE_COLORS[type]
      const s = ASTEROID_TEXTURE_SIZE
      const r = s / 2
      const gfx = this.make.graphics({ x: 0, y: 0 })
      gfx.fillStyle(color, 1)
      gfx.fillCircle(r, r, r)
      gfx.lineStyle(1, 0xffffff, 0.25)
      gfx.strokeCircle(r, r, r - 1)
      gfx.generateTexture(key, s, s)
      gfx.destroy()
    }
  }

  private spawnPlanet(): void {
    const variant = (gameState.worldSeed >>> 0) % PLANET_VARIANT_COUNT
    new Planet(this, variant)
  }

  private spawnWorld(): void {
    const seed = Math.floor(Math.random() * 0x100000000)
    gameState.worldSeed = seed
    const asteroidData = generateWorld(seed)
    this.asteroids = asteroidData.map(data => new Asteroid(this, data))
    this.asteroidMap = new Map(this.asteroids.map(a => [a.id, a]))
  }

  private spawnBase(): void {
    this.base = new Base(this, BASE_X, BASE_Y)
    this.baseLabel = this.add
      .text(this.base.x, this.base.y + 40, 'BASE', {
        color: '#88ccff',
        fontSize: '12px',
        fontFamily: 'monospace',
      })
      .setOrigin(0.5, 0)
    this.initSlots()
    this.initHangars()
    this.updateBaseAttachments()
  }

  private initSlots(): void {
    // Offsets from base center (recomputed against (0,0)); live positions add base.
    this.slotOffsets = computeServiceSlots(0, 0)
    this.slotOccupants = Array(SERVICE_SLOT_COUNT).fill(null)
    this.slotMarkerGfx = this.add.graphics()
  }

  private initHangars(): void {
    this.hangarOffsets = computeHangarBays(0, 0)
    this.hangarOccupants = Array(HANGAR_BAY_COUNT).fill(null)
    this.hangarMarkerGfx = this.add.graphics()
  }

  /** Live world position of dock slot `idx` (base position + offset). */
  private dockSlotPos(idx: number): { x: number; y: number } {
    return { x: this.base.x + this.slotOffsets[idx].x, y: this.base.y + this.slotOffsets[idx].y }
  }

  /** Live world position of hangar bay `idx` (base position + offset). */
  private hangarBayPos(idx: number): { x: number; y: number } {
    return { x: this.base.x + this.hangarOffsets[idx].x, y: this.base.y + this.hangarOffsets[idx].y }
  }

  /**
   * Places a hull at a (moving) rest point, gliding the residual arrival gap instead of snapping
   * (WI 788). `dt > 0` (per-frame) caps the move at `SHIP_SETTLE_SPEED·dt` so a large arrival gap
   * glides while a small tracking gap lands exactly; `dt <= 0` (init/load) uses an infinite cap so
   * placement is exact, preserving the old hard-pin behaviour.
   */
  private settlePin(ship: Ship, restX: number, restY: number, dt: number): void {
    const cap = dt > 0 ? SHIP_SETTLE_SPEED * dt : Number.POSITIVE_INFINITY
    const p = stepToward(ship.x, ship.y, restX, restY, cap)
    ship.setPosition(p.x, p.y)
  }

  /** Repositions the base label, slot/hangar markers, and docked/serviced ships to
   *  follow the (orbiting) base. Called each frame after the base advances (dt>0); init/load
   *  calls pass no dt so placement is exact. */
  private updateBaseAttachments(dt = 0): void {
    if (this.baseLabel) this.baseLabel.setPosition(this.base.x, this.base.y + 40)

    if (this.slotMarkerGfx) {
      this.slotMarkerGfx.clear()
      this.slotMarkerGfx.lineStyle(1, 0x88ccff, 0.25)
      for (let i = 0; i < this.slotOffsets.length; i++) {
        const p = this.dockSlotPos(i)
        this.slotMarkerGfx.strokeCircle(p.x, p.y, 8)
      }
    }
    if (this.hangarMarkerGfx) {
      this.hangarMarkerGfx.clear()
      this.hangarMarkerGfx.lineStyle(1, 0xffaa44, 0.30)
      for (let i = 0; i < this.hangarOffsets.length; i++) {
        const p = this.hangarBayPos(i)
        this.hangarMarkerGfx.strokeCircle(p.x, p.y, 12)
      }
    }

    // Keep ships glued to / aimed at their (moving) service slot or hangar bay.
    for (const ship of this.ships) {
      if (ship.dockSlotIndex !== null) {
        const pos = this.dockSlotPos(ship.dockSlotIndex)
        if (ship.shipState === 'unloading') this.settlePin(ship, pos.x, pos.y, dt)
        else if (ship.shipState === 'traveling-to-base') ship.target = pos
      }
      if (ship.hangarSlotIndex !== null) {
        const pos = this.hangarBayPos(ship.hangarSlotIndex)
        if (ship.shipState === 'in-hangar' || ship.shipState === 'entering-hangar') this.settlePin(ship, pos.x, pos.y, dt)
        else if (ship.shipState === 'traveling-to-hangar') ship.target = pos
      }
      if (ship.shipState === 'traveling-to-base' && ship.dockSlotIndex === null) {
        ship.target = { x: this.base.x, y: this.base.y }
      }
      if (ship.shipState === 'fetching-station-miner') {
        ship.target = { x: this.base.x, y: this.base.y }
      }

      // Station-keeping: idle haulers near the base, and slot-less haulers holding
      // to unload, keep a fixed offset from the base so they orbit with it.
      const stationKeep =
        (ship.shipState === 'idle' &&
          Phaser.Math.Distance.Between(ship.x, ship.y, this.base.x, this.base.y) <= PROXIMITY_BASE_RADIUS) ||
        (ship.shipState === 'unloading' && ship.dockSlotIndex === null)
      // Flag consumed by Ship.updateSteering (runs after this): an idle ship that is
      // station-kept holds its station offset rather than coasting on its own orbit.
      ship.stationKept = stationKeep
      if (stationKeep) {
        let off = this.shipParkOffsets.get(ship.id)
        if (!off) {
          off = { dx: ship.x - this.base.x, dy: ship.y - this.base.y }
          this.shipParkOffsets.set(ship.id, off)
        }
        ship.setPosition(this.base.x + off.dx, this.base.y + off.dy)
      } else {
        this.shipParkOffsets.delete(ship.id)
      }
    }
  }

  /** Pushes station capacity/usage to the UI store (change-guarded). */
  private pushStationUsage(): void {
    // Owned docks are occupancy-tracked (first ownedDockCount slots); public docks
    // are unlimited — count ships currently docked at a public dock.
    const ownedDocksInUse = this.slotOccupants.slice(0, this.base.ownedDockCount).filter(o => o !== null).length
    const publicDocksInUse = this.ships.filter(s => s.dockIsPublic && s.dockSlotIndex !== null).length
    const hangarsInUse = this.hangarOccupants.filter(o => o !== null).length
    const publicHangarsInUse = this.hangarOccupants.filter((o, i) => o !== null && i >= this.base.ownedHangarCount).length
    const usage = {
      minersStored: this.base.stationMinerIds.length,
      minerSlots: this.base.stationMinerSlotCount,
      ownedDocksInUse,
      ownedDocksTotal: this.base.ownedDockCount,
      publicDocksInUse,
      hangarsInUse,
      hangarsTotal: HANGAR_BAY_COUNT,
      publicHangarsInUse,
    }
    const key = JSON.stringify(usage)
    if (key === this.lastStationUsageKey) return
    this.lastStationUsageKey = key
    stationUsage.set(usage)
  }

  private lastStationUsageKey = ''
  private debugMode = false // off by default (WI 793); F9 toggles dev invariant checks + entity overlay
  private helpPaused = false // WI 794: sim frozen while the F1 help overlay is open
  private helpUnsub: (() => void) | null = null // subscription to the helpOpen store
  private debugLabels: Map<string, Phaser.GameObjects.Text> = new Map() // per-entity debug text
  private lastNoFitTargets: Set<string> = new Set() // open-task targets with no feasible ship (WI 759 overlay)
  // No-frozen-entity sweep (WI 627): last sampled positions of visible entities + the
  // clock at which they were taken, so the check runs on a fixed minimum interval.
  private motionSamples: Map<string, { x: number; y: number }> = new Map()
  private lastMotionSampleClock = -Infinity

  // Docks are effectively infinite: a returning hauler always docks — at a free
  // owned dock (no fee) if available, otherwise a public dock (fee, unlimited,
  // ships stack on a public dock-ring position). Never returns null.
  private assignDockSlot(ship: Ship): SlotPosition {
    // Per-ring public occupancy (WI 792): count public ships currently docked at each ring
    // position so chooseDock spreads this arrival onto the least-loaded one instead of stacking.
    const publicLoad = Array(SERVICE_SLOT_COUNT).fill(0)
    for (const s of this.ships) {
      if (s.dockIsPublic && s.dockSlotIndex !== null) publicLoad[s.dockSlotIndex]++
    }
    const choice = chooseDock(
      this.base.ownedDockCount,
      this.slotOccupants.map(o => o !== null),
      SERVICE_SLOT_COUNT - 1,
      publicLoad,
    )
    ship.dockSlotIndex = choice.index
    ship.dockIsPublic = choice.isPublic
    if (!choice.isPublic) this.slotOccupants[choice.index] = ship.id // owned: reserve
    return this.dockSlotPos(choice.index)
  }

  private releaseDockSlot(ship: Ship): void {
    const idx = ship.dockSlotIndex
    if (!ship.dockIsPublic && idx !== null && idx >= 0 && idx < this.slotOccupants.length) {
      this.slotOccupants[idx] = null
    }
    ship.dockSlotIndex = null
    ship.dockIsPublic = false
  }

  /** Selected-ship value/cost breakdown for its current assigned task (WI 759 overlay): task
   *  value, priced ETA, and net priority — so the value model is legible while tuning. */
  private assignmentBreakdown(ship: Ship): string | null {
    const t = ship.assignedTask
    if (!t) return null
    const taskA: Task = { key: t.key, kind: t.kind, owner: ship.owner, targetId: t.targetId }
    const spec = this.taskDispatchSpec(taskA)
    const cap = this.shipCapabilityFor(ship, taskA)
    if (!spec || !cap) return `${t.kind} (target gone)`
    const cost = this.tripCostFor(ship, spec, cap, fromCartesian(this.base.x, this.base.y))
    const value = spec.value + cap.readinessBonus
    const eta = Number.isFinite(cost.eta) ? cost.eta.toFixed(0) : '∞'
    return `${t.kind} v${Math.round(value)} eta${eta} np${Math.round(netPriority(value, cost.eta))}`
  }

  /** Whether an idle ship should return to base rather than keep loitering (WI 758): full, or its
   *  priced ship→base return leg (WI 751) is no longer affordable with the reachability margin. */
  private shipShouldReturnToBase(ship: Ship): boolean {
    const env = ship.maneuverEnvelope()
    const baseEl = fromCartesian(this.base.x, this.base.y)
    const leg = planManeuverLeg(
      { radius: ship.orbitalRadius, phase: ship.orbitalAngle },
      baseEl, keplerianRate(baseEl.radius, ORBITAL_K), env, this.maneuverFloor,
    )
    return shouldReturnToBase({
      hasFreeMediumSlot: shipHasFreeMediumSlot(ship),
      returnThruster: leg.thrusterFuel,
      returnRcs: leg.rcs,
      availThruster: env.thrusterFuel - env.emergencyReserve,
      availRcs: env.rcs,
      fuelMargin: RETURN_FUEL_MARGIN,
    })
  }

  /**
   * Collection-complete handler for a still-producing miner (WI 789): instead of always departing,
   * the hauler loiters at the asteroid to fill its remaining medium slot(s) — staying in
   * `waiting-at-asteroid` so the per-frame sweep collects the miner's next full net. It heads home
   * only when full or when its priced ship→base leg is no longer affordable with margin
   * (`shipShouldReturnToBase`, re-checked each dispatch tick while it waits, so it cannot strand).
   */
  private collectFromProducingMinerComplete(ship: Ship): void {
    if (this.shipShouldReturnToBase(ship)) {
      this.departShipForBase(ship)
      return
    }
    ship.shipState = 'waiting-at-asteroid'
    ship.pushToStore()
  }

  /** Release a ship from its current position (WI 758): return to base if full/fuel-marginal,
   *  else loiter in place — go idle and coast on its orbit, a cheap nearby-work candidate. */
  private returnOrLoiter(ship: Ship): void {
    if (this.shipShouldReturnToBase(ship)) {
      this.departShipForBase(ship)
      return
    }
    ship.asteroidTarget = null
    ship.isScanJob = false
    ship.isFractureJob = false
    ship.target = null
    ship.assignedTask = null
    ship.shipState = 'idle'
    ship.pushToStore()
  }

  private departShipForBase(ship: Ship): void {
    // WI 745: any in-flight deploy choreography is over once the ship leaves for base — drop the
    // transient so it can't linger and block future return/collect (defensive; the normal path
    // auto-clears when the sequence finishes).
    this.shipDeploySeq.delete(ship.id)
    this.shipChargeDeliveryStarted.delete(ship.id) // WI 840: delivery over
    ship.isFractureJob = false
    // Late dock reservation (WI 758): travel to the base now; a dock is reserved only on arrival
    // (in the begin-unloading handler), so an owned dock never sits reserved during the transit.
    ship.departForBase()
  }

  private assignHangarSlot(ship: Ship): HangarPosition | null {
    const idx = this.hangarOccupants.findIndex(occ => occ === null)
    if (idx < 0) return null
    this.hangarOccupants[idx] = ship.id
    ship.hangarSlotIndex = idx
    return this.hangarBayPos(idx)
  }

  private releaseHangarSlot(ship: Ship): void {
    const idx = ship.hangarSlotIndex
    if (idx !== null && idx >= 0 && idx < this.hangarOccupants.length) {
      this.hangarOccupants[idx] = null
    }
    ship.hangarSlotIndex = null
  }

  beginHangarService(ship: Ship, baseDuration: number): boolean {
    const slotPos = this.assignHangarSlot(ship)
    if (slotPos === null) return false
    const isOwnedBay = ship.hangarSlotIndex !== null && ship.hangarSlotIndex < this.base.ownedHangarCount
    const duration = (isOwnedBay && this.base.hangarPressurized)
      ? baseDuration * HANGAR_PRESSURIZED_FACTOR
      : baseDuration
    ship.enterHangar(slotPos, duration)
    return true
  }

  private spawnStarterShip(): void {
    const ship = new Ship(this, this.base.x, this.base.y, 'Hauler-01', { x: this.base.x, y: this.base.y }, this.base)

    // Pre-load one AutoMiner on the first medium attachment point
    const miner = new AutoMiner(this)
    this.autoMiners.push(miner)
    this.autoMinerMap.set(miner.id, miner)
    this.fleet.registerMiner(miner)
    this.attachMinerEvents(miner)
    const mediumSlot = ship.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
    if (mediumSlot) {
      mediumSlot.payload = { kind: 'auto-miner', minerId: miner.id }
    }

    this.ships.push(ship)
    this.base.registerShip(ship.id)
    this.fleet.registerShip(ship)
    this.attachShipEvents(ship)
  }

  private attachShipInput(ship: Ship): void {
    ship.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      if (!pointer.leftButtonDown()) return
      this.selectShip(ship)
    })
  }

  private attachShipEvents(ship: Ship): void {
    this.attachShipInput(ship)
    ship.on('begin-unloading', () => {
      // Late dock reservation (WI 758): reserve a dock now that the ship has actually arrived,
      // via the existing chooseDock policy (owned first, else a public dock). unload-complete
      // releases it. A ship that somehow already holds a slot keeps it.
      if (ship.dockSlotIndex === null) this.assignDockSlot(ship)
      this.processNetUnloading(ship)
    })
    ship.on('attachment-unload-tick', () => this.processAttachmentUnloadTick(ship))
    ship.on('fuel-dry', () => {
      this.pushAttachNotification(`${ship.shipName} out of fuel — coasting`, true)
      this.time.delayedCall(1000, () => {
        if (ship.shipState === 'coasting') {
          // Release any designation this ship had claimed (so it re-queues) and go
          // home via departShipForBase, which clears asteroidTarget — leaving a
          // stale target would permanently block that asteroid's dispatch.
          const claimed = this.designations.find(d => d.claimedByShipId === ship.id)
          if (claimed) this.releaseDesignation(claimed.id)
          this.departShipForBase(ship)
        }
      })
    })
    ship.on('unload-complete', () => {
      // Tanks were filled gradually (and charged per unit) by refuelDockedShip while the
      // hauler waited at the dock (WI 629); nothing to top up here.
      this.base.chargeDockFee(ship.dockIsPublic)
      this.releaseDockSlot(ship)
      ship.pushToStore()
    })
    ship.on('hangar-service-complete', () => {
      this.base.chargeHangarFee(ship.hangarSlotIndex)
      this.releaseHangarSlot(ship)
      const pendingStat = this.shipPendingUpgrades.get(ship.id)
      if (pendingStat) {
        this.shipPendingUpgrades.delete(ship.id)
        this.applyUpgradeStat(ship, pendingStat)
      }
    })
  }

  private attachMinerEvents(miner: AutoMiner): void {
    miner.on('net-ejected', (net: CargoNet) => {
      this.cargoNets.push(net)
      this.cargoNetMap.set(net.id, net)
    })
    miner.on('beacon-emitted', (data: BeaconData) => {
      activeBeacons.update(beacons => {
        const idx = beacons.findIndex(b => b.id === data.id)
        if (idx >= 0) {
          const updated = [...beacons]
          updated[idx] = data
          return updated
        }
        return [...beacons, data]
      })
    })
  }

  private beginCollecting(ship: Ship, miner: AutoMiner, onComplete?: () => void): void {
    const complete = onComplete ?? (() => this.departShipForBase(ship))

    const fullNetIds = miner.tetheredNetIds.filter(id => {
      const net = this.cargoNetMap.get(id)
      return net?.state === 'full-tethered'
    })

    // Build indexed list of empty medium slots so we can track progress per slot
    const emptyMediumSlotPairs = ship.attachmentPoints
      .map((ap, idx) => ({ ap, idx }))
      .filter(({ ap }) => ap.size === 'medium' && ap.payload === null)

    const collectCount = planNetCollection(fullNetIds, emptyMediumSlotPairs.length).collect.length

    if (collectCount === 0) {
      complete()
      return
    }

    // Reserve the target medium slots for the duration of the collection
    // animation (prevents double-booking); each becomes a real cargo-net payload
    // when its net's tween completes.
    for (let i = 0; i < collectCount; i++) {
      emptyMediumSlotPairs[i].ap.payload = { kind: 'reserved', forKind: 'cargo-net', targetId: fullNetIds[i] }
    }

    // beginCollecting clears collectSlotProgress; init progress entries after the call
    ship.beginCollecting()
    for (let i = 0; i < collectCount; i++) {
      ship.collectSlotProgress.set(emptyMediumSlotPairs[i].idx, 0)
    }

    let pending = collectCount
    for (let i = 0; i < collectCount; i++) {
      const netId = fullNetIds[i]
      const net = this.cargoNetMap.get(netId)!
      const slot = emptyMediumSlotPairs[i].ap
      const slotIdx = emptyMediumSlotPairs[i].idx
      this.tweens.add({
        targets: net,
        x: ship.x,
        y: ship.y,
        delay: i * NET_COLLECT_DURATION_MS,
        duration: NET_COLLECT_DURATION_MS,
        ease: 'Power2',
        onUpdate: (tween) => {
          ship.collectSlotProgress.set(slotIdx, tween.progress)
          ship.pushToStore()
        },
        onComplete: () => {
          // Convert the reservation into the real carried-net payload on pickup.
          slot.payload = { kind: 'cargo-net', netId }
          // Apply leakage exactly once at full-tethered → in-transit transition
          net.quantity = Math.floor(net.quantity * (1 - NET_LEAKAGE_FRACTION))
          net.state = 'in-transit'
          net.setVisible(false)
          miner.tetheredNetIds = miner.tetheredNetIds.filter(id => id !== netId)
          ship.pushToStore()
          pending--
          if (pending === 0) {
            complete()
          }
        },
      })
    }
  }

  private processNetUnloading(ship: Ship): void {
    for (const ap of ship.attachmentPoints) {
      // cargo-net slots are handled by the attachment unload timer (processAttachmentNets)
      if (ap.payload?.kind === 'auto-miner') {
        const miner = this.autoMinerMap.get(ap.payload.minerId)
        if (miner) {
          for (const netId of miner.tetheredNetIds) {
            const net = this.cargoNetMap.get(netId)
            if (net) {
              this.base.acceptOre(net.quantity, net.composition)
              this.cargoNetMap.delete(net.id)
              this.cargoNets = this.cargoNets.filter(n => n.id !== net.id)
              if (this.selectedCargoNetEntity === net) this.selectedCargoNetEntity = null
              net.destroy()
            }
          }
          miner.tetheredNetIds = []
          // In-transit miner storage is handled by the timed attachment-unload
          // phase (processAttachmentUnloadTick), not instantly here.
        }
      }
    }

    // Refill NetStore after unload
    const netStoreSlot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'net-store')
    if (netStoreSlot?.payload?.kind === 'net-store') {
      netStoreSlot.payload.currentNets = netStoreSlot.payload.maxNets
    }

    this.base.pushToStore()
    ship.pushToStore()
  }

  /**
   * Processes one attachment item per ~1.5 s timer during unload, then re-arms:
   * drains a cargo-net if any, otherwise stores+recharges one in-transit miner
   * into station storage (when a slot is free). An in-transit miner that cannot
   * be stored (storage full) is left on the hauler for the idle-carrier loop.
   */
  private processAttachmentUnloadTick(ship: Ship): void {
    const netAp = ship.attachmentPoints.find(a => a.payload?.kind === 'cargo-net')
    if (netAp && netAp.payload?.kind === 'cargo-net') {
      const net = this.cargoNetMap.get(netAp.payload.netId)
      // Silo soft-caps: always accept a delivered net (cargo already mined is never
      // stranded), even if it pushes the silo transiently over capacity. Acquisition
      // is halted upstream (auto-designate) when the silo is full.
      if (net) {
        this.base.acceptOre(net.quantity, net.composition)
        this.cargoNetMap.delete(net.id)
        this.cargoNets = this.cargoNets.filter(n => n.id !== net.id)
        if (this.selectedCargoNetEntity === net) this.selectedCargoNetEntity = null
        net.destroy()
      }
      netAp.payload = null
    } else {
      // No nets left: store one in-transit miner this tick (if storage is free).
      const minerAp = ship.attachmentPoints.find(
        a => a.payload?.kind === 'auto-miner' &&
             this.autoMinerMap.get(a.payload.minerId)?.state === 'in-transit',
      )
      if (minerAp && minerAp.payload?.kind === 'auto-miner') {
        const miner = this.autoMinerMap.get(minerAp.payload.minerId)
        if (miner && this.base.storeAutoMiner(miner.id)) {
          this.rechargeMinerAtStation(miner)
          miner.state = 'station-stored'
          miner.setVisible(false)
          minerAp.payload = null
          miner.pushToStore()
        }
      }
    }
    ship.armNextAttachUnload(this.shipHasUnloadItem(ship))
    this.base.pushToStore()
    ship.pushToStore()
  }

  /** True if the ship still has an attachment item to unload (net, or storable miner). */
  private shipHasUnloadItem(ship: Ship): boolean {
    const hasNet = ship.attachmentPoints.some(a => a.payload?.kind === 'cargo-net')
    if (hasNet) return true
    if (this.base.stationMinerIds.length >= this.base.stationMinerSlotCount) return false
    return ship.attachmentPoints.some(
      a => a.payload?.kind === 'auto-miner' &&
           this.autoMinerMap.get(a.payload.minerId)?.state === 'in-transit',
    )
  }

  private autoDispatch(): void {
    // An idle hauler should never retain an asteroid target; a stale one (e.g. from
    // an out-of-fuel divert) would permanently mark that asteroid "already
    // dispatched" and block its designation. Clear defensively.
    for (const ship of this.ships) {
      if (ship.shipState === 'idle' && ship.asteroidTarget !== null) ship.asteroidTarget = null
      // An idle ship holds no dispatch task; drop any stale preemption hint (WI 757).
      if (ship.shipState === 'idle' && ship.assignedTask !== null) ship.assignedTask = null
    }

    // Idle carriers at base: recharge their in-transit miners (so a drained miner
    // is never redeployed) and store them in station storage when possible. Runs
    // before dispatch so deployment uses charged miners. Deployment itself is
    // designation-driven only — there is no auto-deploy to arbitrary asteroids.
    for (const ship of this.ships) {
      if (ship.shipState !== 'idle') continue
      if (Phaser.Math.Distance.Between(ship.x, ship.y, this.base.x, this.base.y) >= PROXIMITY_BASE_RADIUS) continue
      for (const ap of ship.attachmentPoints) {
        if (ap.payload?.kind !== 'auto-miner') continue
        const miner = this.autoMinerMap.get(ap.payload.minerId)
        if (!miner || miner.state !== 'in-transit') continue
        this.rechargeMinerAtStation(miner)
        if (this.base.storeAutoMiner(miner.id)) {
          miner.state = 'station-stored'
          miner.setVisible(false)
          ap.payload = null
          miner.pushToStore()
        }
      }
    }

    // Reconcile fulfilled designations: if the asteroid still exists but no miner
    // is attached to it any more (recovered, low-battery, or destroyed), revert to
    // queued so a replacement is (re)dispatched. Depleted asteroids are retired
    // elsewhere, so their designations are already gone.
    const minedAsteroidIds = new Set(this.autoMiners.map(m => m.asteroidId).filter((id): id is string => id !== null))
    const revertIds = new Set(designationsToRevert(
      this.designations,
      id => this.asteroidMap.has(id),
      id => minedAsteroidIds.has(id),
    ))
    if (revertIds.size > 0) {
      for (const d of this.designations) {
        if (revertIds.has(d.id)) {
          d.status = 'queued'
          d.claimedByShipId = null
        }
      }
      designationQueue.set([...this.designations])
    }

    // Reconcile stale scan-designation claims (re-queue any whose hauler was lost/diverted).
    this.reconcileScanClaims()
    // Same for fracture claims (also recovers a claim reloaded mid-delivery — isFractureJob is not
    // persisted, so the charge sits in the slot and the re-queued designation is re-served).
    this.reconcileFractureClaims()

    // Defensive designation cleanup (formerly inside the mine/scan dispatch loops): retire
    // queued mine designations whose asteroid is gone, and drop queued scan designations whose
    // asteroid is gone or already scanned — so the snapshot below never carries stale work.
    for (const d of [...this.designations]) {
      if (d.status !== 'queued') continue
      const ast = this.asteroidMap.get(d.asteroidId)
      if (d.kind === 'mine' && !ast) this.retireDesignationsForAsteroid(d.asteroidId)
      else if (d.kind === 'scan' && (!ast || ast.scanned)) this.removeDesignation(d.asteroidId, 'scan')
      // WI 840: drop a queued fracture designation whose asteroid is gone or (somehow) grippable.
      else if (d.kind === 'fracture' && (!ast || isGrippableRadius(asteroidRadius(ast.sizeCategory)))) this.removeDesignation(d.asteroidId, 'fracture')
    }

    // Unified dispatch (WI 755 core) + value-based assignment (WI 756): rebuild the task list
    // from world state, then match feasible capability-matching idle ships to open tasks by
    // value net of the WI 751 cost-to-reach (not source-priority nearest-idle). Execution stays
    // in the per-kind helpers, now handed the value-selected ship.
    this.dispatcher.reconcile(this.buildDispatchSnapshot())
    for (const { task, ship } of this.assignOpenTasks(this.dispatcher.openTasks())) {
      this.executeAssignment(task, ship)
    }

    // Return-policy pass (WI 758): a loitering (idle, away-from-base) ship that was not just
    // handed work returns to base when it is full or its priced return leg is no longer
    // affordable with margin — reachability re-checked each tick as it drifts, so it never coasts
    // past the point of getting home. Otherwise it keeps loitering as a cheap nearby-work
    // candidate. Runs AFTER assignment so a loiterer with nearby work is dispatched first.
    for (const ship of this.ships) {
      if (ship.shipState !== 'idle') continue
      if (Phaser.Math.Distance.Between(ship.x, ship.y, this.base.x, this.base.y) <= PROXIMITY_BASE_RADIUS) continue
      if (this.shipShouldReturnToBase(ship)) this.departShipForBase(ship)
    }

    // WI 789 stranding guard: a hauler loitering at an asteroid to fill its remaining net slot(s)
    // drains RCS/thruster and drifts while it waits, so its return leg can go unaffordable before
    // the next net arrives. Re-check reachability each dispatch tick and send it home (even with a
    // partial load) once full or fuel-marginal. Skip ships mid attach/collect maneuver.
    for (const ship of this.ships) {
      if (ship.shipState !== 'waiting-at-asteroid') continue
      if (this.shipAttachManeuver.has(ship.id) || this.shipDeploySeq.has(ship.id)) continue
      if (this.shipShouldReturnToBase(ship)) this.departShipForBase(ship)
    }

    // Un-stick haulers waiting at an asteroid that has nothing actionable left
    // (its miner was destroyed on a re-attach, went dark, or was recovered, and
    // there are no collectable nets) — they would otherwise wait forever.
    for (const ship of this.ships) {
      if (ship.shipState !== 'waiting-at-asteroid' || !ship.asteroidTarget) continue
      if (this.shipAttachManeuver.has(ship.id) || this.shipDeploySeq.has(ship.id)) continue // mid attach/deploy maneuver
      const aId = ship.asteroidTarget.id
      const asteroidGone = !this.asteroidMap.has(aId)
      const hasActionableMiner = this.autoMiners.some(
        m => m.asteroidId === aId &&
          (m.state === 'mining' || m.state === 'net-starved' || m.state === 'ejecting-net' ||
           m.state === 'attaching' || m.state === 'deploying' || m.state === 'drifting' ||
           m.state === 'standby-beaconing'),
      )
      const hasCollectableNets = this.autoMiners.some(
        m => m.asteroidId === aId &&
          m.tetheredNetIds.some(id => this.cargoNetMap.get(id)?.state === 'full-tethered'),
      )
      if (shouldReleaseWaitingHauler(!asteroidGone, hasActionableMiner, hasCollectableNets)) {
        // WI 758: don't eagerly return — loiter here with spare capacity + fuel so the Dispatcher
        // can hand this hauler nearby work; only head home if full or fuel-marginal.
        this.returnOrLoiter(ship)
      }
    }

    // (Removed the unconditional "deploy carried miners to nearest asteroid" loop:
    // deployment is now designation-driven only, and idle carriers recharge/store
    // their miners at base via the loop at the top of this method.)

    if (this.debugMode) this.checkInvariants(true)
  }

  /** Assemble the plain world-state snapshot the Dispatcher reconciles into a task list (WI 755).
   *  The gating flags mirror the guards the legacy per-source loops applied. */
  private buildDispatchSnapshot(): DispatchSnapshot {
    const pendingFetch = new Set(this.shipPendingDesignationAsteroid.values())
    const mineDesignations = this.designations
      .filter(d => d.kind === 'mine' && d.status === 'queued')
      .map(d => {
        const ast = this.asteroidMap.get(d.asteroidId)
        return {
          asteroidId: d.asteroidId,
          owner: DEFAULT_OWNER,
          asteroidExists: ast !== undefined,
          onCooldown: this.isAsteroidOnCooldown(d.asteroidId),
          served:
            this.ships.some(s => s.asteroidTarget?.id === d.asteroidId && !s.isScanJob) ||
            pendingFetch.has(d.asteroidId),
          // WI 838: an ungrippable (large) rock cannot be mined directly — gate the mine task on
          // the rig-owned grip radius so no miner is dispatched to it (offer fracture is WI 840).
          grippable: ast !== undefined && isGrippableRadius(asteroidRadius(ast.sizeCategory)),
        }
      })
    const scanDesignations = this.designations
      .filter(d => d.kind === 'scan' && d.status === 'queued')
      .map(d => {
        const ast = this.asteroidMap.get(d.asteroidId)
        return {
          asteroidId: d.asteroidId,
          owner: DEFAULT_OWNER,
          asteroidExists: ast !== undefined,
          scanned: ast?.scanned ?? false,
          served: this.ships.some(s => s.isScanJob && s.asteroidTarget?.id === d.asteroidId),
        }
      })
    const fractureDesignations = this.designations
      .filter(d => d.kind === 'fracture' && d.status === 'queued')
      .map(d => {
        const ast = this.asteroidMap.get(d.asteroidId)
        return {
          asteroidId: d.asteroidId,
          owner: DEFAULT_OWNER,
          asteroidExists: ast !== undefined,
          // WI 840: fracture is for ungrippable rocks only — the dual of the WI 838 mine gate.
          ungrippable: ast !== undefined && !isGrippableRadius(asteroidRadius(ast.sizeCategory)),
          served: this.ships.some(s => s.isFractureJob && s.asteroidTarget?.id === d.asteroidId),
        }
      })
    const miners = this.autoMiners.map(m => {
      const actionableAtAsteroid =
        m.state === 'standby-beaconing' ||
        m.state === 'net-starved' ||
        ((m.state === 'mining' || m.state === 'ejecting-net') &&
          m.tetheredNetIds.some(id => this.cargoNetMap.get(id)?.state === 'full-tethered'))
      return {
        id: m.id,
        owner: m.owner,
        asteroidId: m.asteroidId,
        asteroidExists: m.asteroidId !== null && this.asteroidMap.has(m.asteroidId),
        freeOrbitBeaconing: m.freeOrbitalRadius !== null && m.state === 'standby-beaconing',
        actionableAtAsteroid,
        shipEnRouteToAsteroid: m.asteroidId !== null && this.ships.some(s => s.asteroidTarget?.id === m.asteroidId),
        beingRecovered: this.isMinerBeingRecovered(m.id),
      }
    })
    const nets = this.cargoNets.map(n => ({
      id: n.id,
      owner: DEFAULT_OWNER,
      collectable: n.designatedForCollection && n.freeOrbitalRadius !== null && n.state === 'full-tethered',
      beingCollected: [...this.shipNetRecoveryTargets.values()].includes(n.id),
    }))
    return { mineDesignations, scanDesignations, fractureDesignations, miners, nets }
  }

  /** Transfer floor (planet radius + margin) — shared by every priced trip (WI 756). */
  private get maneuverFloor(): number { return PLANET_RADIUS + MANEUVER_FLOOR_MARGIN }

  /**
   * Value-based, cost-aware assignment (WI 756) + bounded preemption (WI 757). For each open
   * task, score every feasible, capability-matching, same-owner candidate ship by value net of
   * the WI 751 cost-to-reach and greedily match one-to-one by net priority (round-trip
   * feasibility a hard gate; not-carrying priced as the composed ship→base→target trip).
   * Candidates are idle ships (no threshold) plus **preemptible** committed ships — a committed
   * ship is offered task B only if B's net priority beats its current task A's by a hysteresis
   * margin that exceeds the estimator error bound (WI 757). A winning preemption releases A in
   * `executeAssignment`; A re-opens next reconcile. Idle→busy (and preempt→release) happen per
   * pair, so a ship used by one pair is not reused by a later one.
   */
  private assignOpenTasks(tasks: Task[]): { task: Task; ship: Ship }[] {
    const idleShips = this.ships.filter(s => s.shipState === 'idle')
    const preemptibleShips = this.ships.filter(s => this.isPreemptibleShip(s))
    if ((idleShips.length === 0 && preemptibleShips.length === 0) || tasks.length === 0) return []

    const base: OrbitalElements = fromCartesian(this.base.x, this.base.y)
    const candidates: Candidate[] = []
    const shipById = new Map<string, Ship>()
    const taskByKey = new Map<string, Task>()
    for (const s of idleShips) shipById.set(s.id, s)
    for (const s of preemptibleShips) shipById.set(s.id, s)

    for (const task of tasks) {
      const spec = this.taskDispatchSpec(task)
      if (!spec) continue
      taskByKey.set(task.key, task)

      // Idle candidates (no preemption threshold).
      for (const ship of idleShips) {
        if (ship.owner !== task.owner) continue
        const cap = this.shipCapabilityFor(ship, task)
        if (!cap) continue
        const cost = this.tripCostFor(ship, spec, cap, base)
        candidates.push({
          taskKey: task.key, shipId: ship.id,
          value: spec.value + cap.readinessBonus, eta: cost.eta, feasible: cost.feasible,
        })
      }

      // Preemptible candidates: only offered if B beats their current task A by the hysteresis
      // margin (which exceeds the estimator error bound), so estimate wobble cannot cause thrash.
      for (const ship of preemptibleShips) {
        if (ship.owner !== task.owner) continue
        const capB = this.shipCapabilityFor(ship, task)
        if (!capB) continue
        const costB = this.tripCostFor(ship, spec, capB, base)
        if (!costB.feasible) continue
        const current = this.currentTaskScore(ship, base)
        const bValue = spec.value + capB.readinessBonus
        const bNet = netPriority(bValue, costB.eta)
        const margin = preemptionMargin(current.errorBound, costB.errorBound, ship.maneuverEnvelope().cruiseSpeed)
        if (bNet - current.netPriority <= margin) continue
        candidates.push({ taskKey: task.key, shipId: ship.id, value: bValue, eta: costB.eta, feasible: true })
      }
    }

    const out: { task: Task; ship: Ship }[] = []
    for (const a of assignByValue(candidates)) {
      const task = taskByKey.get(a.taskKey)
      const ship = shipById.get(a.shipId)
      if (task && ship) out.push({ task, ship })
    }
    return out
  }

  /** Price a (ship, task-spec, capability) trip from the ship's current position (WI 756/757). */
  private tripCostFor(
    ship: Ship,
    spec: { target: OrbitalElements; targetRate: number },
    cap: { viaBase: boolean },
    base: OrbitalElements,
  ) {
    return planTrip(
      { radius: ship.orbitalRadius, phase: ship.orbitalAngle },
      spec.target, spec.targetRate, base, ship.maneuverEnvelope(),
      this.maneuverFloor, ORBITAL_K, cap.viaBase ? base : null,
    )
  }

  /** Is `ship` a preemption candidate (WI 757): committed to a dispatch task, in an early tasked
   *  transit (not a mid-arrival-work state), and not in a committed terminal maneuver phase.
   *  Scan jobs are excluded (cheap, and releasing one would need a drawn scanner returned). Fracture
   *  jobs are likewise excluded (WI 840): a drawn charge would have to be returned, and keeping the
   *  single consumption point at detonation makes the R1 charge-return accounting trivial. */
  private isPreemptibleShip(ship: Ship): boolean {
    const t = ship.assignedTask
    if (!t || t.kind === 'scan' || t.kind === 'fracture') return false
    const s = ship.shipState
    if (s !== 'traveling-to-asteroid' && s !== 'fetching-station-miner' && s !== 'responding-to-beacon') return false
    const phase = ship.maneuverPhaseInfo()?.phase
    if (phase === 'flip' || phase === 'brake' || phase === 'terminal') return false
    return true
  }

  /** Current task A's net priority + arrival error bound for a preemptible ship, recomputed fresh
   *  from world state and the ship's current position (WI 757). A vanished/uncapable A ⇒ −∞ net
   *  priority (any feasible B preempts, which is correct — A is no longer worth completing). */
  private currentTaskScore(ship: Ship, base: OrbitalElements): { netPriority: number; errorBound: number } {
    const t = ship.assignedTask
    if (!t) return { netPriority: -Infinity, errorBound: 0 }
    const taskA: Task = { key: t.key, kind: t.kind, owner: ship.owner, targetId: t.targetId }
    const spec = this.taskDispatchSpec(taskA)
    const cap = this.shipCapabilityFor(ship, taskA)
    if (!spec || !cap) return { netPriority: -Infinity, errorBound: 0 }
    const cost = this.tripCostFor(ship, spec, cap, base)
    return { netPriority: netPriority(spec.value + cap.readinessBonus, cost.eta), errorBound: cost.errorBound }
  }

  /**
   * Target orbital elements + base value for an open task (WI 756), or null if the target is
   * gone. Targets are priced from their world position uniformly (asteroid / miner / net). Value
   * terms and their world-signal sources are per plan.md; magnitudes are dispatchValue calibration.
   */
  private taskDispatchSpec(task: Task): { target: OrbitalElements; targetRate: number; value: number } | null {
    const at = (x: number, y: number, value: number) => {
      const target = fromCartesian(x, y)
      return { target, targetRate: keplerianRate(target.radius, ORBITAL_K), value }
    }
    switch (task.kind) {
      case 'mine': {
        const a = this.asteroidMap.get(task.targetId)
        if (!a) return null
        const ore = mineOreValue(RESOURCE_SELL_PRICES[a.resourceType], a.isUnknown())
        return at(a.x, a.y, taskValue({ kind: 'mine', oreValue: ore, riskUrgency: 0, playerIntent: true }))
      }
      case 'scan': {
        const a = this.asteroidMap.get(task.targetId)
        if (!a) return null
        return at(a.x, a.y, taskValue({ kind: 'scan', oreValue: SCAN_BASE_VALUE, riskUrgency: 0, playerIntent: true }))
      }
      case 'fracture': {
        const a = this.asteroidMap.get(task.targetId)
        if (!a) return null
        return at(a.x, a.y, taskValue({ kind: 'fracture', oreValue: FRACTURE_BASE_VALUE, riskUrgency: 0, playerIntent: true }))
      }
      case 'recover': {
        const a = this.asteroidMap.get(task.targetId)
        if (a) {
          // A hauler sent to service a miner at its asteroid (full net waiting / resupply).
          return at(a.x, a.y, taskValue({ kind: 'recover', oreValue: NET_CONTENTS_VALUE, riskUrgency: RESCUE_BASE, playerIntent: false }))
        }
        const m = this.autoMinerMap.get(task.targetId)
        if (!m) return null
        const urgency = batteryRescueUrgency(m.battery / MINER_BATTERY_MAX)
        return at(m.x, m.y, taskValue({ kind: 'recover', oreValue: MINER_EQUIP_VALUE, riskUrgency: urgency, playerIntent: false }))
      }
      case 'collect-net': {
        const n = this.cargoNetMap.get(task.targetId)
        if (!n) return null
        return at(n.x, n.y, taskValue({ kind: 'collect-net', oreValue: NET_CONTENTS_VALUE, riskUrgency: RESCUE_BASE * 0.5, playerIntent: n.designatedForCollection }))
      }
    }
  }

  /**
   * Whether `ship` can serve `task`, and if so whether it must fetch a consumable from base
   * first (viaBase → composed multi-leg cost) and any per-pairing readiness bonus (WI 756).
   * Preserves the capability nuance: carried miner/scanner is single-leg; a stored miner/scanner
   * drawn from the base is a fetch; an empty carried miner is the preferred redeploy. Returns
   * null when the ship cannot serve the task at all.
   */
  private shipCapabilityFor(ship: Ship, task: Task): { viaBase: boolean; readinessBonus: number } | null {
    switch (task.kind) {
      case 'mine': {
        const minerSlot = ship.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload?.kind === 'auto-miner')
        if (minerSlot && minerSlot.payload?.kind === 'auto-miner') {
          const m = this.autoMinerMap.get(minerSlot.payload.minerId)
          const empty = !!m && m.tetheredNetIds.length === 0 && m.activeNetFill === 0
          return { viaBase: false, readinessBonus: empty ? EMPTY_MINER_BONUS : 0 }
        }
        if (this.base.stationMinerIds.length > 0 && shipHasFreeMediumSlot(ship)) return { viaBase: true, readinessBonus: 0 }
        return null
      }
      case 'scan': {
        if (shipCarriesScanner(ship)) return { viaBase: false, readinessBonus: 0 }
        if (this.base.scannerCount > 0 && shipHasFreeSmallSlot(ship)) return { viaBase: true, readinessBonus: 0 }
        return null
      }
      case 'fracture': {
        // Holds-a-charge capability (WI 840), mirroring the scanner: carry one, or fetch one from
        // station storage into a free small slot. No charge available ⇒ cannot serve (task stays open).
        if (shipCarriesCharge(ship)) return { viaBase: false, readinessBonus: 0 }
        if (this.base.chargeCount > 0 && shipHasFreeSmallSlot(ship)) return { viaBase: true, readinessBonus: 0 }
        return null
      }
      case 'recover':
      case 'collect-net':
        return shipHasFreeMediumSlot(ship) ? { viaBase: false, readinessBonus: 0 } : null
    }
  }

  /**
   * Execute one value-selected assignment via the matching per-kind helper (WI 756). If the ship
   * was already committed (a preemption — it is not idle), first release its current task cleanly
   * so that task re-opens next reconcile, then dispatch to the new one (WI 757). Records the
   * ship's new commitment (the preemption hint) if the dispatch actually took hold.
   */
  private executeAssignment(task: Task, ship: Ship): void {
    if (ship.shipState !== 'idle') {
      // Preemption event (WI 759 observability) — surfaced only in debug mode so play isn't spammed.
      if (this.debugMode) {
        this.pushAttachNotification(`Preempt: ${ship.shipName} → ${task.kind} ${task.targetId.slice(0, 4)}`, false)
      }
      this.releaseCommitment(ship)
    }
    switch (task.kind) {
      case 'mine': this.executeMineTask(task.targetId, ship); break
      case 'scan': this.executeScanTask(task.targetId, ship); break
      case 'fracture': this.executeFractureTask(task.targetId, ship); break
      case 'recover': this.executeRecoverTask(task.targetId, ship); break
      case 'collect-net': this.initiateCollectOrphanNet(task.targetId, ship); break
    }
    // Only record the commitment if the helper actually dispatched the ship (guards can bail).
    ship.assignedTask = ship.shipState === 'idle' ? null : { key: task.key, kind: task.kind, targetId: task.targetId }
  }

  /**
   * Release a preempted ship's current commitment (WI 757) so the abandoned task re-opens and the
   * ship is free to take the new one — never stranded. Undoes the per-kind side effects by task
   * kind (un-claim designation + drop pending-fetch; free a reserved recovery slot + drop the
   * recovery-target map entry), aborts the in-flight maneuver so the new leg re-plans, and resets
   * the ship to idle (the new dispatch sets its real state). Defensive: no-ops if a claim/slot no
   * longer exists.
   */
  private releaseCommitment(ship: Ship): void {
    const t = ship.assignedTask
    if (t) {
      if (t.kind === 'mine') {
        const d = this.designations.find(dd => dd.kind === 'mine' && dd.claimedByShipId === ship.id)
        if (d) this.releaseDesignation(d.id)
        this.shipPendingDesignationAsteroid.delete(ship.id)
      } else if (t.kind === 'fracture') {
        // Defensive (fracture is non-preemptible): un-claim and return any drawn charge (R1).
        const d = this.designations.find(dd => dd.kind === 'fracture' && dd.claimedByShipId === ship.id)
        if (d) this.releaseDesignation(d.id)
        this.returnChargeToStorage(ship)
      } else if (t.kind === 'recover') {
        this.releaseReservationFor(ship, t.targetId) // free-orbit miner recovery; asteroid recovery reserves nothing
        this.shipMinerRecoveryTargets.delete(ship.id)
      } else if (t.kind === 'collect-net') {
        this.releaseReservationFor(ship, t.targetId)
        this.shipNetRecoveryTargets.delete(ship.id)
      }
    }
    ship.abortManeuver()
    ship.asteroidTarget = null
    ship.isScanJob = false
    ship.isFractureJob = false
    ship.target = null
    ship.assignedTask = null
    ship.shipState = 'idle'
  }

  /** Execute a mine task with the value-selected `hauler` (WI 756): carry the miner it holds, or
   *  fetch a station miner (repair-first when the only stored miner is below the condition
   *  threshold). Guards are re-checked so a hauler already claimed this pass is not reused. */
  private executeMineTask(asteroidId: string, hauler: Ship): void {
    const designation = this.designations.find(d => d.kind === 'mine' && d.status === 'queued' && d.asteroidId === asteroidId)
    if (!designation) return
    const asteroid = this.asteroidMap.get(asteroidId)
    if (!asteroid) {
      this.retireDesignationsForAsteroid(asteroidId)
      return
    }
    if (this.isAsteroidOnCooldown(asteroidId)) return
    const alreadyDispatched =
      this.ships.some(s => s.asteroidTarget?.id === asteroidId && !s.isScanJob) ||
      [...this.shipPendingDesignationAsteroid.values()].includes(asteroidId)
    if (alreadyDispatched) return

    if (!this.claimDesignation(designation.id, hauler.id)) return

    const hasMiner = hauler.attachmentPoints.some(
      ap => ap.size === 'medium' && ap.payload?.kind === 'auto-miner',
    )

    if (hasMiner) {
      hauler.asteroidTarget = asteroid
      hauler.target = { x: asteroid.x, y: asteroid.y }
      hauler.shipState = 'traveling-to-asteroid'
      hauler.pushToStore()
    } else {
      // Check if the station-stored miner is below condition threshold — if so, repair instead
      const storedMinerId = this.base.stationMinerIds[0]
      const storedMiner = storedMinerId ? this.autoMinerMap.get(storedMinerId) : null
      if (storedMiner && storedMiner.condition < CONDITION_CAP_THRESHOLD) {
        this.releaseDesignation(designation.id)
        this.initiateRepair(storedMinerId)
        return
      }
      this.shipPendingDesignationAsteroid.set(hauler.id, asteroidId)
      hauler.target = { x: this.base.x, y: this.base.y }
      hauler.shipState = 'fetching-station-miner'
      hauler.pushToStore()
    }
  }

  /** Execute a recover task with the value-selected `ship` (WI 756): an asteroid target services
   *  the miner there (dispatchToAsteroid); a free-orbit miner target responds to its beacon. */
  private executeRecoverTask(targetId: string, ship: Ship): void {
    const asteroid = this.asteroidMap.get(targetId)
    if (asteroid) {
      this.dispatchToAsteroid(asteroid, ship)
      return
    }
    this.initiateRespondToBeacon(targetId, ship)
  }

  /**
   * Dev-only: assert the simulation's structural invariants and log any violation
   * at its origin. Runs at the end of autoDispatch (a stable checkpoint, after the
   * loop's own fixups) when debug mode (F9) is on. Detects, never throws/fixes.
   * `postDispatch` gates the dispatch invariants (WI 759): they only hold right after an
   * assignment pass — on a bare F9 toggle an idle ship + open task may legitimately be
   * mid-wait for the next tick, so they are skipped there to avoid a transient false positive.
   */
  private checkInvariants(postDispatch = false): void {
    const warn = (msg: string) => {
      console.warn(`[invariant] ${msg}`)
      this.pushAttachNotification(`Invariant: ${msg}`, true)
      logInvariant(msg, this.gameClock)
    }

    // 1 & 2: no miner / net id referenced by more than one slot.
    const minerSlotCount = new Map<string, number>()
    const netSlotCount = new Map<string, number>()
    for (const ship of this.ships) {
      for (const ap of ship.attachmentPoints) {
        const p = ap.payload
        if (p?.kind === 'auto-miner') minerSlotCount.set(p.minerId, (minerSlotCount.get(p.minerId) ?? 0) + 1)
        else if (p?.kind === 'cargo-net') netSlotCount.set(p.netId, (netSlotCount.get(p.netId) ?? 0) + 1)
        // 3: reserved slot references an existing target.
        else if (p?.kind === 'reserved') {
          const exists = p.forKind === 'auto-miner' ? this.autoMinerMap.has(p.targetId) : this.cargoNetMap.has(p.targetId)
          if (!exists) warn(`reserved slot on ${ship.id} targets missing ${p.forKind} ${p.targetId}`)
        }
      }
    }
    for (const [id, n] of minerSlotCount) if (n > 1) warn(`miner ${id} referenced by ${n} slots`)
    for (const [id, n] of netSlotCount) if (n > 1) warn(`net ${id} referenced by ${n} slots`)

    // 4: each fulfilled designation has a miner attached to its asteroid.
    for (const d of this.designations) {
      if (d.status !== 'fulfilled') continue
      if (!this.autoMiners.some(m => m.asteroidId === d.asteroidId)) {
        warn(`fulfilled designation for ${d.asteroidId} has no attached miner`)
      }
    }

    // 5: no idle ship retains an asteroidTarget.
    for (const ship of this.ships) {
      if (ship.shipState === 'idle' && ship.asteroidTarget !== null) {
        warn(`idle ship ${ship.id} retains asteroidTarget ${ship.asteroidTarget.id}`)
      }
    }

    // 6: economy invariants (silo soft-cap over-capacity is legal and excluded;
    // only corrupt/out-of-bounds economy state is reported). Pure, unit-tested.
    const econ = checkEconomy({
      markets: {
        iron:          { current: currentPrice(this.base.markets.iron),          baseline: this.base.markets.iron.baseline,          pressure: this.base.markets.iron.pressure },
        ice:           { current: currentPrice(this.base.markets.ice),           baseline: this.base.markets.ice.baseline,           pressure: this.base.markets.ice.pressure },
        silicates:     { current: currentPrice(this.base.markets.silicates),     baseline: this.base.markets.silicates.baseline,     pressure: this.base.markets.silicates.pressure },
        'rare-metals': { current: currentPrice(this.base.markets['rare-metals']), baseline: this.base.markets['rare-metals'].baseline, pressure: this.base.markets['rare-metals'].pressure },
      },
      capacities: { solar: this.base.solarCapacity, propellant: this.base.propellantCapacity, foundry: this.base.foundryCapacity },
      silo: this.base.storage,
      events: this.marketEvents,
      gameClock: this.gameClock,
    })
    for (const msg of econ) warn(msg)

    // Industry invariants (Phase 5): ore silo, compositions, scan-queue integrity.
    const industry = checkIndustry({
      oreQuantity: this.base.oreQuantity,
      oreComposition: this.base.oreComposition,
      asteroids: this.asteroids.map(a => ({ id: a.id, composition: a.composition, scanned: a.scanned })),
      scanDesignationAsteroidIds: this.designations.filter(d => d.kind === 'scan').map(d => d.asteroidId),
    })
    for (const msg of industry) warn(msg)

    // No-frozen-entity (WI 627): every visible entity orbits, so an unchanged position
    // over a sample interval is a freeze (closes WI 620 Findings 1 & 2 as a standing
    // guard). Sampled on a fixed interval so the two checkInvariants call sites cannot
    // false-positive on a barely-moved entity.
    if (this.gameClock - this.lastMotionSampleClock >= MOTION_SAMPLE_INTERVAL) {
      const moving: MotionEntity[] = []
      for (const s of this.ships) if (s.visible) moving.push({ id: s.id, kind: 'ship', x: s.x, y: s.y })
      for (const m of this.autoMiners) if (m.visible) moving.push({ id: m.id, kind: 'miner', x: m.x, y: m.y })
      for (const n of this.cargoNets) {
        if (n.visible && n.state === 'full-tethered') moving.push({ id: n.id, kind: 'net', x: n.x, y: n.y })
      }
      for (const msg of checkMotion(moving, this.motionSamples, MOTION_EPSILON)) warn(msg)
      this.motionSamples.clear()
      for (const e of moving) this.motionSamples.set(e.id, { x: e.x, y: e.y })
      this.lastMotionSampleClock = this.gameClock
    }

    // Phase-legality (WI 753): a tasked transfer must not stall forever in one maneuver
    // phase — a soft-freeze the position-based check above can miss (a stalled ship may
    // still drift on its orbit). Detect-and-report only.
    const phased: ManeuverPhaseEntity[] = []
    for (const s of this.ships) {
      const mp = s.maneuverPhaseInfo()
      if (mp !== null) phased.push({ id: s.id, phase: mp.phase, timeInPhase: mp.timeInPhase })
    }
    for (const msg of checkManeuverPhase(phased, MANEUVER_PHASE_MAX_SECONDS)) warn(msg)

    // 7: owned-dock occupancy consistent with ships.
    for (let i = 0; i < this.slotOccupants.length; i++) {
      const occ = this.slotOccupants[i]
      if (occ === null) continue
      const ship = this.ships.find(s => s.id === occ)
      if (!ship || ship.dockSlotIndex !== i || ship.dockIsPublic) {
        warn(`owned dock ${i} occupant ${occ} inconsistent (dockSlotIndex/public mismatch)`)
      }
    }

    // 8: active beacons reference existing miners (no stale beacon for a
    // destroyed/recovered miner). State is not asserted — low-battery miners beacon
    // while still 'mining', so a precise state check would false-positive.
    for (const b of get(activeBeacons)) {
      const m = this.autoMinerMap.get(b.id)
      if (!m || m.state === 'in-transit' || m.state === 'station-stored') {
        warn(`activeBeacon ${b.id} references a non-beaconing/absent miner`)
      }
    }

    // Dispatch invariants (WI 759) — only meaningful right after an assignment pass.
    if (!postDispatch) return
    // Recompute the task list against current (post-assignment) world state so just-dispatched
    // tasks are excluded (their ships are now en route ⇒ served); reconcile is idempotent. Then
    // assert no-unnecessary-idleness (a still-idle ship that could feasibly serve a genuinely-open
    // same-owner task ⇒ a dropped candidate) and no-stranding.
    this.dispatcher.reconcile(this.buildDispatchSnapshot())
    const baseEl = fromCartesian(this.base.x, this.base.y)
    const idleShipIds = this.ships.filter(s => s.shipState === 'idle').map(s => s.id)
    const noFit = new Set<string>()
    const openTaskFeas = this.dispatcher.openTasks().flatMap(task => {
      const spec = this.taskDispatchSpec(task)
      if (!spec) return []
      // Feasible idle ships gate the no-idleness invariant; whether ANY same-owner ship (idle or
      // busy) can afford the round trip tells us if the task is genuinely unservable — economic
      // abandonment (WI 759 "no feasible candidate"), surfaced in the overlay, not a violation.
      const feasibleIdle: string[] = []
      let anyFeasible = false
      for (const s of this.ships) {
        if (s.owner !== task.owner) continue
        const cap = this.shipCapabilityFor(s, task)
        if (!cap || !this.tripCostFor(s, spec, cap, baseEl).feasible) continue
        anyFeasible = true
        if (s.shipState === 'idle') feasibleIdle.push(s.id)
      }
      if (!anyFeasible) noFit.add(task.targetId)
      return [{ key: task.key, feasibleShipIds: feasibleIdle }]
    })
    this.lastNoFitTargets = noFit
    for (const msg of checkNoUnnecessaryIdleness(idleShipIds, openTaskFeas)) warn(msg)

    const dispositions = this.ships.map(s => {
      const away = Phaser.Math.Distance.Between(s.x, s.y, this.base.x, this.base.y) > PROXIMITY_BASE_RADIUS
      const idle = s.shipState === 'idle'
      return {
        id: s.id,
        idle,
        awayFromBase: away,
        shouldReturn: idle && away ? this.shipShouldReturnToBase(s) : false,
        returning: s.shipState === 'traveling-to-base',
      }
    })
    for (const msg of checkNoStranding(dispositions)) warn(msg)
  }

  /** Dev-only: per-entity state labels near each entity while debug mode is on. */
  private updateDebugOverlay(): void {
    if (!this.debugMode) {
      if (this.debugLabels.size > 0) {
        for (const t of this.debugLabels.values()) t.destroy()
        this.debugLabels.clear()
      }
      return
    }

    const seen = new Set<string>()
    const label = (key: string, x: number, y: number, text: string, color: string, below = false) => {
      seen.add(key)
      let t = this.debugLabels.get(key)
      if (!t) {
        t = this.add.text(0, 0, '', { fontSize: '9px', fontFamily: 'monospace', color }).setDepth(50)
        this.debugLabels.set(key, t)
      }
      t.setOrigin(0.5, below ? 0 : 1) // below → anchor top (text under the point)
      if (t.text !== text) t.setText(text)
      t.setPosition(x, y)
      t.setVisible(true)
    }

    for (const ship of this.ships) {
      const dock = ship.dockSlotIndex !== null ? ` d${ship.dockSlotIndex}${ship.dockIsPublic ? 'P' : ''}` : ''
      const hangar = ship.hangarSlotIndex !== null ? ` h${ship.hangarSlotIndex}` : ''
      // Current dispatch assignment (WI 759): kind + short target, so a committed/loitering ship's
      // task is legible at a glance. The selected ship also shows maneuver phase + planned-vs-actual
      // burn (WI 752) and its assigned task's value/cost breakdown.
      const at = ship.assignedTask ? ` →${ship.assignedTask.kind[0]}:${ship.assignedTask.targetId.slice(0, 4)}` : ''
      const maneuver = ship.isSelected ? ship.maneuverDebug() : null
      const breakdown = ship.isSelected ? this.assignmentBreakdown(ship) : null
      label(`s:${ship.id}`, ship.x, ship.y - 16,
        `${ship.shipState}${dock}${hangar}${at}\nf${Math.round(ship.thrusterFuel)} r${Math.round(ship.rcsFuel)} b${Math.round(ship.battery)}${maneuver ? `\n${maneuver}` : ''}${breakdown ? `\n${breakdown}` : ''}`,
        '#88ddff')
    }
    for (const miner of this.autoMiners) {
      if (!miner.visible) continue
      const br = miner.beaconReason ? ` ${miner.beaconReason}` : ''
      const noFit = this.lastNoFitTargets.has(miner.id) ? ' no-fit' : ''
      const pose = stateToPoseKind(miner.state) // WI 806: current leg pose kind
      const legs = presentLegCount(miner.condition) // WI 807: legs remaining after shedding
      label(`m:${miner.id}`, miner.x, miner.y - 10,
        `${miner.state} c${Math.round(miner.condition * 100)} b${Math.round(miner.battery)}${br}${noFit} ~${pose} L${legs}`,
        '#aaddee')
    }
    for (const net of this.cargoNets) {
      if (!net.visible) continue
      const tag = net.freeOrbitalRadius !== null
        ? (net.designatedForCollection ? 'untethered·desig' : 'untethered')
        : net.state
      const noFit = this.lastNoFitTargets.has(net.id) ? ' no-fit' : ''
      label(`n:${net.id}`, net.x, net.y + 8, `${tag} ${Math.floor(net.quantity)}${noFit}`, '#ffcc66', true)
    }
    for (const d of this.designations) {
      const ast = this.asteroidMap.get(d.asteroidId)
      if (!ast) continue
      const noFit = this.lastNoFitTargets.has(d.asteroidId) ? ' no-fit' : ''
      label(`d:${d.kind}:${d.asteroidId}`, ast.x, ast.y + 14, `[${d.kind[0]}:${d.status}]${noFit}`, '#88ffaa', true)
    }

    // Economy readout near the base: per-resource price (current/baseline),
    // cost-lever capacities, and active events.
    const prices = (['iron', 'ice', 'silicates', 'rare-metals'] as ResourceType[])
      .map(t => `${t.slice(0, 2)} ${currentPrice(this.base.markets[t]).toFixed(1)}/${this.base.markets[t].baseline.toFixed(1)}`)
      .join('  ')
    const levers = `cap sol${this.base.solarCapacity.toFixed(0)} prop${this.base.propellantCapacity.toFixed(0)} fnd${this.base.foundryCapacity.toFixed(0)}`
    const events = this.marketEvents.length > 0
      ? this.marketEvents.map(e => `${e.resourceType.slice(0, 2)}${e.type[0]}×${e.multiplier.toFixed(1)}`).join(' ')
      : 'none'
    const scannedCount = this.asteroids.filter(a => a.scanned).length
    const industry = `ore ${Math.floor(this.base.oreQuantity)}/${this.base.oreSiloCapacity}  probes ${this.base.scannerCount}  scanned ${scannedCount}/${this.asteroids.length}`
    label('econ', this.base.x, this.base.y - 52, `${prices}\n${levers}\nev: ${events}\n${industry}`, '#ccbb77')

    for (const [key, t] of this.debugLabels) {
      if (!seen.has(key)) {
        t.destroy()
        this.debugLabels.delete(key)
      }
    }
  }

  private dispatchToAsteroid(asteroid: Asteroid, ship: Ship): void {
    ship.asteroidTarget = asteroid
    ship.target = { x: asteroid.x, y: asteroid.y }
    ship.shipState = 'traveling-to-asteroid'
    ship.pushToStore()
  }

  private performAtAsteroidRecovery(ship: Ship, miner: AutoMiner): void {
    miner.asteroidId = null
    miner.state = 'in-transit'
    miner.beaconReason = null
    miner.setVisible(false)
    // Any nets that did not fit are orphaned to free-orbit (recoverable), not lost.
    this.orphanRemainingNets(miner)
    miner.stopBeacon()
    activeBeacons.update(beacons => beacons.filter(b => b.id !== miner.id))
    miner.pushToStore()
    this.departShipForBase(ship)
  }

  // WI 811: place each carried (in-transit) miner on its hauler's hull with legs trailing, and
  // hide any in-transit miner that is not currently carried. Presentation only — reads the ship
  // transform (WI 745 owns it), never moves the ship. Runs each frame before drawMinerRig, which
  // then draws the `hauled` legs oriented by the recorded ship heading.
  private positionCarriedMiners(): void {
    this.haulOrientByMiner.clear()
    const carried = new Set<string>()
    const HAULED_HULL_OFFSET = 6 // world px behind the ship centre, so the miner reads as towed
    for (const ship of this.ships) {
      for (const ap of ship.attachmentPoints) {
        if (ap.payload?.kind !== 'auto-miner') continue
        const miner = this.autoMinerMap.get(ap.payload.minerId)
        if (!miner || miner.state !== 'in-transit') continue
        const headingRad = Phaser.Math.DegToRad(ship.heading)
        miner.setPosition(
          ship.x - Math.cos(headingRad) * HAULED_HULL_OFFSET,
          ship.y - Math.sin(headingRad) * HAULED_HULL_OFFSET,
        )
        miner.setVisible(true)
        this.haulOrientByMiner.set(miner.id, headingRad)
        carried.add(miner.id)
      }
    }
    // Safety: an in-transit miner not currently on a hull has no carrier to cling to — keep it
    // hidden (deploy/store own the visible transitions; this only governs the transit window).
    for (const miner of this.autoMiners) {
      if (miner.state === 'in-transit' && !carried.has(miner.id) && miner.visible) miner.setVisible(false)
    }
  }

  // WI 805: draw each visible miner's articulated legs (default pose) on the pooled rig
  // Graphics. Presentation only — poses come from the pure world/minerRig helper; LOD skips
  // off-screen / zoomed-out / hidden miners so a busy field stays cheap. Called from update()
  // inside the WI 794 help-pause region, so the legs freeze with the sim.
  private drawMinerRig(): void {
    if (!this.minerRigGfx || !this.minerRigFrontGfx) return
    const back = this.minerRigGfx
    const front = this.minerRigFrontGfx
    back.clear()
    front.clear()
    const cam = this.cameras.main
    const zoom = cam.zoom
    const view = cam.worldView
    back.lineStyle(MINER_LEG_WIDTH, MINER_LEG_COLOR, 1)
    front.lineStyle(MINER_LEG_WIDTH, MINER_LEG_COLOR, 1)
    // WI 817: when the leg atlas is loaded, draw each full leg as a bendable textured rope on the
    // front layer; otherwise fall back to the WI 819 two-pass vector strokes (tests never load it).
    const useSprites = this.textures.exists(MINER_LEG_ATLAS_KEY)
    let ropeCursor = 0
    const stroke = (gfx: Phaser.GameObjects.Graphics, pts: { x: number; y: number }[], from: number, to: number): void => {
      if (to - from < 1) return
      gfx.beginPath()
      gfx.moveTo(pts[from].x, pts[from].y)
      for (let i = from + 1; i <= to; i++) gfx.lineTo(pts[i].x, pts[i].y)
      gfx.strokePath()
    }
    for (const miner of this.autoMiners) {
      if (!shouldDrawLegs(miner.visible, zoom, view, miner.x, miner.y)) continue
      // WI 806: pose the legs to the miner's state (grip/reach/limp/folded/idle); gameClock
      // drives the limp sway and is frozen by the help-pause. attachAngle orients the grip; a
      // hauled miner orients by its hauler's heading instead (WI 811).
      const kind = stateToPoseKind(miner.state)
      const orient = kind === 'hauled' ? (this.haulOrientByMiner.get(miner.id) ?? miner.attachAngle) : miner.attachAngle
      // WI 816/819: for a gripping miner, hand the poser the attached asteroid's centre + current
      // displayed radius so the legs wrap its rim; other states / a missing asteroid → null.
      let grip: AsteroidGrip | null = null
      if (kind === 'grip' && miner.asteroidId) {
        const ast = this.asteroidMap.get(miner.asteroidId)
        if (ast) grip = { x: ast.x, y: ast.y, radius: ast.displayWidth / 2 }
      }
      for (const leg of rigPose(miner.x, miner.y, kind, orient, this.gameClock, miner.condition, grip)) {
        const p = leg.points
        if (useSprites && p.length === 3) {
          this.drawLegRope(p, ropeCursor++)
        } else if (grip && p.length === 3) {
          // WI 819 two-pass fallback: proximal (root→knee) in front of the rock, distal behind.
          stroke(front, p, 0, 1)
          stroke(back, p, 1, 2)
        } else {
          // Non-grip poses (and shed stubs) draw whole on the back layer.
          stroke(back, p, 0, p.length - 1)
        }
      }
    }
    // Hide the unused tail of the rope pool.
    for (let i = ropeCursor; i < this.minerLegRopes.length; i++) this.minerLegRopes[i].setVisible(false)
  }

  // WI 817: configure the `slot`-th pooled leg rope to the whole-leg sprite along polyline `pts`
  // ([root, knee, tip]). The rope strip width == frame height, so we scale the rope by
  // width/frameHeight and express its points in that scaled local space, giving a
  // MINER_LEG_SPRITE_WIDTH-wide leg of the true world length (decoupled). Front layer, on top.
  private drawLegRope(pts: { x: number; y: number }[], slot: number): void {
    const scale = MINER_LEG_SPRITE_WIDTH / MINER_LEG_FRAME_HEIGHT
    const root = pts[0]
    // Resample the leg into evenly-arc-spaced points (smooth bend + even texture map), in the
    // rope's local space (world offset from the root, divided by the rope scale).
    const local = resampleLocal(pts, MINER_LEG_ROPE_POINTS, root, scale)
    let rope = this.minerLegRopes[slot]
    if (!rope) {
      rope = this.add.rope(0, 0, MINER_LEG_ATLAS_KEY, MINER_LEG_ATLAS_FRAME, local)
      rope.setDepth(DEPTH_LEG_FRONT)
      this.minerLegRopes[slot] = rope
    }
    rope.setPosition(root.x, root.y)
    rope.setScale(scale)
    rope.setPoints(local)
    rope.setDirty()
    rope.setVisible(true)
  }

  private drawTethers(): void {
    if (!this.tetherGfx) return
    this.tetherGfx.clear()
    this.tetherGfx.lineStyle(1, TETHER_LINE_COLOR, TETHER_LINE_ALPHA)
    for (const miner of this.autoMiners) {
      if (!miner.visible) continue
      for (const netId of miner.tetheredNetIds) {
        const net = this.cargoNetMap.get(netId)
        if (net && net.visible) {
          this.tetherGfx.lineBetween(miner.x, miner.y, net.x, net.y)
        }
      }
    }
  }

  private selectShip(ship: Ship): void {
    if (this.selectedShip === ship) return
    this.clearSelection()
    this.selectedShip = ship
    this.selectionRing = this.add.graphics()
    this.selectionRing.setDepth(ship.depth - 1)
    this.drawSelectionRing()
    ship.select()
    this.followEntity(ship)
  }

  private clearSelection(): void {
    this.cancelFollowCam()
    if (this.selectedShip) {
      this.selectedShip.deselect()
      this.selectedShip = null
    }
    if (this.selectionRing) {
      this.selectionRing.destroy()
      this.selectionRing = null
    }
    if (this.selectedAutoMinerEntity) {
      this.selectedAutoMinerEntity.deselect()
      this.selectedAutoMinerEntity = null
    }
    if (this.selectedCargoNetEntity) {
      this.selectedCargoNetEntity.deselect()
      this.selectedCargoNetEntity = null
    }
    selectedAsteroid.set(null)
  }

  private drawSelectionRing(): void {
    if (!this.selectionRing || !this.selectedShip) return
    this.selectionRing.clear()
    this.selectionRing.lineStyle(2, SELECTION_RING_COLOR, SELECTION_RING_ALPHA)
    this.selectionRing.strokeCircle(
      this.selectedShip.x,
      this.selectedShip.y,
      SELECTION_RING_RADIUS,
    )
  }

  private toggleFollowCam(): void {
    if (!this.selectedShip) return
    if (this.followCam) this.cancelFollowCam()
    else this.followEntity(this.selectedShip)
  }

  /** Locks the camera onto an entity and releases automatically if it despawns. */
  private followEntity(target: Phaser.GameObjects.GameObject & { x: number; y: number }): void {
    this.followCam = true
    this.followTarget = target
    // WI 845: begin a fresh acquisition glide from the camera's current centre, then hard-lock (see
    // stepFollowCamera). The per-frame centring in update() replaces Phaser's lerp-follow so the
    // subject stays pinned to centre as it orbits, with no steady-state trailing offset.
    this.followState = initialFollowState()
    const cam = this.cameras.main
    this.followCenter = { x: cam.midPoint.x, y: cam.midPoint.y }
    // Defensive: if the followed entity is ever destroyed, release rather than strand the camera.
    target.once(Phaser.GameObjects.Events.DESTROY, () => {
      if (this.followTarget === target) this.cancelFollowCam()
    })
  }

  private cancelFollowCam(): void {
    this.followCam = false
    this.followTarget = null
  }

  private computeSpeedMultiplier(ship: Ship): number {
    let m = 1.0

    const dPlanet = Math.sqrt(ship.x * ship.x + ship.y * ship.y)
    if (dPlanet < PROXIMITY_PLANET_RADIUS) {
      m = Math.min(m, Math.max(PROXIMITY_MIN_SPEED, dPlanet / PROXIMITY_PLANET_RADIUS))
    }

    const dBase = Phaser.Math.Distance.Between(ship.x, ship.y, this.base.x, this.base.y)
    if (dBase < PROXIMITY_BASE_RADIUS) {
      m = Math.min(m, Math.max(PROXIMITY_MIN_SPEED, dBase / PROXIMITY_BASE_RADIUS))
    }

    for (const asteroid of this.asteroids) {
      const radius = asteroidProximityRadius(PROXIMITY_ASTEROID_RADIUS, asteroid.sizeCategory)
      const dAst = Phaser.Math.Distance.Between(ship.x, ship.y, asteroid.x, asteroid.y)
      if (dAst < radius) {
        m = Math.min(m, Math.max(PROXIMITY_MIN_SPEED, dAst / radius))
      }
    }

    return m
  }

  private drawMinimap(): void {
    const zoom = this.cameras.main.zoom
    const hw = this.scale.width / 2
    const hh = this.scale.height / 2
    const targetX = this.scale.width - MINIMAP_SIZE - MINIMAP_MARGIN
    const targetY = MINIMAP_MARGIN
    const drawX = hw + (targetX - hw) / zoom
    const drawY = hh + (targetY - hh) / zoom
    const drawSize = MINIMAP_SIZE / zoom

    this.minimap.clear()

    this.minimap.fillStyle(MINIMAP_COLOR_BG, MINIMAP_ALPHA)
    this.minimap.fillRect(drawX, drawY, drawSize, drawSize)
    this.minimap.lineStyle(1 / zoom, MINIMAP_COLOR_BORDER, 0.9)
    this.minimap.strokeRect(drawX, drawY, drawSize, drawSize)

    const wx = (worldX: number) => drawX + (worldX / WORLD_SIZE + 0.5) * drawSize
    const wy = (worldY: number) => drawY + (worldY / WORLD_SIZE + 0.5) * drawSize

    this.minimap.fillStyle(MINIMAP_COLOR_PLANET, 0.9)
    this.minimap.fillCircle(wx(0), wy(0), MINIMAP_DOT_PLANET / zoom)

    this.minimap.fillStyle(MINIMAP_COLOR_BASE, 1)
    const baseHalf = MINIMAP_DOT_BASE / zoom / 2
    this.minimap.fillRect(wx(this.base.x) - baseHalf, wy(this.base.y) - baseHalf, MINIMAP_DOT_BASE / zoom, MINIMAP_DOT_BASE / zoom)

    for (const asteroid of this.asteroids) {
      const color = asteroid.isCompany ? MINIMAP_COLOR_COMPANY : MINIMAP_COLOR_ASTEROID
      this.minimap.fillStyle(color, 0.85)
      this.minimap.fillCircle(wx(asteroid.x), wy(asteroid.y), MINIMAP_DOT_ASTEROID / zoom)
    }

    for (const ship of this.ships) {
      this.minimap.fillStyle(MINIMAP_COLOR_SHIP, 1)
      this.minimap.fillCircle(wx(ship.x), wy(ship.y), MINIMAP_DOT_SHIP / zoom)
    }

    for (const miner of this.autoMiners) {
      if (miner.state === 'standby-beaconing') {
        this.minimap.fillStyle(MINIMAP_COLOR_BEACON, 1)
        this.minimap.fillCircle(wx(miner.x), wy(miner.y), MINIMAP_DOT_ASTEROID / zoom)
      }
    }
  }

  private companyArrivalInterval(): number {
    const natural = this.asteroids.filter(a => !a.isCompany)
    if (natural.length === 0) return COMPANY_ARRIVAL_MIN_INTERVAL
    const totalMax = natural.reduce((sum, a) => sum + a.maxQuantity, 0)
    const totalCurrent = natural.reduce((sum, a) => sum + a.currentQuantity, 0)
    const fraction = totalMax > 0 ? totalCurrent / totalMax : 0
    return COMPANY_ARRIVAL_MIN_INTERVAL +
      (COMPANY_ARRIVAL_BASE_INTERVAL - COMPANY_ARRIVAL_MIN_INTERVAL) * fraction
  }

  private trySpawnCompanyAsteroid(): void {
    const liveCount = this.asteroids.filter(a => a.isCompany).length
    if (liveCount >= COMPANY_ASTEROID_MAX_COUNT) return
    const seed = Math.floor(Math.random() * 0x100000000)
    const data = generateCompanyAsteroid(seed)
    const asteroid = new Asteroid(this, data)
    this.asteroids.push(asteroid)
    this.asteroidMap.set(asteroid.id, asteroid)
    // Back-pressure: a full ORE silo halts new acquisition (mining now fills the ore
    // silo; the resource silo full instead pauses processing). An unattended fleet
    // converges and idles rather than mining ore it cannot store.
    if (this.base.autoDesignate && !this.base.isOreSiloFull()) {
      this.addDesignation(asteroid.id)
    }
  }

  private buildStarLayers(): void {
    const { width, height } = this.scale

    for (const layer of STAR_LAYERS) {
      const gfx = this.make.graphics({ x: 0, y: 0 })
      for (let i = 0; i < layer.count; i++) {
        const x = Phaser.Math.Between(0, STAR_TEXTURE_SIZE - 1)
        const y = Phaser.Math.Between(0, STAR_TEXTURE_SIZE - 1)
        const brightness = Phaser.Math.Between(layer.brightMin, 255)
        const size = Math.random() < layer.largeChance ? 2 : 1
        gfx.fillStyle(Phaser.Display.Color.GetColor(brightness, brightness, brightness), 1)
        gfx.fillRect(x, y, size, size)
      }
      gfx.generateTexture(layer.key, STAR_TEXTURE_SIZE, STAR_TEXTURE_SIZE)
      gfx.destroy()

      const sprite = this.add.tileSprite(0, 0, width, height, layer.key)
      sprite.setOrigin(0, 0)
      sprite.setScrollFactor(0)
      this.starLayers.push(sprite)
    }
  }

  private setupCamera(): void {
    const cam = this.cameras.main
    const half = WORLD_SIZE / 2
    cam.setBounds(-half, -half, WORLD_SIZE, WORLD_SIZE)
    this.minZoom = this.computeMinZoom()
    cam.setZoom(Math.max(1, this.minZoom))
    cam.centerOn(0, 0)
  }

  private computeMinZoom(): number {
    return Math.max(this.scale.width / WORLD_SIZE, this.scale.height / WORLD_SIZE)
  }

  private drainCommandQueue(): void {
    const commands = get(commandQueue)
    if (commands.length === 0) return
    commandQueue.set([])
    for (const cmd of commands) {
      this.handleCommand(cmd)
    }
  }

  private handleCommand(cmd: GameCommand): void {
    if (cmd.type === 'sellResource') {
      this.base.sellResource(cmd.resourceType)
    } else if (cmd.type === 'commissionShip') {
      this.commissionNewShip()
    } else if (cmd.type === 'manualSave') {
      GameSaveService.save(this.buildSaveState())
    } else if (cmd.type === 'upgradeShip') {
      this.initiateShipUpgrade(cmd.shipId, cmd.stat)
    } else if (cmd.type === 'resupplyMiner') {
      this.initiateResupplyMiner(cmd.minerId)
    } else if (cmd.type === 'respondToBeacon') {
      this.initiateRespondToBeacon(cmd.minerId)
    } else if (cmd.type === 'purchaseMiner') {
      this.performPurchaseMiner()
    } else if (cmd.type === 'collectNets') {
      this.initiateCollectNets(cmd.haulerId, cmd.asteroidId)
    } else if (cmd.type === 'purchaseMinerSlot') {
      this.base.purchaseMinerSlot()
    } else if (cmd.type === 'purchaseOwnedDock') {
      this.base.purchaseOwnedDock()
    } else if (cmd.type === 'purchaseHangar') {
      this.base.purchaseHangar()
    } else if (cmd.type === 'purchasePressurization') {
      this.base.purchasePressurization()
    } else if (cmd.type === 'purchaseSiloCapacity') {
      this.base.purchaseSiloCapacity()
    } else if (cmd.type === 'purchaseOreSiloCapacity') {
      this.base.purchaseOreSiloCapacity()
      this.pushOreSiloStore(false)
    } else if (cmd.type === 'investInfrastructure') {
      this.base.investInfrastructure(cmd.lever)
    } else if (cmd.type === 'designateAsteroid') {
      this.addDesignation(cmd.asteroidId, 'mine')
    } else if (cmd.type === 'undesignateAsteroid') {
      this.removeDesignation(cmd.asteroidId, 'mine')
    } else if (cmd.type === 'designateScan') {
      this.addDesignation(cmd.asteroidId, 'scan')
    } else if (cmd.type === 'undesignateScan') {
      this.removeDesignation(cmd.asteroidId, 'scan')
    } else if (cmd.type === 'designateFracture') {
      this.addDesignation(cmd.asteroidId, 'fracture')
    } else if (cmd.type === 'undesignateFracture') {
      this.removeDesignation(cmd.asteroidId, 'fracture')
    } else if (cmd.type === 'purchaseScanner') {
      this.base.purchaseScanner()
    } else if (cmd.type === 'purchaseCharge') {
      this.base.purchaseCharge()
    } else if (cmd.type === 'collectNet') {
      const net = this.cargoNetMap.get(cmd.netId)
      if (net && net.freeOrbitalRadius !== null && net.state === 'full-tethered') {
        net.designatedForCollection = true
        net.pushToStore()
      }
    } else if (cmd.type === 'repairMiner') {
      this.initiateRepair(cmd.minerId)
    } else if (cmd.type === 'toggleAutoDesignate') {
      this.base.autoDesignate = !this.base.autoDesignate
      this.base.pushToStore()
    } else if (cmd.type === 'toggleMinerCharge') {
      const ship = this.ships.find(s => s.id === cmd.shipId)
      if (ship) {
        ship.chargeToggle = !ship.chargeToggle
        ship.pushToStore()
      }
    }
  }

  private initiateCollectNets(haulerId: string, asteroidId: string): void {
    const ship = this.ships.find(s => s.id === haulerId)
    const asteroid = this.asteroidMap.get(asteroidId)
    if (!ship || !asteroid || ship.shipState !== 'idle') return

    ship.asteroidTarget = asteroid
    ship.target = { x: asteroid.x, y: asteroid.y }
    ship.shipState = 'traveling-to-asteroid'
    ship.pushToStore()
  }

  private asteroidHasTetheredNets(asteroid: Asteroid): boolean {
    return this.autoMiners.some(m => m.asteroidId === asteroid.id && m.tetheredNetIds.length > 0)
  }

  private initiateResupplyMiner(minerId: string): void {
    const miner = this.autoMinerMap.get(minerId)
    if (!miner) return
    const ship = this.ships.find(
      s => s.shipState === 'waiting-at-asteroid' && s.asteroidTarget?.id === miner.asteroidId,
    )
    if (!ship) return
    const netStoreSlot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'net-store')
    if (!netStoreSlot || netStoreSlot.payload?.kind !== 'net-store') return
    if (netStoreSlot.payload.currentNets < 1) return
    this.beginResupply(ship, miner)
  }

  private beginResupply(ship: Ship, miner: AutoMiner): void {
    ship.shipState = 'resupplying-miner'
    ship.pushToStore()

    this.time.delayedCall(RESUPPLY_DURATION_MS, () => {
      const netStoreSlot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'net-store')
      const transferred =
        netStoreSlot?.payload?.kind === 'net-store'
          ? Math.min(MINER_INITIAL_NETS + 1, netStoreSlot.payload.currentNets)
          : 0

      if (transferred > 0 && netStoreSlot?.payload?.kind === 'net-store') {
        netStoreSlot.payload.currentNets -= transferred
        miner.spareNetCount += transferred - 1
        miner.state = 'mining'
        miner.pushToStore()
      } else if (miner.tetheredNetIds.length > 0) {
        this.beginCollecting(ship, miner)
        return
      }

      ship.shipState = 'waiting-at-asteroid'
      ship.pushToStore()
    })
  }

  /** Respond to a miner's recovery beacon. `preselected` is the value-chosen hauler on the
   *  auto-dispatch path (WI 756); the manual `respondToBeacon` player command omits it and falls
   *  back to nearest-idle-with-free-medium-slot selection. */
  private initiateRespondToBeacon(minerId: string, preselected?: Ship): void {
    const miner = this.autoMinerMap.get(minerId)
    if (!miner || (miner.state !== 'standby-beaconing' && miner.state !== 'stuck' && miner.state !== 'dark')) return

    // Idempotency: do not dispatch a second hauler to a miner already being
    // recovered by any path (beacon recovery, a reserved/holding slot, or a
    // waiting hauler mid at-asteroid maneuver).
    if (this.isMinerBeingRecovered(minerId)) return

    // Only consider idle haulers that have a free medium slot, so a full idle
    // hauler nearest the beacon does not block recovery by others.
    const hauler = preselected ?? this.ships
      .filter(s => s.shipState === 'idle' && shipHasFreeMediumSlot(s))
      .reduce<Ship | null>((best, s) => {
        if (!best) return s
        const dBest = Phaser.Math.Distance.Between(best.x, best.y, miner.x, miner.y)
        const dS = Phaser.Math.Distance.Between(s.x, s.y, miner.x, miner.y)
        return dS < dBest ? s : best
      }, null)
    if (!hauler) return

    // Reserve the slot (do not write the real miner payload) until the hauler
    // actually reaches and recovers the miner.
    if (!this.claimFreeMediumSlot(hauler, { kind: 'reserved', forKind: 'auto-miner', targetId: miner.id })) return

    hauler.asteroidTarget = null
    hauler.target = { x: miner.x, y: miner.y }
    hauler.shipState = 'responding-to-beacon'
    hauler.pushToStore()
    this.shipMinerRecoveryTargets.set(hauler.id, miner.id)
  }

  /** Collect an orphaned net. `preselected` is the value-chosen hauler on the auto-dispatch path
   *  (WI 756); with none supplied it falls back to nearest-idle-with-free-medium-slot. */
  private initiateCollectOrphanNet(netId: string, preselected?: Ship): void {
    const net = this.cargoNetMap.get(netId)
    if (!net || net.freeOrbitalRadius === null || net.state !== 'full-tethered') return
    // Idempotency: not already being collected.
    if ([...this.shipNetRecoveryTargets.values()].includes(netId)) return

    const hauler = preselected ?? this.ships
      .filter(s => s.shipState === 'idle' && shipHasFreeMediumSlot(s))
      .reduce<Ship | null>((best, s) => {
        if (!best) return s
        const dBest = Phaser.Math.Distance.Between(best.x, best.y, net.x, net.y)
        const dS = Phaser.Math.Distance.Between(s.x, s.y, net.x, net.y)
        return dS < dBest ? s : best
      }, null)
    if (!hauler) return

    if (!this.claimFreeMediumSlot(hauler, { kind: 'reserved', forKind: 'cargo-net', targetId: netId })) return

    hauler.asteroidTarget = null
    hauler.target = { x: net.x, y: net.y }
    hauler.shipState = 'responding-to-beacon'
    hauler.pushToStore()
    this.shipNetRecoveryTargets.set(hauler.id, netId)
  }

  /** Collects an orphaned net onto the arriving hauler (resolves its reservation). */
  private collectOrphanNet(ship: Ship, netId: string): void {
    const net = this.cargoNetMap.get(netId)
    if (!net || net.state !== 'full-tethered') {
      this.departShipForBase(ship)
      return
    }
    if (!this.resolveReservation(ship, netId, { kind: 'cargo-net', netId })) {
      // No slot available — leave the net orphaned and re-requestable.
      net.designatedForCollection = false
      net.pushToStore()
      this.departShipForBase(ship)
      return
    }
    net.quantity = Math.floor(net.quantity * (1 - NET_LEAKAGE_FRACTION))
    net.state = 'in-transit'
    net.freeOrbitalRadius = null
    net.freeOrbitalAngle = null
    net.designatedForCollection = false
    net.setVisible(false)
    net.pushToStore()
    this.departShipForBase(ship)
  }

  private handleLoadingMiner(ship: Ship): void {
    // Orphaned-net collection target takes priority (shares the recovery states).
    const netId = this.shipNetRecoveryTargets.get(ship.id)
    if (netId) {
      this.shipNetRecoveryTargets.delete(ship.id)
      this.collectOrphanNet(ship, netId)
      return
    }

    // performRecovery attaches the miner first (its own ~1.5s maneuver step), then
    // collects any tethered nets as separate per-item steps.
    this.performRecovery(ship)
  }

  private removeDepletedAsteroid(asteroid: Asteroid, miner: AutoMiner): void {
    // Handle any ship already waiting at this asteroid before clearing asteroidId
    const waitingShip = this.ships.find(
      s => s.shipState === 'waiting-at-asteroid' && s.asteroidTarget?.id === asteroid.id,
    )
    // If a hauler is loitering here with a free slot, opportunistically recover the
    // miner (plus as many of its nets as fit; the rest orphan to free-orbit) rather
    // than abandoning it. Otherwise just collect its nets and leave it beaconing.
    let minerRecovered = false
    if (waitingShip) {
      waitingShip.asteroidTarget = null
      const freeSlot = waitingShip.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
      if (freeSlot) {
        freeSlot.payload = { kind: 'auto-miner', minerId: miner.id }
        miner.ejectActiveNet() // bring home the partial net too
        this.beginCollecting(waitingShip, miner, () => this.performAtAsteroidRecovery(waitingShip, miner))
        minerRecovered = true
      } else {
        this.beginCollecting(waitingShip, miner)
      }
    }

    if (!minerRecovered) {
      // Detach miner into free orbit using asteroid's current orbital parameters
      miner.freeOrbitalRadius = asteroid.orbitalRadius
      miner.freeOrbitalAngle = asteroid.orbitalAngle
      miner.asteroidId = null
    }

    // Detach any other miners still referencing this asteroid (e.g. net-starved, attaching, drifting).
    // Must run before asteroid.destroy() so orbitalRadius/Angle are still valid.
    for (const otherMiner of this.autoMiners) {
      if (otherMiner === miner || otherMiner.asteroidId !== asteroid.id) continue
      otherMiner.freeOrbitalRadius = asteroid.orbitalRadius
      otherMiner.freeOrbitalAngle = asteroid.orbitalAngle
      otherMiner.asteroidId = null
      if (otherMiner.state !== 'standby-beaconing') {
        otherMiner.state = 'standby-beaconing'
        otherMiner.beaconReason = 'depleted'
        otherMiner.startBeacon()
      }
      otherMiner.pushToStore()
    }

    // Cancel ships traveling to this asteroid
    for (const ship of this.ships) {
      if (ship.asteroidTarget?.id === asteroid.id && ship.shipState === 'traveling-to-asteroid') {
        ship.asteroidTarget = null
        ship.shipState = 'idle'
        ship.target = null
        ship.pushToStore()
      }
    }

    // Auto-retire any designations for this depleted asteroid
    this.retireDesignationsForAsteroid(asteroid.id)

    // Remove asteroid from scene
    this.asteroids = this.asteroids.filter(a => a.id !== asteroid.id)
    this.asteroidMap.delete(asteroid.id)
    asteroid.destroy()
  }

  private performRecovery(ship: Ship): void {
    const minerId = this.shipMinerRecoveryTargets.get(ship.id)
    this.shipMinerRecoveryTargets.delete(ship.id)
    if (!minerId) {
      this.departShipForBase(ship)
      return
    }
    const miner = this.autoMinerMap.get(minerId)
    // If the miner was already recovered by another hauler (no longer in a
    // recoverable state), release this ship's reservation and leave — never
    // create a duplicate reference to the same miner.
    if (!miner || (miner.state !== 'standby-beaconing' && miner.state !== 'stuck' && miner.state !== 'dark')) {
      this.releaseReservationFor(ship, minerId)
      this.departShipForBase(ship)
      return
    }
    // Step 1: attach the miner (its own completion). If no slot can hold it, leave
    // the miner recoverable (re-beacon) rather than dropping it.
    if (!this.resolveReservation(ship, minerId, { kind: 'auto-miner', minerId })) {
      miner.state = 'standby-beaconing'
      miner.beaconReason = 'depleted'
      miner.startBeacon()
      miner.pushToStore()
      this.departShipForBase(ship)
      return
    }
    miner.freeOrbitalRadius = null
    miner.freeOrbitalAngle = null
    miner.state = 'in-transit'
    miner.beaconReason = null
    miner.setVisible(false)
    miner.stopBeacon()
    activeBeacons.update(beacons => beacons.filter(b => b.id !== minerId))
    miner.pushToStore()
    ship.minerTarget = miner

    // Eject the partial active net so its resources come home (collected if a slot
    // is free, otherwise orphaned to free-orbit — never lost).
    miner.ejectActiveNet()

    // Step 2: collect any tethered nets as separate per-item steps (beginCollecting
    // no-ops if none), then orphan whatever did not fit and head home.
    this.beginCollecting(ship, miner, () => {
      this.orphanRemainingNets(miner)
      this.departShipForBase(ship)
    })
  }

  private performDeploy(ship: Ship): void {
    const asteroid = ship.asteroidTarget
    if (!asteroid) {
      ship.shipState = 'waiting-at-asteroid'
      ship.pushToStore()
      return
    }

    // WI 838 (defence-in-depth): a miner's legs cannot wrap an ungrippable (large) rock, so never
    // attach to one even if a mine dispatch somehow reached here. Keep the miner on the ship and
    // send it home rather than stranding it. The dispatcher gate normally prevents this path.
    if (!isGrippableRadius(asteroidRadius(asteroid.sizeCategory))) {
      ship.asteroidTarget = null
      this.departShipForBase(ship)
      return
    }

    const slotIndex = ship.attachmentPoints.findIndex(
      ap => ap.size === 'medium' && ap.payload?.kind === 'auto-miner',
    )
    if (slotIndex === -1) {
      ship.shipState = 'waiting-at-asteroid'
      ship.pushToStore()
      return
    }

    const slot = ship.attachmentPoints[slotIndex]
    if (slot.payload?.kind !== 'auto-miner') return

    const miner = this.autoMinerMap.get(slot.payload.minerId)
    if (!miner) {
      ship.attachmentPoints[slotIndex] = { ...slot, payload: null }
      ship.shipState = 'waiting-at-asteroid'
      ship.pushToStore()
      return
    }

    // Backstop: never deploy a second miner onto an asteroid that already has one
    // (e.g. an un-designate/re-designate race dispatched a duplicate). Keep this
    // miner, re-mark the asteroid as being mined, and return to base.
    if (this.autoMiners.some(m => m !== miner && m.asteroidId === asteroid.id)) {
      this.retireDesignationsForAsteroid(asteroid.id)
      this.designations.push({ id: nanoid(), asteroidId: asteroid.id, kind: 'mine', status: 'fulfilled', claimedByShipId: null })
      designationQueue.set([...this.designations])
      ship.asteroidTarget = null
      this.departShipForBase(ship)
      return
    }

    // Transfer nets from NetStore: MINER_INITIAL_NETS spares + 1 active = total MINER_INITIAL_NETS + 1
    const netStoreSlot = ship.attachmentPoints.find(
      ap => ap.payload?.kind === 'net-store',
    )
    let transferred = 0
    if (netStoreSlot?.payload?.kind === 'net-store') {
      const desired = MINER_INITIAL_NETS + 1
      transferred = Math.min(desired, netStoreSlot.payload.currentNets)
      netStoreSlot.payload.currentNets -= transferred
    }
    miner.spareNetCount = Math.max(0, transferred - 1)  // last net is active net
    miner.activeNetFill = 0

    // Clear attachment slot
    ship.attachmentPoints[slotIndex] = { ...slot, payload: null }

    // Reveal miner at ship position, tween to asteroid. Attach on the side the ship approached
    // from (first-contact surface), not a fixed top point (WI 787).
    miner.asteroidId = asteroid.id
    miner.attachAngle = bearingTo(asteroid.x, asteroid.y, ship.x, ship.y)
    miner.state = 'deploying'
    miner.setPosition(ship.x, ship.y)
    miner.setVisible(true)

    // Ensure a fulfilled designation marks this asteroid as being mined, even if
    // the claimed designation was removed by an un-designate mid-delivery (so it
    // cannot be re-designated and a second miner stacked on top).
    const claimedDesig = this.designations.find(d => d.claimedByShipId === ship.id && d.kind === 'mine')
    if (claimedDesig) {
      this.fulfillDesignation(claimedDesig.id)
    } else if (!this.designations.some(d => d.asteroidId === asteroid.id && d.kind === 'mine')) {
      this.designations.push({ id: nanoid(), asteroidId: asteroid.id, kind: 'mine', status: 'fulfilled', claimedByShipId: null })
      designationQueue.set([...this.designations])
    }

    // WI 819: glide to the LIVE grip anchor of the (orbiting) asteroid rather than a fixed dest
    // captured now, so the miner does not teleport on the deploy→attaching handoff or as the rock
    // moves during the glide. Tween a progress value and lerp ship→current-anchor each frame.
    const startX = miner.x
    const startY = miner.y
    const prog = { t: 0 }
    this.attachRetryCount.set(ship.id, ATTACH_MAX_RETRIES)
    this.tweens.add({
      targets: prog,
      t: 1,
      duration: MINER_DEPLOY_DURATION_MS,
      ease: 'Power2',
      onUpdate: () => {
        const ast = this.asteroidMap.get(asteroid.id)
        const dest = ast
          ? gripAnchor(ast.x, ast.y, miner.attachAngle, ast.displayWidth / 2)
          : { x: startX, y: startY }
        miner.setPosition(
          Phaser.Math.Linear(startX, dest.x, prog.t),
          Phaser.Math.Linear(startY, dest.y, prog.t),
        )
      },
      onComplete: () => {
        miner.state = 'attaching'
        miner.pushToStore()
        this.beginAttachAttempt(ship, miner, asteroid)
      },
    })

    // WI 745: play the scripted delivery choreography (lunge → aside → flip → settle) on the
    // hauler, layered on its parked orbit point, while the miner tween (above) smacks in. The
    // inward direction is captured now, toward the asteroid centre.
    this.shipDeploySeq.set(ship.id, {
      start: this.time.now,
      inward: Math.atan2(asteroid.y - ship.y, asteroid.x - ship.x),
    })

    ship.shipState = 'waiting-at-asteroid'
    ship.pushToStore()
  }

  private beginAttachAttempt(ship: Ship, miner: AutoMiner, asteroid: Asteroid): void {
    if (!miner.active || ship.shipState !== 'waiting-at-asteroid') {
      this.attachRetryCount.delete(ship.id)
      return
    }

    if (asteroid.currentQuantity <= 0) {
      miner.state = 'standby-beaconing'
      miner.beaconReason = 'depleted'
      miner.startBeacon()
      miner.pushToStore()
      this.attachRetryCount.delete(ship.id)
      this.retireDesignationsForAsteroid(asteroid.id)
      return
    }

    const effectiveFailProb = ATTACH_FAILURE_PROB + CONDITION_MAX_PENALTY * conditionPenaltyFraction(miner.condition)
    if (Math.random() >= effectiveFailProb) {
      miner.state = 'mining'
      miner.beaconReason = null
      miner.pushToStore()
      this.attachRetryCount.delete(ship.id)
      return
    }

    miner.condition = Math.max(0, miner.condition - CONDITION_DEGRADE_PER_FAIL)

    if (miner.condition < CONDITION_CAP_THRESHOLD && Math.random() < CATASTROPHIC_FAIL_PROB) {
      this.pushAttachNotification('Miner destroyed — catastrophic attach failure', true)
      this.attachRetryCount.delete(ship.id)
      // Miner gone: the fulfilled reconcile in autoDispatch reverts the asteroid's
      // designation to queued so a replacement is dispatched. No cooldown — a
      // healthy miner could still attach here.
      this.autoMiners = this.autoMiners.filter(m => m.id !== miner.id)
      this.autoMinerMap.delete(miner.id)
      this.fleet.deregisterMiner(miner.id)
      miner.destroy()
      ship.shipState = 'traveling-to-base'
      ship.target = { x: this.base.x, y: this.base.y }
      ship.pushToStore()
      return
    }

    miner.state = 'drifting'
    miner.pushToStore()

    const remaining = (this.attachRetryCount.get(ship.id) ?? 1) - 1
    this.attachRetryCount.set(ship.id, remaining)

    const attemptNum = ATTACH_MAX_RETRIES - remaining
    this.pushAttachNotification(
      `Miner attach failed (attempt ${attemptNum}/${ATTACH_MAX_RETRIES})${remaining > 0 ? ' — retrying' : ''}`,
      false,
    )

    this.tweens.add({
      targets: miner,
      x: miner.x + 25,
      y: miner.y + 15,
      duration: ATTACH_DRIFT_DURATION_MS,
      ease: 'Power1',
    })

    if (remaining > 0) {
      this.time.delayedCall(ATTACH_RETRY_DELAY_MS, () => {
        const pos = gripAnchor(asteroid.x, asteroid.y, miner.attachAngle, asteroid.displayWidth / 2)
        miner.setPosition(pos.x, pos.y)
        miner.state = 'attaching'
        miner.pushToStore()
        this.beginAttachAttempt(ship, miner, asteroid)
      })
    } else {
      this.time.delayedCall(ATTACH_RETRY_DELAY_MS, () => {
        this.handleAttachExhaustion(ship, miner, asteroid)
      })
    }
  }

  private handleAttachExhaustion(ship: Ship, miner: AutoMiner, asteroid: Asteroid): void {
    this.attachRetryCount.delete(ship.id)

    // The deploy failed: mark the asteroid undeployable for a cooldown so it is not
    // immediately re-targeted. The designation reverts to queued via the fulfilled
    // reconcile in autoDispatch (the miner detaches below) and the cooldown gates
    // re-dispatch until the window passes — i.e. temporary, then retryable.
    this.attachCooldowns.set(asteroid.id, this.time.now + ATTACH_COOLDOWN_MS)

    const freeSlot = ship.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
    if (freeSlot) {
      freeSlot.payload = { kind: 'auto-miner', minerId: miner.id }
      miner.state = 'in-transit'
      miner.beaconReason = null
      miner.asteroidId = null
      miner.setVisible(false)
    } else {
      // No slot to recover into: miner stays at the asteroid as 'stuck', beaconing
      // for manual recovery. The hauler still returns to base.
      console.warn(`handleAttachExhaustion: no free medium slot on ship ${ship.id}, miner ${miner.id} — stuck`)
      miner.state = 'stuck'
      miner.beaconReason = 'stuck'
      miner.startBeacon()
    }

    miner.pushToStore()

    // The hauler is done here regardless of outcome — send it home rather than
    // leaving it stranded in waiting-at-asteroid.
    this.departShipForBase(ship)

    this.pushAttachNotification(
      `Miner attach exhausted — ${asteroid.resourceType} asteroid`,
      true,
    )
  }

  private initiateRepair(minerId: string): boolean {
    const miner = this.autoMinerMap.get(minerId)
    if (!miner || miner.state !== 'station-stored') return false

    const cost = Math.round((1.0 - miner.condition) * 100) * this.effectiveRepairPrice()

    const slotIndex = this.hangarOccupants.findIndex(occ => occ === null)
    if (slotIndex === -1) return false

    if (this.base.credits < cost) return false

    this.base.credits -= cost
    this.hangarOccupants[slotIndex] = minerId
    this.base.stationMinerIds = this.base.stationMinerIds.filter(id => id !== minerId)
    this.base.pushToStore()

    miner.state = 'station-repair'
    miner.pushToStore()

    const isOwnedBay = slotIndex < this.base.ownedHangarCount
    const duration = isOwnedBay && this.base.hangarPressurized
      ? MINER_REPAIR_DURATION_MS * HANGAR_PRESSURIZED_FACTOR
      : MINER_REPAIR_DURATION_MS

    this.minerRepairs.set(minerId, { slotIndex })
    this.time.delayedCall(duration, () => this.completeRepair(minerId))
    return true
  }

  private completeRepair(minerId: string): void {
    const repair = this.minerRepairs.get(minerId)
    if (!repair) return
    this.minerRepairs.delete(minerId)
    this.hangarOccupants[repair.slotIndex] = null

    const miner = this.autoMinerMap.get(minerId)
    if (!miner) return

    miner.condition = 1.0

    if (this.base.storeAutoMiner(minerId)) {
      miner.state = 'station-stored'
      miner.beaconReason = null
    } else {
      // No storage slot free — eject to orbit near base for beacon recovery
      miner.freeOrbitalRadius = this.base.orbitalRadius
      miner.freeOrbitalAngle = this.base.orbitalAngle + 0.15
      miner.setPosition(
        Math.cos(miner.freeOrbitalAngle) * miner.freeOrbitalRadius,
        Math.sin(miner.freeOrbitalAngle) * miner.freeOrbitalRadius - 20,
      )
      miner.state = 'standby-beaconing'
      miner.beaconReason = 'depleted'
      miner.setVisible(true)
      miner.startBeacon()
    }

    miner.pushToStore()
  }

  private pushAttachNotification(message: string, exhausted: boolean): void {
    const entry: AttachNotification = { id: nanoid(), message, exhausted }
    attachNotifications.update(ns => [...ns, entry])
    this.time.delayedCall(NOTIFICATION_DURATION_MS, () => {
      attachNotifications.update(ns => ns.filter(n => n.id !== entry.id))
    })
  }

  private commissionNewShip(): void {
    if (!this.base.commissionShip()) return
    const index = this.ships.length + 1
    const name = `Hauler-${String(index).padStart(2, '0')}`
    const offset = 40 + (index % 4) * 20
    const angle = (index * 90) % 360
    const spawnX = this.base.x + Math.cos(Phaser.Math.DegToRad(angle)) * offset
    const spawnY = this.base.y + Math.sin(Phaser.Math.DegToRad(angle)) * offset
    const ship = new Ship(this, spawnX, spawnY, name, { x: this.base.x, y: this.base.y }, this.base)
    this.ships.push(ship)
    this.base.registerShip(ship.id)
    this.fleet.registerShip(ship)
    this.attachShipEvents(ship)
  }

  private performPurchaseMiner(): void {
    // Buy a miner into Base station storage; refuse if storage is full.
    if (this.base.stationMinerIds.length >= this.base.stationMinerSlotCount) return
    if (!this.base.purchaseMiner()) return

    const miner = new AutoMiner(this)
    miner.state = 'station-stored'
    miner.setVisible(false)
    this.autoMiners.push(miner)
    this.autoMinerMap.set(miner.id, miner)
    this.fleet.registerMiner(miner)
    this.attachMinerEvents(miner)
    this.base.storeAutoMiner(miner.id)
  }

  private initiateShipUpgrade(shipId: string, stat: 'cargo'): void {
    const ship = this.ships.find(s => s.id === shipId)
    if (!ship) return
    if (ship.shipState !== 'idle') return
    if (stat === 'cargo') {
      if (ship.cargoUpgradeLevel >= MAX_UPGRADE_LEVEL) return
      const cost = CARGO_UPGRADE_COSTS[ship.cargoUpgradeLevel]
      if (this.base.credits < cost) return
      const slotPos = this.assignHangarSlot(ship)
      if (slotPos === null) return  // no bay available
      this.base.credits -= cost
      this.base.pushToStore()
      this.shipPendingUpgrades.set(ship.id, stat)
      ship.target = { ...slotPos }
      ship.shipState = 'traveling-to-hangar'
      ship.pushToStore()
    }
  }

  private handleHangarEntry(ship: Ship): void {
    const slotIdx = ship.hangarSlotIndex
    if (slotIdx === null) {
      ship.shipState = 'idle'
      ship.pushToStore()
      return
    }
    const slotPos = this.hangarBayPos(slotIdx)
    const isOwnedPressurized = slotIdx < this.base.ownedHangarCount && this.base.hangarPressurized
    const duration = UPGRADE_HANGAR_DURATION * (isOwnedPressurized ? HANGAR_PRESSURIZED_FACTOR : 1)
    ship.enterHangar(slotPos, duration)
  }

  private applyUpgradeStat(ship: Ship, stat: 'cargo'): void {
    if (stat === 'cargo') {
      if (ship.cargoUpgradeLevel >= MAX_UPGRADE_LEVEL) return
      ship.cargoUpgradeLevel++
      ship.cargoCapacity = CARGO_CAPACITY_TIERS[ship.cargoUpgradeLevel]
    }
    ship.pushToStore()
  }

  private handleFetchStationMinerArrival(ship: Ship): void {
    const asteroidId = this.shipPendingDesignationAsteroid.get(ship.id)
    this.shipPendingDesignationAsteroid.delete(ship.id)

    const designation = this.designations.find(
      d => d.claimedByShipId === ship.id,
    )

    const minerId = this.base.retrieveAutoMiner()
    if (!minerId || !asteroidId) {
      // Storage empty or pending asteroid lost — release designation and go idle
      if (designation) this.releaseDesignation(designation.id)
      ship.shipState = 'idle'
      ship.target = null
      ship.pushToStore()
      return
    }

    const miner = this.autoMinerMap.get(minerId)
    if (!miner) {
      if (designation) this.releaseDesignation(designation.id)
      ship.shipState = 'idle'
      ship.target = null
      ship.pushToStore()
      return
    }

    const freeSlot = ship.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
    if (!freeSlot) {
      // No free slot; put miner back and release designation
      this.base.storeAutoMiner(minerId)
      if (designation) this.releaseDesignation(designation.id)
      ship.shipState = 'idle'
      ship.target = null
      ship.pushToStore()
      return
    }

    miner.state = 'in-transit'
    miner.setVisible(false)
    freeSlot.payload = { kind: 'auto-miner', minerId }
    miner.pushToStore()

    const asteroid = this.asteroidMap.get(asteroidId)
    if (!asteroid) {
      if (designation) this.releaseDesignation(designation.id)
      ship.shipState = 'idle'
      ship.target = null
      ship.pushToStore()
      return
    }

    ship.asteroidTarget = asteroid
    ship.target = { x: asteroid.x, y: asteroid.y }
    ship.shipState = 'traveling-to-asteroid'
    ship.pushToStore()
  }

  addDesignation(asteroidId: string, kind: 'mine' | 'scan' | 'fracture' = 'mine'): void {
    if (this.designations.some(d => d.asteroidId === asteroidId && d.kind === kind)) return
    if (kind === 'mine') {
      // Do not mine-designate an asteroid that already has a miner deployed/deploying there
      // (e.g. after an un-designate mid-delivery left it mined but un-designated).
      if (this.autoMiners.some(m => m.asteroidId === asteroidId)) return
    } else if (kind === 'scan') {
      // Scanning an already-scanned asteroid is a no-op.
      if (this.asteroidMap.get(asteroidId)?.scanned) return
    }
    // 'fracture' has no precondition (WI 840, design R2: not scan-gated — a player may gamble a
    // charge on an unscanned large rock).
    const entry: MiningDesignation = { id: nanoid(), asteroidId, kind, status: 'queued', claimedByShipId: null }
    this.designations.push(entry)
    designationQueue.set([...this.designations])
    // Event intake (WI 755): notify the Dispatcher so the task exists immediately; the
    // per-tick reconcile sweep remains authoritative and gates it on world conditions.
    this.dispatcher.notify(DEFAULT_OWNER, kind, asteroidId)
  }

  removeDesignation(asteroidId: string, kind?: 'mine' | 'scan' | 'fracture'): void {
    this.designations = this.designations.filter(
      d => d.asteroidId !== asteroidId || (kind !== undefined && d.kind !== kind),
    )
    designationQueue.set([...this.designations])
    // Event intake (WI 755): drop the corresponding task(s); the sweep would also drop them.
    if (kind === undefined) {
      this.dispatcher.cancel(DEFAULT_OWNER, 'mine', asteroidId)
      this.dispatcher.cancel(DEFAULT_OWNER, 'scan', asteroidId)
      this.dispatcher.cancel(DEFAULT_OWNER, 'fracture', asteroidId)
    } else {
      this.dispatcher.cancel(DEFAULT_OWNER, kind, asteroidId)
    }
  }

  claimDesignation(id: string, shipId: string): boolean {
    const entry = this.designations.find(d => d.id === id)
    if (!entry || entry.status === 'claimed') return false
    entry.status = 'claimed'
    entry.claimedByShipId = shipId
    designationQueue.set([...this.designations])
    return true
  }

  releaseDesignation(id: string): void {
    const idx = this.designations.findIndex(d => d.id === id)
    if (idx < 0) return
    const entry = this.designations[idx]
    if (entry.status !== 'claimed') return
    this.designations.splice(idx, 1)
    entry.status = 'queued'
    entry.claimedByShipId = null
    this.designations.push(entry)
    designationQueue.set([...this.designations])
  }

  fulfillDesignation(id: string): void {
    const entry = this.designations.find(d => d.id === id)
    if (!entry) return
    // Keep the entry bound to its asteroid ("being mined") so it cannot be
    // re-designated; retireDesignationsForAsteroid removes it on depletion.
    entry.status = 'fulfilled'
    entry.claimedByShipId = null
    designationQueue.set([...this.designations])
  }

  retireDesignationsForAsteroid(asteroidId: string): void {
    const had = this.designations.some(d => d.asteroidId === asteroidId)
    if (!had) return
    this.designations = this.designations.filter(d => d.asteroidId !== asteroidId)
    designationQueue.set([...this.designations])
  }

  /** Assigns scanner-haulers to queued scan designations (probe stays on the hauler). */
  /** Re-queue claimed scan designations whose hauler was diverted/lost (WI 755 housekeeping,
   *  formerly the head of dispatchScans). */
  private reconcileScanClaims(): void {
    let reverted = false
    for (const d of this.designations) {
      if (d.kind !== 'scan' || d.status !== 'claimed') continue
      const ship = this.ships.find(s => s.id === d.claimedByShipId)
      const onJob = !!ship && ship.isScanJob && ship.asteroidTarget?.id === d.asteroidId
      if (!onJob) {
        d.status = 'queued'
        d.claimedByShipId = null
        reverted = true
      }
    }
    if (reverted) designationQueue.set([...this.designations])
  }

  /** Re-queue claimed fracture designations whose charge-hauler is no longer on the job (WI 840):
   *  diverted, lost, or — since `isFractureJob` is not persisted — reloaded from a save mid-delivery.
   *  The drawn charge remains in the (persisted) slot, so the re-queued designation is re-served by
   *  that same charge-carrying hauler with no double-draw. Mirrors `reconcileScanClaims`. */
  private reconcileFractureClaims(): void {
    let reverted = false
    for (const d of this.designations) {
      if (d.kind !== 'fracture' || d.status !== 'claimed') continue
      const ship = this.ships.find(s => s.id === d.claimedByShipId)
      const onJob = !!ship && ship.isFractureJob && ship.asteroidTarget?.id === d.asteroidId
      if (!onJob) {
        d.status = 'queued'
        d.claimedByShipId = null
        reverted = true
      }
    }
    if (reverted) designationQueue.set([...this.designations])
  }

  /** Execute a scan task with the value-selected `hauler` (WI 756): use a carried scanner, or
   *  draw one from station storage (the ship was chosen with a free small slot when drawing). */
  private executeScanTask(asteroidId: string, hauler: Ship): void {
    const designation = this.designations.find(d => d.kind === 'scan' && d.status === 'queued' && d.asteroidId === asteroidId)
    if (!designation) return
    const asteroid = this.asteroidMap.get(asteroidId)
    if (!asteroid || asteroid.scanned) {
      this.removeDesignation(asteroidId, 'scan')
      return
    }
    // A scan ship is already en route to this asteroid.
    if (this.ships.some(s => s.isScanJob && s.asteroidTarget?.id === asteroidId)) return

    const drawFromStorage = !shipCarriesScanner(hauler)
    if (drawFromStorage && this.base.scannerCount <= 0) return // shortage — leave queued
    if (!this.claimDesignation(designation.id, hauler.id)) return

    if (drawFromStorage) {
      const slot = hauler.attachmentPoints.find(ap => ap.size === 'small' && ap.payload === null)
      if (!slot) {
        this.releaseDesignation(designation.id)
        return
      }
      slot.payload = { kind: 'scanner' }
      this.base.scannerCount--
      this.base.pushToStore()
    }
    hauler.asteroidTarget = asteroid
    hauler.isScanJob = true
    hauler.target = { x: asteroid.x, y: asteroid.y }
    hauler.shipState = 'traveling-to-asteroid'
    hauler.pushToStore()
  }

  /** Reveals the scanned asteroid's composition, clears the scan job (probe stays on the hauler). */
  private completeScan(ship: Ship): void {
    const asteroid = ship.asteroidTarget
    if (asteroid) {
      asteroid.reveal() // mark scanned + flip the unknown sprite to the resource frame
      this.removeDesignation(asteroid.id, 'scan') // job done; the scanned flag is the persistent record
    }
    ship.isScanJob = false
    ship.asteroidTarget = null
    ship.target = null
    ship.waitOrbitalAngle = null // reset park orbit used while scanning
    ship.shipState = 'idle'
    ship.pushToStore()
  }

  /** Execute a fracture task with the value-selected `hauler` (WI 840): carry a charge, or draw one
   *  from station storage into a free small slot (mirrors the scanner draw); claim the designation
   *  and travel to detonate it. Guards re-checked so a hauler already claimed this pass isn't reused. */
  private executeFractureTask(asteroidId: string, hauler: Ship): void {
    const designation = this.designations.find(d => d.kind === 'fracture' && d.status === 'queued' && d.asteroidId === asteroidId)
    if (!designation) return
    const asteroid = this.asteroidMap.get(asteroidId)
    if (!asteroid || isGrippableRadius(asteroidRadius(asteroid.sizeCategory))) {
      this.removeDesignation(asteroidId, 'fracture') // gone or (somehow) grippable — no longer fracturable
      return
    }
    // A charge hauler is already en route to this asteroid.
    if (this.ships.some(s => s.isFractureJob && s.asteroidTarget?.id === asteroidId)) return

    const drawFromStorage = !shipCarriesCharge(hauler)
    if (drawFromStorage && this.base.chargeCount <= 0) return // shortage — leave queued
    if (!this.claimDesignation(designation.id, hauler.id)) return

    if (drawFromStorage) {
      const slot = hauler.attachmentPoints.find(ap => ap.size === 'small' && ap.payload === null)
      if (!slot) {
        this.releaseDesignation(designation.id)
        return
      }
      slot.payload = { kind: 'charge' }
      this.base.chargeCount--
      this.base.pushToStore()
    }
    hauler.asteroidTarget = asteroid
    hauler.isFractureJob = true
    hauler.target = { x: asteroid.x, y: asteroid.y }
    hauler.shipState = 'traveling-to-asteroid'
    hauler.pushToStore()
  }

  /** Arrival of a charge-carrying hauler (WI 840): play the WI 745 delivery verb once, then fire the
   *  detonation after the choreography. If the target vanished / became grippable / was un-designated
   *  in transit, abort and return the charge (R1) rather than detonating. Idempotent per delivery. */
  private performChargeDelivery(ship: Ship): void {
    if (this.shipChargeDeliveryStarted.has(ship.id)) return
    const asteroid = ship.asteroidTarget
    const stillValid =
      !!asteroid &&
      this.asteroidMap.has(asteroid.id) &&
      !isGrippableRadius(asteroidRadius(asteroid.sizeCategory)) &&
      shipCarriesCharge(ship) &&
      this.designations.some(d => d.kind === 'fracture' && d.asteroidId === asteroid.id)
    if (!stillValid) {
      if (asteroid) this.removeDesignation(asteroid.id, 'fracture')
      this.returnChargeToStorage(ship) // R1: charge survives an aborted delivery
      ship.asteroidTarget = null
      this.departShipForBase(ship)
      return
    }
    this.shipChargeDeliveryStarted.add(ship.id)
    // WI 745 verb: lunge → aside → flip → settle over the parked orbit point (as the miner deploy).
    ship.waitOrbitalAngle = null
    this.shipDeploySeq.set(ship.id, {
      start: this.time.now,
      inward: Math.atan2(asteroid.y - ship.y, asteroid.x - ship.x),
    })
    this.time.delayedCall(DEPLOY_SEQ_DURATION * 1000, () => {
      if (ship.shipState === 'delivering-charge') this.detonateFractureCharge(ship, asteroid)
    })
  }

  /** Consume the charge and fire the WI 841 shatter hook (R1: consumption happens only here, on a
   *  successful detonation), clear the fracture designation, and send the hauler home. */
  private detonateFractureCharge(ship: Ship, asteroid: Asteroid): void {
    const slot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'charge')
    if (slot) slot.payload = null // the charge is spent
    this.removeDesignation(asteroid.id, 'fracture')
    this.fractureAsteroid(asteroid) // WI 841 fills this
    ship.asteroidTarget = null
    ship.waitOrbitalAngle = null
    this.departShipForBase(ship) // clears isFractureJob + the delivery guard
  }

  /** Return a hauler's carried charge to station storage (R1 abort path); no-op if it carries none. */
  private returnChargeToStorage(ship: Ship): boolean {
    const slot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'charge')
    if (!slot) return false
    slot.payload = null
    this.base.chargeCount++
    this.base.pushToStore()
    return true
  }

  /**
   * WI 841 detonation: shatter the ungrippable parent into N grippable, known, value-conserving
   * children on perturbed orbits (pure `fractureChildren`), remove the parent via the existing
   * asteroid-removal lifecycle, and play the detonation VFX. Deterministic from parent id + world
   * seed; children persist through the normal asteroid save path.
   */
  private fractureAsteroid(asteroid: Asteroid): void {
    const px = asteroid.x
    const py = asteroid.y
    const children = fractureChildren(
      {
        id: asteroid.id,
        orbitalRadius: asteroid.orbitalRadius,
        orbitalAngle: asteroid.orbitalAngle,
        resourceType: asteroid.resourceType,
        composition: asteroid.composition,
        currentQuantity: asteroid.currentQuantity,
      },
      gameState.worldSeed,
    )

    // Remove the parent (reuse the depletion/removal lifecycle; an ungrippable rock has no attached
    // miners, so no miner-detach is needed). Cancel any ship still travelling to it (defensive).
    for (const ship of this.ships) {
      if (ship.asteroidTarget?.id === asteroid.id && ship.shipState === 'traveling-to-asteroid') {
        ship.asteroidTarget = null
        ship.shipState = 'idle'
        ship.target = null
        ship.pushToStore()
      }
    }
    this.retireDesignationsForAsteroid(asteroid.id)
    this.asteroids = this.asteroids.filter(a => a.id !== asteroid.id)
    this.asteroidMap.delete(asteroid.id)
    asteroid.destroy()

    // Spawn the children as ordinary asteroids (mirrors trySpawnCompanyAsteroid).
    for (const data of children) {
      const child = new Asteroid(this, data)
      this.asteroids.push(child)
      this.asteroidMap.set(child.id, child)
    }

    this.spawnDetonationVfx(px, py)

    // R4: report child count + the value split (conservation) for tuning debrisFraction / N.
    if (this.debugMode) {
      const before = Math.round(asteroid.currentQuantity)
      const after = children.reduce((sum, c) => sum + c.currentQuantity, 0)
      this.pushAttachNotification(`Fracture: ${children.length} children, ${before}→${after} ore`, false)
    }
  }

  /** One-shot detonation particle burst at (x, y); the emitter self-destroys after its lifespan. */
  private spawnDetonationVfx(x: number, y: number): void {
    if (!this.textures.exists(PARTICLE_TEXTURE_KEY)) return
    const emitter = this.add.particles(x, y, PARTICLE_TEXTURE_KEY, {
      speed: { min: 40, max: 160 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.6, end: 0 },
      alpha: { start: 1, end: 0 },
      lifespan: 600,
      quantity: 24,
      emitting: false,
    })
    emitter.setDepth(DEPTH_NET) // above asteroids, like the nets/body layer
    emitter.explode(24)
    this.time.delayedCall(700, () => emitter.destroy())
  }

  // ── Attachment slot claiming (single authoritative path) ──────────────────

  /** Assigns a payload to the first free medium slot. Returns true on success. */
  private claimFreeMediumSlot(ship: Ship, payload: AttachmentPayload): boolean {
    const slot = ship.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
    if (!slot) return false
    slot.payload = payload
    return true
  }

  /**
   * Converts a reservation for `targetId` on `ship` into a real payload. Falls
   * back to any free medium slot if the reservation is missing. Returns true if
   * the payload was placed.
   */
  private resolveReservation(ship: Ship, targetId: string, payload: AttachmentPayload): boolean {
    const reserved = ship.attachmentPoints.find(
      ap => ap.payload?.kind === 'reserved' && ap.payload.targetId === targetId,
    )
    if (reserved) {
      reserved.payload = payload
      return true
    }
    return this.claimFreeMediumSlot(ship, payload)
  }

  /**
   * Orphans a miner's remaining (uncollected) full-tethered nets when it is
   * recovered without them: each net is placed in its own free-orbit, kept
   * visible and full-tethered, and detached from the miner. Orphaned nets are
   * recoverable via the player "designate for collection" action — never hidden
   * or destroyed.
   */
  private orphanRemainingNets(miner: AutoMiner): void {
    if (miner.tetheredNetIds.length === 0) return
    const r = Math.max(Math.hypot(miner.x, miner.y), 1)
    let a = Math.atan2(miner.y, miner.x)
    for (const netId of miner.tetheredNetIds) {
      const net = this.cargoNetMap.get(netId)
      if (!net) continue
      net.freeOrbitalRadius = r
      net.freeOrbitalAngle = a
      net.asteroidId = null
      net.setVisible(true)
      net.setPosition(Math.cos(a) * r, Math.sin(a) * r)
      net.pushToStore()
      a += 0.04 // fan out so multiple orphaned nets do not overlap exactly
    }
    miner.tetheredNetIds = []
  }

  /** Clears any reserved slot on `ship` targeting `targetId` (→ empty). */
  private releaseReservationFor(ship: Ship, targetId: string): void {
    for (const ap of ship.attachmentPoints) {
      if (ap.payload?.kind === 'reserved' && ap.payload.targetId === targetId) ap.payload = null
    }
  }

  /**
   * True if a miner is already being recovered by any path: an en-route beacon
   * recovery, a slot already holding or reserved for it, or a waiting hauler mid
   * at-asteroid attach maneuver at the miner's asteroid. Single authoritative
   * guard so a Dispatch cannot double-claim a miner.
   */
  private isMinerBeingRecovered(minerId: string): boolean {
    if ([...this.shipMinerRecoveryTargets.values()].includes(minerId)) return true
    for (const ship of this.ships) {
      for (const ap of ship.attachmentPoints) {
        const p = ap.payload
        if (p?.kind === 'auto-miner' && p.minerId === minerId) return true
        if (p?.kind === 'reserved' && p.forKind === 'auto-miner' && p.targetId === minerId) return true
      }
    }
    const miner = this.autoMinerMap.get(minerId)
    if (miner?.asteroidId) {
      for (const ship of this.ships) {
        if (this.shipAttachManeuver.has(ship.id) && ship.asteroidTarget?.id === miner.asteroidId) return true
      }
    }
    return false
  }

  /** Recharges a miner's battery to full at the station, charging electricity. */
  private rechargeMinerAtStation(miner: AutoMiner): void {
    if (miner.battery >= MINER_BATTERY_MAX) return
    const deficit = MINER_BATTERY_MAX - miner.battery
    this.base.credits -= Math.round(deficit * this.effectiveElectricityPrice())
    miner.battery = MINER_BATTERY_MAX
    this.base.pushToStore()
  }

  /** True while the asteroid is in its post-exhaustion undeployable cooldown window. */
  private isAsteroidOnCooldown(asteroidId: string): boolean {
    const until = this.attachCooldowns.get(asteroidId)
    if (until === undefined) return false
    if (until <= this.time.now) {
      this.attachCooldowns.delete(asteroidId)
      return false
    }
    return true
  }

  private setupInput(): void {
    const keyboard = this.input.keyboard!

    this.cursors = keyboard.createCursorKeys()
    this.wasd = {
      up: keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.W),
      down: keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.S),
      left: keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.A),
      right: keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.D),
    }

    keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.HOME).on('down', () => {
      this.cameras.main.pan(0, 0, 300, 'Power2')
    })

    keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.ESC).on('down', () => {
      this.clearSelection()
      // Base panel stays pinned open; it is closed only via its X button.
    })

    keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.F).on('down', () => {
      this.toggleFollowCam()
    })

    keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.F9).on('down', () => {
      this.debugMode = !this.debugMode
      this.pushAttachNotification(`Debug mode ${this.debugMode ? 'ON' : 'OFF'}`, false)
      if (this.debugMode) this.checkInvariants()
    })

    // WI 794: F1 toggles the help overlay. The handler is event-based, so it still fires while the
    // sim is paused (input is not gated), letting the player close the panel.
    keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.F1).on('down', () => {
      helpOpen.update(v => !v)
    })
    // Freeze the sim while help is open: `helpPaused` early-returns update() (per-frame movement /
    // markets / processing), and pausing the scene clock + tweens halts the autoDispatch timer,
    // delayedCalls, and in-flight animations — a true freeze that resumes cleanly on close.
    this.helpUnsub = helpOpen.subscribe(v => {
      this.helpPaused = v
      this.time.paused = v
      if (v) this.tweens.pauseAll()
      else this.tweens.resumeAll()
    })

    this.input.on(
      'pointerdown',
      (pointer: Phaser.Input.Pointer, targets: Phaser.GameObjects.GameObject[]) => {
        if (pointer.rightButtonDown() || pointer.middleButtonDown()) {
          if (this.followCam) this.cancelFollowCam()
          this.isDragging = true
          this.dragLastX = pointer.x
          this.dragLastY = pointer.y
          if (pointer.rightButtonDown()) {
            this.rightDownX = pointer.x
            this.rightDownY = pointer.y
          }
        }

        if (pointer.leftButtonDown()) {
          const mmLeft = this.scale.width - MINIMAP_SIZE - MINIMAP_MARGIN
          const mmTop = MINIMAP_MARGIN
          if (
            pointer.x >= mmLeft && pointer.x <= mmLeft + MINIMAP_SIZE &&
            pointer.y >= mmTop && pointer.y <= mmTop + MINIMAP_SIZE
          ) {
            if (this.followCam) this.cancelFollowCam()
            const worldX = (pointer.x - mmLeft - MINIMAP_SIZE / 2) * (WORLD_SIZE / MINIMAP_SIZE)
            const worldY = (pointer.y - mmTop - MINIMAP_SIZE / 2) * (WORLD_SIZE / MINIMAP_SIZE)
            this.cameras.main.pan(worldX, worldY, 300, 'Power2')
            return
          }

          const hitShip = targets.some(t => t instanceof Ship)
          if (!hitShip) {
            const hitCargoNet = targets.find(t => t instanceof CargoNet) as CargoNet | undefined
            if (hitCargoNet) {
              this.clearSelection()
              this.selectedCargoNetEntity = hitCargoNet
              hitCargoNet.select()
            } else {
              const hitAutoMiner = targets.find(t => t instanceof AutoMiner) as AutoMiner | undefined
              if (hitAutoMiner && hitAutoMiner.state !== 'in-transit') {
                this.clearSelection()
                this.selectedAutoMinerEntity = hitAutoMiner
                hitAutoMiner.select()
              } else {
                const hitBase = targets.find(t => t instanceof Base)
                if (hitBase) {
                  selectedAsteroid.set(null)
                  if (this.selectedAutoMinerEntity) {
                    this.selectedAutoMinerEntity.deselect()
                    this.selectedAutoMinerEntity = null
                  }
                  basePanelOpen.set(true)
                  this.followEntity(this.base)
                } else {
                  const hitAsteroid = targets.find(t => t instanceof Asteroid) as Asteroid | undefined
                  if (hitAsteroid) {
                    if (
                      this.selectedShip &&
                      this.selectedShip.shipState === 'idle' &&
                      this.asteroidHasTetheredNets(hitAsteroid)
                    ) {
                      const haulerId = this.selectedShip.id
                      commandQueue.update(q => [...q, { type: 'collectNets', haulerId, asteroidId: hitAsteroid.id }])
                    } else {
                      this.clearSelection()
                      hitAsteroid.selectSelf()
                    }
                  } else {
                    this.clearSelection()
                    // Base panel stays pinned open; closed only via its X button.
                  }
                }
              }
            }
          }
        }
      },
    )

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      if (!this.isDragging) return
      const cam = this.cameras.main
      cam.scrollX -= (pointer.x - this.dragLastX) / cam.zoom
      cam.scrollY -= (pointer.y - this.dragLastY) / cam.zoom
      this.dragLastX = pointer.x
      this.dragLastY = pointer.y
    })

    this.input.on(
      'pointerup',
      (pointer: Phaser.Input.Pointer) => {
        if (!pointer.rightButtonDown() && !pointer.middleButtonDown()) {
          this.isDragging = false
        }

        if (pointer.rightButtonReleased()) {
          const dx = pointer.x - this.rightDownX
          const dy = pointer.y - this.rightDownY
          if (Math.sqrt(dx * dx + dy * dy) < DRAG_ORDER_THRESHOLD && this.selectedShip) {
            this.selectedShip.issueMoveTo(pointer.worldX, pointer.worldY)
          }
        }
      },
    )

    this.game.canvas.addEventListener('contextmenu', (e) => e.preventDefault())

    this.input.on(
      'wheel',
      (
        _pointer: Phaser.Input.Pointer,
        _objects: Phaser.GameObjects.GameObject[],
        _deltaX: number,
        deltaY: number,
      ) => {
        const cam = this.cameras.main
        cam.zoom = Phaser.Math.Clamp(cam.zoom + (deltaY > 0 ? -0.1 : 0.1), this.minZoom, MAX_ZOOM)
      },
    )
  }

  private onResize(size: Phaser.Structs.Size): void {
    for (const layer of this.starLayers) {
      layer.setSize(size.width, size.height)
    }
    this.minZoom = this.computeMinZoom()
    const cam = this.cameras.main
    if (cam.zoom < this.minZoom) cam.setZoom(this.minZoom)
  }

  // --- Cost levers: effective consumable prices = base × capacity-vs-demand factor.
  // Demand is owned-fleet composition (idle-safe: a count, not a timed drain).
  private effectiveElectricityPrice(): number {
    return effectivePrice(getPrice('electricity-per-battery-unit'), this.base.solarCapacity, this.autoMiners.length)
  }

  /** Effective price of a full thruster-fuel tank (per-unit at refuel; lowered by the propellant lever). */
  private effectiveFuelPrice(): number {
    return effectivePrice(getPrice('fuel-refuel'), this.base.propellantCapacity, this.ships.length)
  }

  /** Effective price of a full RCS tank (per-unit at refuel; lowered by the propellant lever). */
  private effectiveRcsPrice(): number {
    return effectivePrice(getPrice('rcs-refuel'), this.base.propellantCapacity, this.ships.length)
  }

  /**
   * Gradually refuel a docked (unloading) hauler's thruster fuel and RCS — charged per unit
   * at the live price as they fill — and recharge its battery (free). Called each frame so
   * the tanks rise smoothly over a visible duration instead of an instant top-up (WI 629).
   */
  private refuelDockedShip(ship: Ship, dt: number): void {
    let charged = 0
    if (ship.thrusterFuel < HAULER_FUEL_MAX) {
      const { next, added } = refuelStep(ship.thrusterFuel, HAULER_FUEL_MAX, HAULER_REFUEL_FUEL_RATE, dt)
      ship.thrusterFuel = next
      charged += refuelCharge(added, HAULER_FUEL_MAX, this.effectiveFuelPrice())
    }
    if (ship.rcsFuel < HAULER_RCS_MAX) {
      const { next, added } = refuelStep(ship.rcsFuel, HAULER_RCS_MAX, HAULER_REFUEL_RCS_RATE, dt)
      ship.rcsFuel = next
      charged += refuelCharge(added, HAULER_RCS_MAX, this.effectiveRcsPrice())
    }
    if (ship.battery < HAULER_BATTERY_MAX) {
      ship.battery = refuelStep(ship.battery, HAULER_BATTERY_MAX, HAULER_REFUEL_BATTERY_RATE, dt).next
    }
    if (charged > 0) {
      this.base.credits -= charged
      this.base.pushToStore()
    }
  }

  private effectiveRepairPrice(): number {
    return effectivePrice(getPrice('repair-per-condition-point'), this.base.foundryCapacity, this.autoMiners.length)
  }

  // --- Market events: seeded, persisted exogenous shocks that shift sell baselines.
  private advanceSchedule(spawn: boolean): void {
    const rng = createRng(Math.imul(this.eventSeed, 0x9e3779b1) >>> 0)
    this.eventSeed = (this.eventSeed + 1) >>> 0
    if (spawn) this.marketEvents.push(rollEvent(rng, this.gameClock))
    this.nextEventAt = this.gameClock + nextInterval(rng)
  }

  private updateMarketEvents(): void {
    // Spawn at most one due event per tick (caps catch-up after a backgrounded tab).
    if (this.gameClock >= this.nextEventAt) this.advanceSchedule(true)
    this.marketEvents = this.marketEvents.filter(e => !isExpired(e, this.gameClock))
    const now = this.gameClock
    this.base.applyEventMultipliers({
      iron:          combinedMultiplier(this.marketEvents, 'iron', now),
      ice:           combinedMultiplier(this.marketEvents, 'ice', now),
      silicates:     combinedMultiplier(this.marketEvents, 'silicates', now),
      'rare-metals': combinedMultiplier(this.marketEvents, 'rare-metals', now),
    })
    activeMarketEvents.set([...this.marketEvents])
  }

  private sampleMetrics(): void {
    const t = this.gameClock
    for (const type of ['iron', 'ice', 'silicates', 'rare-metals'] as ResourceType[]) {
      const m = this.base.markets[type]
      this.priceSeries[type] = pushBounded(
        this.priceSeries[type], { t, current: currentPrice(m), baseline: m.baseline }, METRICS_MAX_SAMPLES,
      )
    }
    priceHistory.set({
      iron:          this.priceSeries.iron,
      ice:           this.priceSeries.ice,
      silicates:     this.priceSeries.silicates,
      'rare-metals': this.priceSeries['rare-metals'],
    })
  }

  // --- Processing: autonomously drain the ore silo, separating ore into resources.
  // Idle-safe (only while ore present); pauses when the resource silo is full so it
  // never over-fills it (the back-pressure chain: resource full → ore backs up →
  // mining halts). Returns whether it processed this tick (for the UI status).
  private processOre(dt: number): boolean {
    if (this.base.oreQuantity <= 0 || this.base.isSiloFull()) return false
    const composition = { ...this.base.oreComposition }
    const drained = this.base.drainOre(PROCESSING_RATE * dt)
    if (drained <= 0) return false
    this.base.acceptCargo(separate(drained, composition))
    this.base.credits -= drained * getPrice('processing-fee') // flat 1cr/unit (WI 568)
    this.base.pushToStore()
    return true
  }

  private pushOreSiloStore(processing: boolean): void {
    oreSilo.set({
      quantity: this.base.oreQuantity,
      capacity: this.base.oreSiloCapacity,
      composition: { ...this.base.oreComposition },
      processing,
    })
  }

  private pushInfrastructureStore(): void {
    infrastructure.set({
      solar:      { capacity: this.base.solarCapacity,      demand: this.autoMiners.length, price: this.effectiveElectricityPrice(), base: getPrice('electricity-per-battery-unit') },
      propellant: { capacity: this.base.propellantCapacity, demand: this.ships.length,      price: this.effectiveFuelPrice(),      base: getPrice('fuel-refuel') },
      foundry:    { capacity: this.base.foundryCapacity,    demand: this.autoMiners.length, price: this.effectiveRepairPrice(),      base: getPrice('repair-per-condition-point') },
    })
  }

  update(_time: number, delta: number): void {
    this.drainCommandQueue()
    this.pushStationUsage()

    // WI 794: freeze the simulation while the help overlay is open (clock, markets, movement,
    // dispatch, metrics). The F1 handler is event-based so it still fires to close the panel.
    if (this.helpPaused) return

    const dt = delta / 1000
    this.gameClock += dt

    // Recover resource sell prices toward baseline; push to the UI a few times a
    // second rather than every frame (the price moves slowly).
    this.base.recoverMarkets(dt)
    this.marketPushAccumulator += dt
    if (this.marketPushAccumulator >= 0.25) {
      const elapsed = this.marketPushAccumulator
      this.marketPushAccumulator = 0
      this.updateMarketEvents()
      const processing = this.processOre(elapsed)
      this.base.pushMarketToStore()
      this.pushInfrastructureStore()
      this.pushOreSiloStore(processing)
    }

    this.metricsSampleAccumulator += dt
    if (this.metricsSampleAccumulator >= METRICS_SAMPLE_INTERVAL) {
      this.metricsSampleAccumulator = 0
      this.sampleMetrics()
    }

    // Advance the base along its orbit, then move everything anchored to it
    // (label, slot/hangar markers, docked/serviced ships).
    this.base.advanceOrbit(dt)
    this.updateBaseAttachments(dt)

    this.autoSaveAccumulator += dt
    if (this.autoSaveAccumulator >= AUTO_SAVE_INTERVAL) {
      this.autoSaveAccumulator = 0
      GameSaveService.save(this.buildSaveState())
    }

    this.companyArrivalAccumulator += dt
    if (this.companyArrivalAccumulator >= this.companyArrivalInterval()) {
      this.companyArrivalAccumulator = 0
      this.trySpawnCompanyAsteroid()
    }

    const cam = this.cameras.main
    const speed = PAN_SPEED * dt

    const left = this.cursors.left.isDown || this.wasd.left.isDown
    const right = this.cursors.right.isDown || this.wasd.right.isDown
    const up = this.cursors.up.isDown || this.wasd.up.isDown
    const down = this.cursors.down.isDown || this.wasd.down.isDown

    if (!this.followCam) {
      if (left) cam.scrollX -= speed
      else if (right) cam.scrollX += speed

      if (up) cam.scrollY -= speed
      else if (down) cam.scrollY += speed
    }

    for (let i = 0; i < this.starLayers.length; i++) {
      this.starLayers[i].tilePositionX = cam.scrollX * STAR_LAYERS[i].parallax
      this.starLayers[i].tilePositionY = cam.scrollY * STAR_LAYERS[i].parallax
    }

    for (const asteroid of this.asteroids) {
      asteroid.updateOrbit(dt)
    }

    // Update deployed miner positions to follow their asteroid.
    // Only include states where the miner should track its asteroid per-frame.
    // Do NOT include 'drifting' or other states that manage their own position via tweens.
    const deployedStates = new Set<AutoMinerState>([
      'attaching', 'mining', 'ejecting-net', 'net-starved', 'standby-beaconing', 'stuck', 'dark',
    ])
    for (const miner of this.autoMiners) {
      if (miner.asteroidId && deployedStates.has(miner.state)) {
        const asteroid = this.asteroidMap.get(miner.asteroidId)
        if (asteroid) {
          // Keep the attached miner pinned as the asteroid orbits: WI 819 grip anchor (inset over
          // the disk, toward the WI 787 approach side; null attachAngle → legacy top direction).
          const pos = gripAnchor(asteroid.x, asteroid.y, miner.attachAngle, asteroid.displayWidth / 2)
          miner.setPosition(pos.x, pos.y)
        } else if (miner.freeOrbitalRadius === null) {
          // Asteroid gone without a free-orbit assigned (e.g. the load-time
          // drifting→standby-beaconing rescue): adopt a free-orbit from the current
          // position so the miner coasts rather than freezing (WI 620 Finding 2). Subtract the
          // attach offset vector (WI 787) so the derived anchor is the asteroid-centre-equivalent
          // and the sprite does not pop. The free-orbit pass below advances and repositions it.
          const off = attachOffsetVec(miner.attachAngle)
          const el = fromCartesian(miner.x - off.dx, miner.y - off.dy)
          miner.freeOrbitalRadius = el.radius
          miner.freeOrbitalAngle = el.phase
        }
      }
    }

    // Run AutoMiner mining tick; detect asteroid depletion
    for (const miner of this.autoMiners) {
      if (miner.state === 'mining' && miner.asteroidId) {
        const asteroid = this.asteroidMap.get(miner.asteroidId)
        if (asteroid) {
          miner.updateMining(dt, asteroid)
          if (asteroid.currentQuantity <= 0 && this.asteroidMap.has(asteroid.id)) {
            this.removeDepletedAsteroid(asteroid, miner)
          }
        }
      }
    }

    // Drain beaconing/stuck miner battery
    for (const miner of this.autoMiners) {
      if (miner.state === 'standby-beaconing' || miner.state === 'stuck') {
        miner.battery = Math.max(0, miner.battery - MINER_BATTERY_DRAIN_BEACONING * dt)
        if (miner.battery <= 0) {
          miner.stopBeacon()
          miner.state = 'dark'
          activeBeacons.update(beacons => beacons.filter(b => b.id !== miner.id))
          miner.pushToStore()
        }
      }
    }

    // Field recharge: ships with chargeToggle on transfer fuel to attached miner's battery
    for (const ship of this.ships) {
      if (!ship.chargeToggle || ship.shipState !== 'waiting-at-asteroid') continue
      const minerSlot = ship.attachmentPoints.find(ap => ap.payload?.kind === 'auto-miner')
      if (!minerSlot || !minerSlot.payload || minerSlot.payload.kind !== 'auto-miner') continue
      const miner = this.autoMinerMap.get(minerSlot.payload.minerId)
      if (!miner || miner.battery >= MINER_BATTERY_MAX) continue
      ship.thrusterFuel = Math.max(0, ship.thrusterFuel - HAULER_FIELD_CHARGE_FUEL_RATE * dt)
      miner.battery = Math.min(MINER_BATTERY_MAX, miner.battery + HAULER_FIELD_CHARGE_BATTERY_RATE * dt)
      miner.pushToStore()
      ship.pushToStore()
    }

    // Update free-orbiting miner positions (asteroid depleted, miner detached)
    for (const miner of this.autoMiners) {
      if (miner.freeOrbitalRadius !== null && miner.freeOrbitalAngle !== null) {
        miner.freeOrbitalAngle += keplerianRate(miner.freeOrbitalRadius, ORBITAL_K) * dt
        const p = toCartesian({ radius: miner.freeOrbitalRadius, phase: miner.freeOrbitalAngle })
        miner.setPosition(p.x, p.y - 20)
      }
    }

    // Update orphaned (free-orbiting) net positions
    for (const net of this.cargoNets) {
      if (net.freeOrbitalRadius !== null && net.freeOrbitalAngle !== null) {
        net.freeOrbitalAngle += keplerianRate(net.freeOrbitalRadius, ORBITAL_K) * dt
        const p = toCartesian({ radius: net.freeOrbitalRadius, phase: net.freeOrbitalAngle })
        net.setPosition(p.x, p.y)
      }
    }

    // Update tethered net positions to orbit their miner
    const tetheredPositioned = new Set<string>()
    for (const miner of this.autoMiners) {
      const count = miner.tetheredNetIds.length
      for (let i = 0; i < count; i++) {
        const net = this.cargoNetMap.get(miner.tetheredNetIds[i])
        if (net && net.state === 'full-tethered') {
          const angle = (i / Math.max(1, count)) * Math.PI * 2
          net.setPosition(miner.x + Math.cos(angle) * 18, miner.y + Math.sin(angle) * 18)
          tetheredPositioned.add(net.id)
        }
      }
    }

    // Defensive: a visible full-tethered net with no positioning miner and no free-orbit
    // would otherwise freeze. Adopt a free-orbit from its current position so it coasts
    // (it is repositioned by the free-orbit pass next frame). Closes the net side of the
    // WI 620 Finding 2 guarantee.
    for (const net of this.cargoNets) {
      if (
        net.visible &&
        net.state === 'full-tethered' &&
        net.freeOrbitalRadius === null &&
        !tetheredPositioned.has(net.id)
      ) {
        const el = fromCartesian(net.x, net.y)
        net.freeOrbitalRadius = el.radius
        net.freeOrbitalAngle = el.phase
      }
    }

    // Detect miner state transitions requiring Hauler action
    for (const miner of this.autoMiners) {
      const waitingShip = this.ships.find(
        s => s.shipState === 'waiting-at-asteroid' && s.asteroidTarget?.id === miner.asteroidId,
      )
      if (!waitingShip) continue

      // Skip while this ship is mid attach maneuver (one-shot guard set below) or mid deploy
      // choreography (WI 745) — don't start a collect/resupply before the delivery finishes.
      if (this.shipAttachManeuver.has(waitingShip.id) || this.shipDeploySeq.has(waitingShip.id)) continue

      // Attachment-time capacity check: ship must have at least one free medium slot before
      // attempting any collection or recovery. If full, depart immediately so a capable ship
      // can be dispatched on the next autoDispatch tick.
      if (!shipHasFreeMediumSlot(waitingShip)) {
        this.departShipForBase(waitingShip)
        continue
      }

      if (miner.state === 'net-starved') {
        // Resupply takes priority over collection when NetStore has nets
        const netStoreSlot = waitingShip.attachmentPoints.find(ap => ap.payload?.kind === 'net-store')
        if (netStoreSlot?.payload?.kind === 'net-store' && netStoreSlot.payload.currentNets >= 1) {
          this.beginResupply(waitingShip, miner)
        } else {
          // NetStore empty — fall back to collecting any full-tethered nets
          this.beginCollecting(waitingShip, miner)
        }
      } else if (miner.state === 'standby-beaconing') {
        const freeSlot = waitingShip.attachmentPoints.find(ap => ap.size === 'medium' && ap.payload === null)
        if (freeSlot) {
          // Reserve the slot now (claims it + drives attach progress), then grab the
          // miner after the maneuver (RCS drains while waiting-at-asteroid).
          freeSlot.payload = { kind: 'reserved', forKind: 'auto-miner', targetId: miner.id }
          this.shipAttachManeuver.set(waitingShip.id, this.time.now)
          this.time.delayedCall(HAULER_ATTACH_MANEUVER_MS, () => {
            this.shipAttachManeuver.delete(waitingShip.id)
            if (waitingShip.shipState !== 'waiting-at-asteroid' || miner.state !== 'standby-beaconing') {
              this.releaseReservationFor(waitingShip, miner.id)
              return
            }
            if (!this.resolveReservation(waitingShip, miner.id, { kind: 'auto-miner', minerId: miner.id })) {
              this.departShipForBase(waitingShip)
              return
            }
            miner.ejectActiveNet() // bring home the partial net too
            this.beginCollecting(waitingShip, miner, () => this.performAtAsteroidRecovery(waitingShip, miner))
          })
        } else {
          this.departShipForBase(waitingShip)
        }
      } else if (miner.state === 'mining' || miner.state === 'ejecting-net') {
        const fullNets = miner.tetheredNetIds.filter(id => this.cargoNetMap.get(id)?.state === 'full-tethered')
        // WI 789: the miner keeps producing, so after collecting, loiter here to fill the remaining
        // slot(s) rather than departing after the first net (unless now full or fuel-marginal).
        if (fullNets.length > 0) this.beginCollecting(waitingShip, miner, () => this.collectFromProducingMinerComplete(waitingShip))
      }
    }

    this.positionCarriedMiners()
    this.drawMinerRig()
    this.drawTethers()

    // WI 745: expire any deploy-choreography transient past its duration, so a ship whose asteroid
    // vanished mid-sequence (never reaching the auto-clear in the orbit branch) can't stay flagged
    // — and blocked from return/collect — forever.
    for (const [id, seq] of this.shipDeploySeq) {
      if (this.time.now - seq.start >= DEPLOY_SEQ_DURATION * 1000) this.shipDeploySeq.delete(id)
    }

    for (const ship of this.ships) {
      // WI 745: set when the deploy choreography is driving this ship's transform this frame, so
      // normal steering is skipped (the scripted offset owns the position/heading).
      let deployScripted = false
      // Keep ship target locked to orbiting asteroid
      if (ship.shipState === 'traveling-to-asteroid' && ship.asteroidTarget) {
        ship.target = { x: ship.asteroidTarget.x, y: ship.asteroidTarget.y }
      }
      // Orbit asteroid while parked
      if (
        ship.asteroidTarget &&
        this.asteroidMap.has(ship.asteroidTarget.id) && (
          ship.shipState === 'waiting-at-asteroid' ||
          ship.shipState === 'collecting-nets' ||
          ship.shipState === 'resupplying-miner' ||
          ship.shipState === 'scanning' ||
          ship.shipState === 'delivering-charge'
        )
      ) {
        const ast = ship.asteroidTarget
        if (ship.waitOrbitalAngle === null) {
          ship.waitOrbitalAngle = Math.atan2(ship.y - ast.y, ship.x - ast.x)
        }
        ship.waitOrbitalAngle += SHIP_PARK_ORBIT_RATE * dt
        const orbitX = ast.x + Math.cos(ship.waitOrbitalAngle) * SHIP_PARK_RADIUS
        const orbitY = ast.y + Math.sin(ship.waitOrbitalAngle) * SHIP_PARK_RADIUS
        const seq = this.shipDeploySeq.get(ship.id)
        if (seq !== undefined) {
          // WI 745: layer the scripted deploy delivery on the parked orbit point (feedback-free —
          // the base is the asteroid-relative orbit point, not ship.x). Skip normal steering while
          // scripted so nothing fights the transform.
          const t = deployTransform((this.time.now - seq.start) / 1000, seq.inward)
          ship.setPosition(orbitX + t.dx, orbitY + t.dy)
          ship.setHeadingDeg(t.headingDeg)
          deployScripted = true
          if (t.done) this.shipDeploySeq.delete(ship.id)
        } else {
          this.settlePin(ship, orbitX, orbitY, dt)
        }
      // Orbit free-orbiting miner while collecting its nets
      } else if (ship.minerTarget && ship.shipState === 'collecting-nets') {
        const m = ship.minerTarget
        if (ship.waitOrbitalAngle === null) {
          ship.waitOrbitalAngle = Math.atan2(ship.y - m.y, ship.x - m.x)
        }
        ship.waitOrbitalAngle += SHIP_PARK_ORBIT_RATE * dt
        this.settlePin(
          ship,
          m.x + Math.cos(ship.waitOrbitalAngle) * SHIP_PARK_RADIUS,
          m.y + Math.sin(ship.waitOrbitalAngle) * SHIP_PARK_RADIUS,
          dt,
        )
      }
      // Keep responding-to-beacon target locked to the moving miner/net it recovers
      if (ship.shipState === 'responding-to-beacon') {
        const minerId = this.shipMinerRecoveryTargets.get(ship.id)
        if (minerId) {
          const miner = this.autoMinerMap.get(minerId)
          if (miner) ship.target = { x: miner.x, y: miner.y }
        }
        const netId = this.shipNetRecoveryTargets.get(ship.id)
        if (netId) {
          const net = this.cargoNetMap.get(netId)
          if (net) ship.target = { x: net.x, y: net.y }
        }
      }
      // Fly-by looming and proximity slowdown apply only under thrust; a coasting or
      // parked hull cruises at multiplier 1 (no looming). (Review Finding C.)
      ship.speedMultiplier = ship.isThrusting() ? this.computeSpeedMultiplier(ship) : 1
      ship.setFlybyScale(flybyScale(ship.speedMultiplier, PROXIMITY_MIN_SPEED, SHIP_FLYBY_MAX_SCALE))
      if (!deployScripted) ship.updateSteering(dt) // WI 745: scripted deploy owns the transform
      ship.updateThrusters(dt)
      // Gradual dock refuel/recharge (WI 629); then push every frame so the selected
      // ship's fuel/RCS/battery meters animate smoothly (pushToStore no-ops if unselected).
      if (ship.shipState === 'unloading') this.refuelDockedShip(ship, dt)
      ship.pushToStore()
      // Drive attach-maneuver progress onto the reserved miner slot (per-slot fill).
      const maneuverStart = this.shipAttachManeuver.get(ship.id)
      if (maneuverStart !== undefined) {
        const prog = Math.min((this.time.now - maneuverStart) / HAULER_ATTACH_MANEUVER_MS, 1)
        const idx = ship.attachmentPoints.findIndex(
          ap => ap.payload?.kind === 'reserved' && ap.payload.forKind === 'auto-miner',
        )
        if (idx !== -1) ship.collectSlotProgress.set(idx, prog)
      }
      ship.drawSlotIndicators()
      // Detect arrival: steerTowardTarget transitioned to deploying-miner
      if (ship.shipState === 'deploying-miner') {
        this.performDeploy(ship)
      }
      // Scanner-hauler arrival: hold for the scan duration, then reveal composition.
      if (ship.shipState === 'scanning') {
        const start = this.shipScanStart.get(ship.id)
        if (start === undefined) this.shipScanStart.set(ship.id, this.time.now)
        else if (this.time.now - start >= SCAN_DURATION_MS) {
          this.shipScanStart.delete(ship.id)
          this.completeScan(ship)
        }
      }
      // WI 840: charge-hauler arrival — play the 745 delivery verb once, then detonate (or abort +
      // return the charge if the target is no longer fracturable). Idempotent via performChargeDelivery.
      if (ship.shipState === 'delivering-charge') {
        this.performChargeDelivery(ship)
      }
      // Detect arrival: steerTowardTarget transitioned to loading-miner.
      // Hold in this state for the attach maneuver (RCS drains via updateSteering)
      // before actually attaching the miner.
      if (ship.shipState === 'loading-miner' && !this.shipAttachManeuver.has(ship.id)) {
        this.shipAttachManeuver.set(ship.id, this.time.now)
        this.time.delayedCall(HAULER_ATTACH_MANEUVER_MS, () => {
          this.shipAttachManeuver.delete(ship.id)
          if (ship.shipState === 'loading-miner') this.handleLoadingMiner(ship)
        })
      }
      // Detect arrival: steerTowardTarget transitioned to entering-hangar
      if (ship.shipState === 'entering-hangar') {
        this.handleHangarEntry(ship)
      }
      // Detect arrival at base for station-miner fetch
      if (ship.shipState === 'fetching-station-miner') {
        const dBase = Phaser.Math.Distance.Between(ship.x, ship.y, this.base.x, this.base.y)
        if (dBase < PROXIMITY_BASE_RADIUS) {
          this.handleFetchStationMinerArrival(ship)
        }
      }
    }

    // WI 845: keep the focused camera pinned to its subject. All entity positions are final by here,
    // so we centre on the subject's live position (hard lock in steady state) after a brief acquisition
    // glide — no trailing offset as the subject orbits, at any speed.
    if (this.followCam && this.followTarget) {
      const step = stepFollowCamera(
        this.followState,
        this.followCenter,
        { x: this.followTarget.x, y: this.followTarget.y },
        delta,
      )
      this.followState = step.state
      this.followCenter = step.center
      cam.centerOn(step.center.x, step.center.y)
    }

    let idle = 0, active = 0, returning = 0, coasting = 0
    for (const ship of this.ships) {
      const s = ship.shipState
      if (s === 'coasting') coasting++
      else if (s === 'idle' || s === 'moving') idle++
      else if (s === 'traveling-to-base' || s === 'unloading' || s === 'in-hangar' || s === 'traveling-to-hangar' || s === 'fetching-station-miner') returning++
      else active++
    }
    fleetSummary.set({ idle, active, returning, coasting })

    let mining = 0, netStarved = 0, beaconing = 0, dark = 0, stuck = 0
    for (const miner of this.autoMiners) {
      if (miner.state === 'mining' || miner.state === 'ejecting-net') mining++
      else if (miner.state === 'net-starved') netStarved++
      else if (miner.state === 'standby-beaconing') beaconing++
      else if (miner.state === 'dark') dark++
      else if (miner.state === 'stuck') stuck++
    }
    autoMinerSummary.set({ mining, netStarved, beaconing, dark, stuck })

    // Compute miner availability vs designation demand
    const idleShipIds = new Set(this.ships.filter(s => s.shipState === 'idle').map(s => s.id))
    let carried = 0
    for (const miner of this.autoMiners) {
      if (miner.state !== 'in-transit') continue
      const onIdleShip = this.ships.some(
        s => idleShipIds.has(s.id) &&
             s.attachmentPoints.some(ap => ap.payload?.kind === 'auto-miner' && ap.payload.minerId === miner.id),
      )
      if (onIdleShip) carried++
    }
    const stored = this.base.stationMinerIds.length
    const available = carried + stored
    const demanded = this.designations.filter(d => d.kind === 'mine' && (d.status === 'queued' || d.status === 'claimed')).length
    minerAvailability.set({ available, demanded, shortage: available < demanded })

    if (this.selectedShip && this.selectionRing) {
      this.drawSelectionRing()
    }

    this.drawMinimap()
    this.updateDebugOverlay()
  }
}
