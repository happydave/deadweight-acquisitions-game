import Phaser from 'phaser'
import { nanoid } from 'nanoid'
import { selectedAutoMiner } from '../state/autoMinerStore'
import type { ResourceType } from '../world/worldConfig'
import type { Composition } from '../world/composition'
import type { Asteroid } from './Asteroid'
import { CargoNet } from './CargoNet'
import { DEFAULT_OWNER } from '../state/fleet'
import {
  MINER_BATTERY_MAX,
  CONDITION_GRACE_THRESHOLD,
  CONDITION_CAP_THRESHOLD,
  DEPTH_MINER_BODY,
} from '../state/entityConstants'

export type AutoMinerState =
  | 'in-transit'
  | 'deploying'
  | 'attaching'
  | 'mining'
  | 'ejecting-net'
  | 'net-starved'
  | 'standby-beaconing'
  | 'stuck'
  | 'drifting'
  | 'dark'
  | 'station-stored'
  | 'station-repair'

export const MINER_RATE = 5               // resource units per second
export const NET_CAPACITY = 50            // resource units per net
export const MINER_INITIAL_NETS = 3       // spare nets transferred on deploy (+ 1 active = 4 total)
export const MINER_DEPLOY_DURATION_MS = 2000
export const MINER_DEPLOY_PROXIMITY = 80  // world units; Hauler arrival threshold
export const RESUPPLY_DURATION_MS = 1500
export const BEACON_INTERVAL_MS = 3000
export const ATTACH_FAILURE_PROB = 0.25
export const ATTACH_MAX_RETRIES = 3
export const ATTACH_DRIFT_DURATION_MS = 800
export const ATTACH_RETRY_DELAY_MS = 1800
// After a miner exhausts its attach retries at an asteroid, that asteroid is
// considered undeployable for this window so the deploy loop does not immediately
// re-target it (avoids redeploy thrash). It becomes retryable once the window passes.
export const ATTACH_COOLDOWN_MS = 30000
export const AUTOMINER_PURCHASE_COST = 300
export const STATION_MINER_SLOT_CAP = 6
export const MINER_TEXTURE_KEY = 'autominer'
// WI 808: the final spider-miner body/head is the asset-harness atlas (WI 813), loaded in
// BootScene as texture 'dwa_miner' with a single frame 'autominer'. When that atlas is
// present the entity uses it and is scaled down to MINER_DISPLAY_SIZE; otherwise it falls
// back to the procedural generateAutoMinerTexture body (tests, or an asset-load failure).
export const MINER_ATLAS_KEY = 'dwa_miner'
export const MINER_ATLAS_FRAME = 'autominer'
// Target displayed height (px) for the 256x256 atlas sprite. The rig (world/minerRig) is
// unchanged: legs root at MINER_BODY_RADIUS (5.5) and reach 19.5, and the sprite's socket
// ring sits at its frame edge. At ~16 px the socket ring lands just outside the leg roots,
// so the procedural legs read as socket-mounted and extend past the hull. Sole visual knob;
// sensible range ~11 (legs root exactly at sockets) to ~22 (old procedural footprint).
export const MINER_DISPLAY_SIZE = 16

export const CONDITION_DEGRADE_PER_FAIL = 0.1
export const CONDITION_MAX_PENALTY = 0.5
export const CATASTROPHIC_FAIL_PROB = 0.2
export const MINER_REPAIR_DURATION_MS = 5000

export const MINER_BATTERY_DRAIN_MINING = 2
// The miner battery maximum and condition thresholds live in state/entityConstants (Phaser-free
// — WI 774/807); re-exported here so existing importers of these names are unchanged.
export { MINER_BATTERY_MAX, CONDITION_GRACE_THRESHOLD, CONDITION_CAP_THRESHOLD }
export const MINER_BATTERY_DRAIN_BEACONING = 0.05
// Battery fraction at which a mining miner starts beaconing for recovery while
// still working, and the lower fraction at which it stops mining to preserve
// reserve battery for the beacon.
export const LOW_BATTERY_BEACON_FRAC = 0.2
export const LOW_BATTERY_STOP_FRAC = 0.1

// Why a miner is advertising for recovery, so the fleet/HUD can distinguish a
// "come collect, asteroid done" beacon from a "rescue me, battery dying" one.
export type BeaconReason = 'depleted' | 'low-battery' | 'stuck' | null

export function conditionPenaltyFraction(condition: number): number {
  if (condition >= CONDITION_GRACE_THRESHOLD) return 0
  if (condition < CONDITION_CAP_THRESHOLD) return 1
  return (CONDITION_GRACE_THRESHOLD - condition) / (CONDITION_GRACE_THRESHOLD - CONDITION_CAP_THRESHOLD)
}

