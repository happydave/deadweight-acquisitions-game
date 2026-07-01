// Fleet registry (WI 754) — the authoritative, keyed set of an owner's ships and miners that
// the Dispatcher (WI 755+) operates over and the future fleet HUD reads from. Generic and
// Phaser-free so it is unit-testable; the scene parametrizes it with Ship / AutoMiner.
// Forward-compat for multiplayer (conceptually per-owner), with no netcode in scope.

/** The single-player owner constant, until multiplayer exists. Owners derive from this. */
export const DEFAULT_OWNER = 'player'

/** The minimum shape the Fleet needs from a registered entity. */
export interface FleetMember {
  readonly id: string
  readonly owner: string
}

/**
 * A keyed registry of ships and miners, filterable by owner. Entities register on
 * spawn/purchase/load and deregister on destruction; the registry never holds a destroyed
 * entity nor omits a live one. Pure data structure — no Phaser, no per-frame cost.
 */
export class Fleet<S extends FleetMember, M extends FleetMember> {
  private readonly ships = new Map<string, S>()
  private readonly miners = new Map<string, M>()

  registerShip(ship: S): void { this.ships.set(ship.id, ship) }
  deregisterShip(id: string): void { this.ships.delete(id) }
  registerMiner(miner: M): void { this.miners.set(miner.id, miner) }
  deregisterMiner(id: string): void { this.miners.delete(id) }

  getShip(id: string): S | undefined { return this.ships.get(id) }
  getMiner(id: string): M | undefined { return this.miners.get(id) }

  allShips(): S[] { return [...this.ships.values()] }
  allMiners(): M[] { return [...this.miners.values()] }

  /** Same-owner ships/miners — the candidate set assignment (WI 756) will filter over. */
  shipsOf(owner: string): S[] { return this.allShips().filter(s => s.owner === owner) }
  minersOf(owner: string): M[] { return this.allMiners().filter(m => m.owner === owner) }

  get shipCount(): number { return this.ships.size }
  get minerCount(): number { return this.miners.size }
}

/**
 * Save-migration helper (WI 754, v29 → v30): default `owner` on a persisted ship/miner
 * record, preserving any owner already present. Lives here (Phaser-free) so the migration
 * transform is unit-testable in isolation — `GameSaveService.migrate` is Phaser-coupled via
 * its entity-constant imports and cannot be loaded in the headless test env.
 */
export function withOwnerDefault<T extends Record<string, unknown>>(entity: T): T & { owner: string } {
  return { ...entity, owner: (entity as { owner?: string }).owner ?? DEFAULT_OWNER }
}
