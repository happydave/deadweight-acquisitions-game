// Dispatcher core (WI 755, pure) — the first-class owner of a single, idempotently-keyed
// task list that replaces autoDispatch's four bespoke per-source loops. It generates the OPEN
// work items (tasks) from a plain world-state snapshot (the reconcile sweep), accepts event
// intake (notify), dedups by (owner, kind, target), and exposes the open tasks in the current
// source-priority order. Selection + execution stay in the scene this pass (parity-first,
// WI 622 decomposition item 2); the value/cost selector moves in at WI 756. Pure and
// Phaser-free so it is unit-testable — the scene assembles the snapshot from its entities.
//
// Also re-exports the dispatch-policy helpers so the Dispatcher module is their single owner
// (WI 755 AC 4); the pure logic is unchanged (still defined in simLogic).
export { chooseDock, planNetCollection, shouldReleaseWaitingHauler, designationsToRevert } from './simLogic'

export type TaskKind = 'mine' | 'scan' | 'fracture' | 'recover' | 'collect-net'

/** A unit of open dispatch work, keyed by (owner, kind, target) for idempotent dedup. */
export interface Task {
  readonly key: string
  readonly kind: TaskKind
  readonly owner: string
  /** asteroidId (mine/scan, and asteroid-based recover), or minerId / netId. */
  readonly targetId: string
}

export function taskKey(owner: string, kind: TaskKind, targetId: string): string {
  return `${owner}|${kind}|${targetId}`
}

function makeTask(owner: string, kind: TaskKind, targetId: string): Task {
  return { key: taskKey(owner, kind, targetId), kind, owner, targetId }
}

// --- Snapshot inputs (plain data the scene assembles each tick) ---

/** A queued mine designation and the conditions that gate dispatching it. */
export interface MineDesignationInput {
  readonly asteroidId: string
  readonly owner: string
  readonly asteroidExists: boolean
  readonly onCooldown: boolean
  readonly served: boolean // a mining ship already en route / pending-fetch for this asteroid
  /** WI 838: a miner's legs can wrap this rock (radius ≤ MAX_GRIPPABLE_ASTEROID_RADIUS). An
   *  ungrippable (large) asteroid raises no mine task — it needs fracturing first (WI 840/841). */
  readonly grippable: boolean
}

/** A queued fracture designation and its gating conditions (WI 840). A fracture task is raised for
 *  an existing, **ungrippable** asteroid (the dual of the mine gate — WI 838) that no charge-hauler
 *  is already delivering to. Charge availability is a capability concern (a task with no available
 *  charge simply attracts no capable hauler and stays open), not a reconcile gate. */
export interface FractureDesignationInput {
  readonly asteroidId: string
  readonly owner: string
  readonly asteroidExists: boolean
  readonly ungrippable: boolean
  readonly served: boolean // a charge-carrying hauler already en route to this asteroid
}

/** A queued scan designation and its gating conditions. */
export interface ScanDesignationInput {
  readonly asteroidId: string
  readonly owner: string
  readonly asteroidExists: boolean
  readonly scanned: boolean
  readonly served: boolean // a scan ship already en route to this asteroid
}

/** A miner and the conditions that make it a recovery target. */
export interface MinerInput {
  readonly id: string
  readonly owner: string
  readonly asteroidId: string | null
  readonly asteroidExists: boolean
  /** Free-orbiting miner that is beaconing for pickup (recover to the miner's position). */
  readonly freeOrbitBeaconing: boolean
  /** Asteroid-based miner that needs a hauler sent to its asteroid (beacon / net-starved /
   *  mining-or-ejecting with a full net). */
  readonly actionableAtAsteroid: boolean
  readonly shipEnRouteToAsteroid: boolean
  readonly beingRecovered: boolean
}

/** An orphaned net and its gating conditions. */
export interface NetInput {
  readonly id: string
  readonly owner: string
  readonly collectable: boolean // designated + free-orbit + full-tethered
  readonly beingCollected: boolean
}

export interface DispatchSnapshot {
  readonly mineDesignations: readonly MineDesignationInput[]
  readonly scanDesignations: readonly ScanDesignationInput[]
  readonly fractureDesignations: readonly FractureDesignationInput[]
  readonly miners: readonly MinerInput[]
  readonly nets: readonly NetInput[]
}

/**
 * Owns the open-task list. `reconcile` rebuilds it from world state (the sweep, authoritative);
 * `notify` upserts a single task (event intake); both converge because they key identically, so
 * the two paths never duplicate. `openTasks` returns the open work in the source-priority order
 * the legacy autoDispatch used (mine → scan → recover → collect-net), which the scene executes
 * one pass at a time via its existing per-kind helpers (parity).
 */
export class Dispatcher {
  private tasks = new Map<string, Task>()

  /** Rebuild the open-task set from a world snapshot. Authoritative (covers loads / dropped
   *  events / retired targets). Insertion order encodes source priority + within-source order. */
  reconcile(snap: DispatchSnapshot): void {
    const next = new Map<string, Task>()
    const add = (t: Task): void => { next.set(t.key, t) }

    for (const d of snap.mineDesignations) {
      if (d.asteroidExists && !d.onCooldown && !d.served && d.grippable) add(makeTask(d.owner, 'mine', d.asteroidId))
    }
    for (const d of snap.scanDesignations) {
      if (d.asteroidExists && !d.scanned && !d.served) add(makeTask(d.owner, 'scan', d.asteroidId))
    }
    for (const d of snap.fractureDesignations) {
      if (d.asteroidExists && d.ungrippable && !d.served) add(makeTask(d.owner, 'fracture', d.asteroidId))
    }
    for (const m of snap.miners) {
      if (m.freeOrbitBeaconing) {
        if (!m.beingRecovered) add(makeTask(m.owner, 'recover', m.id))
      } else if (m.asteroidId !== null && m.asteroidExists && m.actionableAtAsteroid && !m.shipEnRouteToAsteroid) {
        add(makeTask(m.owner, 'recover', m.asteroidId)) // dedups multiple miners on one asteroid
      }
    }
    for (const n of snap.nets) {
      if (n.collectable && !n.beingCollected) add(makeTask(n.owner, 'collect-net', n.id))
    }

    this.tasks = next
  }

  /** Event-intake upsert of a single task by key (hot path; the sweep is the safety net). */
  notify(owner: string, kind: TaskKind, targetId: string): void {
    const t = makeTask(owner, kind, targetId)
    this.tasks.set(t.key, t)
  }

  /** Drop a task by key (e.g. a designation cancelled) — intake's negative edge. */
  cancel(owner: string, kind: TaskKind, targetId: string): void {
    this.tasks.delete(taskKey(owner, kind, targetId))
  }

  /** Open tasks in source-priority order (mine → scan → fracture → recover → collect-net). Order is
   *  only a deterministic tiebreak — the value matcher (assignByValue) re-sorts by net priority. */
  openTasks(): Task[] {
    return [...this.tasks.values()]
  }

  get taskCount(): number { return this.tasks.size }
}