// WI 801 stage 1 (WI 804): the AutoMiner reads as a spider/octopus miner — a central
// drill/crusher head ringed by leg-root nubs — instead of the old diamond. Stage 1 is a
// static, drop-in single-Image silhouette; the articulated legs (WI 805), state poses
// (WI 806), and shedding (WI 807) build on this body, and final art comes from the
// asset-harness pass (WI 808). The silhouette is radially symmetric so it does not appear to
// face the wrong way before per-state facing/grip exists (the sprite is not rotated yet).
export function generateAutoMinerTexture(scene: Phaser.Scene): void {
  if (scene.textures.exists(MINER_TEXTURE_KEY)) return
  const w = 22
  const h = 22
  const cx = w / 2
  const cy = h / 2
  const bodyColor = 0x3a5570
  const legColor = 0x2f4560
  const brightColor = 0x88ccee
  const outlineColor = 0xaaddee
  const gfx = scene.make.graphics({ x: 0, y: 0 })

  // Eight tapered leg-root nubs radiating on all sides (full articulated legs = WI 805).
  const legCount = 8
  const legInner = 3
  const legOuter = 10
  const legHalfWidth = 1.5
  gfx.fillStyle(legColor, 1)
  for (let i = 0; i < legCount; i++) {
    const a = (i / legCount) * Math.PI * 2
    const px = -Math.sin(a)
    const py = Math.cos(a)
    const rootX = cx + Math.cos(a) * legInner
    const rootY = cy + Math.sin(a) * legInner
    const tipX = cx + Math.cos(a) * legOuter
    const tipY = cy + Math.sin(a) * legOuter
    gfx.fillTriangle(
      rootX + px * legHalfWidth,
      rootY + py * legHalfWidth,
      rootX - px * legHalfWidth,
      rootY - py * legHalfWidth,
      tipX,
      tipY,
    )
  }

  // Hexagonal body hub.
  const bodyR = 5.5
  const hex: { x: number; y: number }[] = []
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2
    hex.push({ x: cx + Math.cos(a) * bodyR, y: cy + Math.sin(a) * bodyR })
  }
  gfx.fillStyle(bodyColor, 1)
  gfx.fillPoints(hex, true)
  gfx.lineStyle(1, outlineColor, 0.9)
  gfx.strokePoints(hex, true)

  // Central drill/crusher head: bright core with a small highlight.
  gfx.fillStyle(brightColor, 0.95)
  gfx.fillCircle(cx, cy, 3)
  gfx.lineStyle(1, outlineColor, 0.9)
  gfx.strokeCircle(cx, cy, 3)
  gfx.fillStyle(0xcce0f0, 0.9)
  gfx.fillCircle(cx - 0.8, cy - 0.8, 1)

  gfx.generateTexture(MINER_TEXTURE_KEY, w, h)
  gfx.destroy()
}

export class AutoMiner extends Phaser.GameObjects.Image {
  readonly id: string
  owner: string = DEFAULT_OWNER // Fleet ownership (WI 754); single-player default until MP
  state: AutoMinerState
  condition: number
  asteroidId: string | null
  spareNetCount: number
  activeNetFill: number
  activeResourceType: ResourceType | null = null // dominant of the in-progress active net
  activeComposition: Composition | null = null   // ore composition of the in-progress active net
  tetheredNetIds: string[]
  readonly technologyLevel: number
  isSelected: boolean
  freeOrbitalRadius: number | null = null
  freeOrbitalAngle: number | null = null
  // Surface direction (radians from asteroid centre) this miner attached on; null = not attached
  // / legacy save → drawn straight up (the pre-WI-787 "top" placement). See world/minerAttach.
  attachAngle: number | null = null
  battery: number
  beaconReason: BeaconReason = null
  private beaconTimer: Phaser.Time.TimerEvent | null = null

  constructor(scene: Phaser.Scene, id?: string) {
    const useAtlas = scene.textures.exists(MINER_ATLAS_KEY)
    super(
      scene, 0, 0,
      useAtlas ? MINER_ATLAS_KEY : MINER_TEXTURE_KEY,
      useAtlas ? MINER_ATLAS_FRAME : undefined,
    )
    this.id = id ?? nanoid()
    this.state = 'in-transit'
    this.condition = 1.0
    this.asteroidId = null
    this.spareNetCount = 0
    this.activeNetFill = 0
    this.tetheredNetIds = []
    this.technologyLevel = 1
    this.battery = MINER_BATTERY_MAX
    this.isSelected = false

    scene.add.existing(this)
    this.setOrigin(0.5, 0.5)
    // WI 819: body sits above its front legs (and asteroids) so a gripping miner rests on the rock.
    this.setDepth(DEPTH_MINER_BODY)
    // Scale the large atlas sprite down to the gameplay footprint (procedural fallback is
    // already the right size). Guard against a zero-height frame so scale never becomes NaN.
    if (useAtlas && this.height > 0) {
      this.setScale(MINER_DISPLAY_SIZE / this.height)
    }
    this.setInteractive()
    this.setVisible(false)
  }

