import { describe, it, expect } from 'vitest'
import { migrate } from './GameSaveService'
import type { SaveState } from '../state/gameState'
import { DEFAULT_OWNER } from '../state/fleet'
import {
  HAULER_FUEL_MAX,
  HAULER_RCS_MAX,
  HAULER_BATTERY_MAX,
  BASE_STORAGE_CAPACITY,
  MINER_BATTERY_MAX,
} from '../state/entityConstants'

// This suite exists because WI 774 decoupled the save layer from Phaser: importing `migrate`
// no longer pulls a Phaser module, so it loads in the headless vitest env. If a future edit
// re-introduces a Phaser dependency into the save layer, this file fails at load — the
// regression guard for the ARCHITECTURE line-17 invariant.

// Migrations only read the fields each case touches (defaulting the rest), so minimal
// fixtures cast to SaveState exercise the chain.
const v29Save = (): SaveState =>
  ({
    schemaVersion: 29,
    ships: [{ id: 's1', name: 'Hauler-01' }, { id: 's2', name: 'Hauler-02' }],
    autoMiners: [{ id: 'm1' }],
  }) as unknown as SaveState

describe('GameSaveService.migrate — owner migration (WI 754, v29 → v30)', () => {
  it('adds owner=<default> to every ship and miner and upgrades to the current version', () => {
    const out = migrate(v29Save())
    expect(out).not.toBeNull()
    expect(out!.schemaVersion).toBe(32)
    for (const s of out!.ships) expect((s as { owner: string }).owner).toBe(DEFAULT_OWNER)
    for (const m of out!.autoMiners) expect((m as { owner: string }).owner).toBe(DEFAULT_OWNER)
  })

  it('preserves an owner already present', () => {
    const save = v29Save()
    ;(save.ships[0] as { owner?: string }).owner = 'rival'
    const out = migrate(save)
    expect((out!.ships[0] as { owner: string }).owner).toBe('rival')
    expect((out!.ships[1] as { owner: string }).owner).toBe(DEFAULT_OWNER)
  })

  it('passes an already-current save through unchanged', () => {
    const out = migrate({ ...v29Save(), schemaVersion: 32 } as unknown as SaveState)
    expect(out!.schemaVersion).toBe(32)
  })

  it('discards an unrecognized (newer) schema version', () => {
    expect(migrate({ ...v29Save(), schemaVersion: 999 } as unknown as SaveState)).toBeNull()
  })
})

describe('GameSaveService.migrate — attachAngle default (WI 787, v30 → v31)', () => {
  it('adds attachAngle=null to every miner and bumps to v31', () => {
    const out = migrate({ ...v29Save(), schemaVersion: 30 } as unknown as SaveState)
    expect(out).not.toBeNull()
    expect(out!.schemaVersion).toBe(32)
    for (const m of out!.autoMiners) expect((m as { attachAngle: number | null }).attachAngle).toBeNull()
  })

  it('preserves an attachAngle already present', () => {
    const save = { ...v29Save(), schemaVersion: 30 } as unknown as SaveState
    ;(save.autoMiners[0] as { attachAngle?: number | null }).attachAngle = 1.23
    const out = migrate(save)
    expect((out!.autoMiners[0] as { attachAngle: number | null }).attachAngle).toBe(1.23)
  })
})

describe('GameSaveService.migrate — explosive charge (WI 839, v31 → v32)', () => {
  it('adds base.chargeCount=0 to a v31 save and bumps to v32', () => {
    const out = migrate({ ...v29Save(), schemaVersion: 31, base: {} } as unknown as SaveState)
    expect(out).not.toBeNull()
    expect(out!.schemaVersion).toBe(32)
    expect((out!.base as { chargeCount: number }).chargeCount).toBe(0)
  })

  it('preserves an existing chargeCount', () => {
    const save = { ...v29Save(), schemaVersion: 31, base: { chargeCount: 3 } } as unknown as SaveState
    const out = migrate(save)
    expect((out!.base as { chargeCount: number }).chargeCount).toBe(3)
  })

  it('round-trips a charge attachment payload carried by a hauler (haulable + persistent)', () => {
    const save = {
      ...v29Save(),
      schemaVersion: 31,
      base: {},
      ships: [{ id: 's1', name: 'Hauler-01', attachmentPoints: [
        { id: 'ap1', size: 'small', payload: { kind: 'charge' } },
      ] }],
    } as unknown as SaveState
    const out = migrate(save)
    const ap = (out!.ships[0] as { attachmentPoints: Array<{ payload: { kind: string } | null }> }).attachmentPoints[0]
    expect(ap.payload).toEqual({ kind: 'charge' })
  })
})

describe('GameSaveService.migrate — station miner slot count preserved (WI 846)', () => {
  // WI 846 raises the *new-game* starting slot count 0 → 1 (Base ctor + gameState template), but must
  // NOT retroactively grant a slot to existing saves. The migration/load layer is unchanged, so a
  // save's persisted count survives migrate untouched, and a legacy pre-v15 save still defaults to 0.
  it('preserves an existing base.stationMinerSlotCount through migration', () => {
    const save = {
      ...v29Save(),
      schemaVersion: 31,
      base: { stationMinerSlotCount: 4, stationMinerIds: [], chargeCount: 0 },
    } as unknown as SaveState
    const out = migrate(save)
    expect((out!.base as { stationMinerSlotCount: number }).stationMinerSlotCount).toBe(4)
  })

  it('defaults a legacy pre-v15 save to 0 slots (no retroactive grant)', () => {
    const v14 = {
      schemaVersion: 14,
      worldSeed: 0,
      gameClock: 0,
      base: {},
      asteroids: [],
      ships: [],
      autoMiners: [],
      cargoNets: [],
      designations: [],
    } as unknown as SaveState
    const out = migrate(v14)
    expect(out).not.toBeNull()
    expect((out!.base as { stationMinerSlotCount: number }).stationMinerSlotCount).toBe(0)
  })
})

describe('GameSaveService.migrate — multi-version upgrade defaults the moved constants (WI 774)', () => {
  it('upgrades a v18 save to the current version, defaulting fuel/battery/capacity from entityConstants', () => {
    const v18 = {
      schemaVersion: 18,
      worldSeed: 0,
      gameClock: 0,
      base: {},
      asteroids: [],
      ships: [{ id: 's1', name: 'Hauler-01', x: 100, y: 0 }], // no fuel/rcs/battery/owner
      autoMiners: [{ id: 'm1' }], // no battery/owner
      cargoNets: [],
      designations: [],
    } as unknown as SaveState

    const out = migrate(v18)
    expect(out).not.toBeNull()
    expect(out!.schemaVersion).toBe(32)

    const ship = out!.ships[0] as { thrusterFuel: number; rcsFuel: number; battery: number; owner: string }
    expect(ship.thrusterFuel).toBe(HAULER_FUEL_MAX)
    expect(ship.rcsFuel).toBe(HAULER_RCS_MAX)
    expect(ship.battery).toBe(HAULER_BATTERY_MAX)
    expect(ship.owner).toBe(DEFAULT_OWNER)

    const miner = out!.autoMiners[0] as { battery: number; owner: string }
    expect(miner.battery).toBe(MINER_BATTERY_MAX)
    expect(miner.owner).toBe(DEFAULT_OWNER)

    expect((out!.base as { storageCapacity: number }).storageCapacity).toBe(BASE_STORAGE_CAPACITY)
  })
})
