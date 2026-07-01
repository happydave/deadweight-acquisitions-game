// Phaser-free entity capacity/limit constants (WI 774). These are the persisted "full tank /
// max capacity" values the save layer (`GameSaveService.migrate`) defaults missing fields to
// on older saves. They live here — not in the Phaser-based entity classes — so importing
// `GameSaveService` does not transitively pull Phaser, restoring the ARCHITECTURE line-17
// invariant ("no Phaser in the save layer") and making `migrate()` unit-testable headlessly.
// The entity classes re-export each constant, so every existing
// `import { HAULER_FUEL_MAX } from '../entities/Ship'` (and Base/AutoMiner equivalents) still
// resolves and the values are unchanged.

// Ship (hauler) tank/battery maxima — re-exported by entities/Ship.ts.
export const HAULER_FUEL_MAX = 300
export const HAULER_RCS_MAX = 100
export const HAULER_BATTERY_MAX = 100

// Base capacities — re-exported by entities/Base.ts.
export const BASE_STORAGE_CAPACITY = 2000
export const ORE_SILO_CAPACITY = 1500

// AutoMiner battery maximum — re-exported by entities/AutoMiner.ts.
export const MINER_BATTERY_MAX = 200