  updateMining(dt: number, asteroid: Asteroid): void {
    if (this.state !== 'mining') return

    this.battery = Math.max(0, this.battery - MINER_BATTERY_DRAIN_MINING * dt)
    if (this.battery <= 0) {
      this.stopBeacon()
      this.state = 'dark'
      this.pushToStore()
      return
    }

    const batteryFrac = this.battery / MINER_BATTERY_MAX
    // Very low: stop mining and beacon for recovery on the reserve battery.
    if (batteryFrac <= LOW_BATTERY_STOP_FRAC) {
      this.state = 'standby-beaconing'
      this.beaconReason = 'low-battery'
      this.startBeacon()
      this.pushToStore()
      return
    }
    // Low: start advertising for recovery but keep mining for now.
    if (batteryFrac <= LOW_BATTERY_BEACON_FRAC && this.beaconReason !== 'low-battery') {
      this.beaconReason = 'low-battery'
      this.startBeacon()
    }

    const effectiveRate = MINER_RATE * (1 - CONDITION_MAX_PENALTY * conditionPenaltyFraction(this.condition))
    const extracted = Math.min(effectiveRate * dt, asteroid.currentQuantity)
    asteroid.currentQuantity -= extracted
    this.activeNetFill += extracted
    this.activeResourceType = asteroid.resourceType
    this.activeComposition = asteroid.composition
    asteroid.pushToStore()

    if (asteroid.currentQuantity <= 0) {
      this.state = 'standby-beaconing'
      this.beaconReason = 'depleted'
      this.startBeacon()
      this.pushToStore()
      return
    }

    if (this.activeNetFill >= NET_CAPACITY) {
      this.ejectNet(asteroid.composition)
    }
  }

  private ejectNet(composition: Composition): void {
    this.state = 'ejecting-net'

    const net = new CargoNet(this.scene, composition, this.activeNetFill, this.asteroidId)
    net.setPosition(this.x + 10, this.y - 10)
    this.tetheredNetIds = [...this.tetheredNetIds, net.id]
    this.activeNetFill = 0

    this.emit('net-ejected', net)
    this.playEjectEffect()

    if (this.spareNetCount > 0) {
      this.spareNetCount--
      this.state = 'mining'
    } else {
      this.state = 'net-starved'
    }

    this.pushToStore()
  }

  /**
   * Ejects the partial (not-yet-full) active net for transport when the miner is
   * recovered, so its accumulated resources are not stranded. Creates a
   * full-tethered CargoNet the recovery flow then collects (or orphans, never
   * loses). No-op if there is no fill or the resource type is unknown.
   */
  ejectActiveNet(): void {
    if (this.activeNetFill <= 0 || this.activeComposition === null) return
    const net = new CargoNet(this.scene, this.activeComposition, this.activeNetFill, this.asteroidId)
    net.setPosition(this.x + 10, this.y - 10)
    this.tetheredNetIds = [...this.tetheredNetIds, net.id]
    this.activeNetFill = 0
    this.emit('net-ejected', net)
    this.pushToStore()
  }

  private playEjectEffect(): void {
    const dot = this.scene.add.circle(this.x, this.y, 3, 0xffcc44, 1)
    this.scene.tweens.add({
      targets: dot,
      x: this.x + 15,
      y: this.y - 15,
      alpha: 0,
      duration: 500,
      ease: 'Power1',
      onComplete: () => dot.destroy(),
    })
  }

  startBeacon(): void {
    if (this.beaconTimer) return
    this.beaconTimer = this.scene.time.addEvent({
      delay: BEACON_INTERVAL_MS,
      callback: this.emitPing,
      callbackScope: this,
      loop: true,
    })
    this.emitPing()
  }

  stopBeacon(): void {
    if (this.beaconTimer) {
      this.beaconTimer.remove()
      this.beaconTimer = null
    }
  }

  private emitPing(): void {
    const ring = this.scene.add.graphics()
    const ping = { radius: 0, alpha: 0.9 }
    this.scene.tweens.add({
      targets: ping,
      radius: 24,
      alpha: 0,
      duration: 800,
      ease: 'Power1',
      onUpdate: () => {
        ring.clear()
        ring.lineStyle(1.5, 0xffaa44, ping.alpha)
        ring.strokeCircle(this.x, this.y, ping.radius)
      },
      onComplete: () => ring.destroy(),
    })
    this.emit('beacon-emitted', { id: this.id, x: this.x, y: this.y })
  }

  select(): void {
    this.isSelected = true
    this.pushToStore()
  }

  deselect(): void {
    this.isSelected = false
    selectedAutoMiner.set(null)
  }

  pushToStore(): void {
    if (!this.isSelected) return
    selectedAutoMiner.set({
      id: this.id,
      state: this.state,
      condition: this.condition,
      asteroidId: this.asteroidId,
      activeNetFill: this.activeNetFill,
      spareNetCount: this.spareNetCount,
      tetheredNetCount: this.tetheredNetIds.length,
      battery: this.battery,
      beaconReason: this.beaconReason,
    })
  }

  destroy(fromScene?: boolean): void {
    this.stopBeacon()
    if (this.isSelected) selectedAutoMiner.set(null)
    super.destroy(fromScene)
  }
}
