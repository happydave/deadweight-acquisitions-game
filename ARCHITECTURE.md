## Version Context

- TypeScript: ^5 (strict mode)
- Phaser: ^3 (arcade physics)
- Svelte: ^5
- Vite: ^8 (build + dev server, polling mode)
- Vitest: ^3 (unit tests, node environment)
- nanoid: ID generation for all game entities

---

## Architectural Boundaries

```
Forbidden: /src/ui/ Svelte components holding references to Phaser objects — all data routes through Svelte writable stores
Forbidden: /src/scenes/dispatchLogic.ts importing from Phaser — pure functions with structural interfaces only
Forbidden: /src/services/GameSaveService.ts importing from Phaser — operates on plain SaveState objects only; save-default capacity constants come from the Phaser-free /src/state/entityConstants.ts (WI 774), and /src/services/GameSaveService.test.ts guards this by importing migrate() in the headless test env
Required:  all persistence routes through GameSaveService → localStorage (key: 'dwa-save')
Required:  all UI→game commands route through commandQueue writable store; drained each frame by SpaceScene.drainCommandQueue()
Required:  all entity→UI data routes through Svelte writable stores via each entity's pushToStore() method
Required:  save schema migrations use a fallthrough switch in GameSaveService.migrate() — every version must fall through to the next
```

---

## Component Index

- **Entry Point** `/src/main.ts`
  - Inputs: browser DOM, `#hud` element
  - Outputs: Phaser.Game instance (canvas), four mounted Svelte components (Hud, EntityPanel, BasePanel, HelpOverlay)
  - Creates Phaser.Game with scenes [BootScene, MainMenuScene, SpaceScene] and RESIZE scale mode; mounts Svelte UI overlay onto `#hud`
  - **Help overlay (WI 794):** `HelpOverlay.svelte` is an F1-toggled how-to-play modal driven by the
    `helpOpen` store. `SpaceScene`'s F1 handler flips the store; while open the sim is **frozen** —
    `update()` early-returns and the scene clock (`this.time.paused`, halting the autoDispatch timer
    and delayedCalls) and tweens are paused — and resumes cleanly on close. Input is not gated, so
    F1/✕ still close it; `shutdown()` forces it closed. A small "F1 Help" chip gives discoverability.

- **BootScene** `/src/scenes/BootScene.ts`
  - Inputs: preloads the generated asset-harness atlases — `dwa_ships`
    (frames `hauler`, `miner`), `dwa_station` (frames `hub`, `tank`, `habitat`,
    `solar`, `dock`), `dwa_asteroids` (frames `iron`, `ice`, `silicates`,
    `rare-metals`, `unknown`), `dwa_planet` (frames `planet-0`..`planet-7`),
    `dwa_miner` (frame `autominer` — the spider-miner body/head, WI 808/813), and
    `dwa_miner_leg` (frame `leg_segment` — the whole-leg sprite, WI 817/818). Their
    license is conditional (`ASSETS.md`).
  - Outputs: transitions to MainMenuScene

- **MainMenuScene** `/src/scenes/MainMenuScene.ts`
  - Inputs: `GameSaveService.hasSave()` (determines whether CONTINUE button appears)
  - Outputs: `GameSaveService.clear()` on NEW GAME; transitions to SpaceScene

- **SpaceScene** `/src/scenes/SpaceScene.ts` (~2580 lines — primary game orchestrator)
  - Inputs: commandQueue store (UI commands), keyboard/mouse/pointer events
  - Outputs: all Svelte writable stores; `GameSaveService.save()` every 10s and on `beforeunload`
  - Owns: entity lifecycle (spawn, update, destroy), camera, minimap, starfield, autoDispatch loop, save/load coordination
  - Key responsibilities: `create()` → load or generate world; `update(time, delta)` → per-frame state machine ticks; `autoDispatch()` → runs every `AUTO_DISPATCH_INTERVAL` (4s) via accumulator; `drainCommandQueue()` → translates UI commands to entity mutations; `buildSaveState()` / `loadFromSave()` → serialization boundary

- **dispatcher** `/src/scenes/dispatcher.ts` (pure/tested, WI 755)
  - The first-class **Dispatcher** owning a single, idempotently-keyed **task list** that
    replaces `autoDispatch`'s four bespoke per-source loops. `reconcile(snapshot)` rebuilds the
    open tasks from a plain world-state snapshot (the sweep, authoritative); `notify`/`cancel`
    are the event intake; both key by **(owner, kind, target)** so they converge and never
    duplicate. `openTasks()` returns the open work; `TaskKind = mine | scan | fracture | recover |
    collect-net`. (Ordering no longer decides execution — value net of cost does, see below.)
  - **Value-based assignment (WI 756):** the scene turns `openTasks()` into ship assignments via
    the pure `dispatchValue` layer, not source-priority nearest-idle. Execution still lands in the
    per-kind helpers (`executeMineTask`/`executeScanTask`/`executeRecoverTask`/
    `initiateCollectOrphanNet`), now handed the value-selected ship. Re-exports the dispatch-policy
    helpers (`chooseDock`, `planNetCollection`, `shouldReleaseWaitingHauler`,
    `designationsToRevert`) so it is their single owner.
  - Pure/Phaser-free (the scene assembles the snapshot); unit-tested in `dispatcher.test.ts`.

- **dispatchValue** `/src/scenes/dispatchValue.ts` (pure/tested, WI 756 + 757)
  - The value-based, cost-aware assignment policy. `taskValue({oreValue, riskUrgency,
    playerIntent})` combines ore/resource payoff + risk urgency + an additive player-intent
    **bonus** (never an override). `netPriority(value, eta)` = value minus a cost weight × the
    WI 751 cost-to-reach. `assignByValue(candidates)` greedily matches feasible,
    capability-matching candidates one-to-one, highest net priority first, with round-trip
    feasibility a **hard gate** (infeasible/non-finite dropped) — an open task with no feasible
    candidate is left unserved (legitimate economic abandonment). Helpers: `mineOreValue`
    (resource price × yield, optimistic for unscanned unknowns), `batteryRescueUrgency` (rises as
    a beaconing miner's battery falls). Calibration constants are playtest-tunable; tests fix the
    *relationships*. The scene supplies value inputs + an injected `planTrip` cost per (task,ship).
  - **Preemption margin (WI 757):** `preemptionMargin(errorBoundA, errorBoundB, cruiseSpeed)` is
    the value-unit amount a candidate task B must beat a committed ship's current task A by before
    it is reassigned. It **strictly exceeds the WI 751 estimator error bound** (the load-bearing
    anti-thrash constraint): the two legs' positional `errorBound`s are converted to value units
    through the cost model (extra seconds ≈ errorBound ÷ cruiseSpeed, × the cost weight) and a
    positive `HYSTERESIS_BASE` floor is added on top. The scene offers idle ships (no threshold)
    **and** preemptible committed ships (gated by this margin) as candidates; a preempted ship's
    old task is released and re-opens next reconcile. Unit-tested in `dispatchValue.test.ts`.

- **dispatchInvariants** `/src/scenes/dispatchInvariants.ts` (pure/tested, WI 759)
  - The dispatcher's guarantees as detect-only sweeps (mirrors `motionInvariants`: return a list
    of violation messages; no side effects). `checkNoUnnecessaryIdleness(stillIdleShipIds,
    openTasks[{key, feasibleShipIds}])` — a still-idle ship in an open same-owner task's feasible
    set means greedy assignment dropped a candidate (economic abandonment, an empty feasible set,
    is inert). `checkNoStranding(ships[{id, idle, awayFromBase, shouldReturn, returning}])` — an
    idle-away-from-base ship that should have returned (full/fuel-marginal) but didn't. The scene
    (`checkInvariants`, dev/F9, only right after an assignment pass) assembles the plain inputs
    (re-reconciling so "open" excludes just-dispatched tasks) and `warn`s each violation; it also
    records `lastNoFitTargets` (open tasks no same-owner ship can afford — the "no feasible
    candidate" surfacing) for the overlay. The headless policy sim (`dispatchSim.test.ts`)
    exercises the real `assignByValue`/`netPriority`/`preemptionMargin` over a multi-tick world
    (contention, no-thrash under estimate noise, preemption boundary). Unit-tested in
    `dispatchInvariants.test.ts`.

- **dispatchLogic** `/src/scenes/dispatchLogic.ts`
  - Pure slot-capability predicates over the structural `SlottedShip` shape: `shipHasFreeMediumSlot`,
    `shipHasFreeSmallSlot`, `shipCarriesScanner`. Used by the value-based dispatcher's capability
    check (`SpaceScene.shipCapabilityFor`) and other scene call sites.
  - The former nearest-idle *selectors* (`selectDispatchTarget` / `selectHaulerForDesignation` /
    `selectScanHauler` / `selectDeployTarget`) and their private helpers were removed in **WI 781**:
    the WI 756 value assignment (and designation-driven deployment) superseded them, leaving no
    production caller.
  - No Phaser dependency — structural `SlottedShip`; tested independently via Vitest.

- **simLogic** `/src/scenes/simLogic.ts`
  - Pure, Phaser-free simulation *decisions* extracted from SpaceScene (single
    source of truth, unit-tested in `simLogic.test.ts`)
  - Exports: `designationsToRevert` (fulfilled→queued when an asteroid has no
    miner), `chooseDock` (free owned dock else public overflow), `shouldRelease
    WaitingHauler`, `planNetCollection` (collect up to free slots, orphan the rest)
  - Takes plain data / predicate closures; the scene applies the returned decisions

- **Asteroid** `/src/entities/Asteroid.ts`
  - Renders the generated `dwa_asteroids` atlas frame for its `resourceType`
    (WI 585); falls back to the procedural `asteroid-<type>` circle. A
    `ASTEROID_TEXTURE_SIZE/max(w,h)` art factor folded into `baseScale` keeps the
    prior on-screen size, so depletion scaling and the fixed-radius company ring are
    unchanged.
  - **Scan-gating (WI 586):** a *large* (high-yield) asteroid is **unknown** until
    scanned — `isUnknown()` = `sizeCategory === 'large' && !scanned`. While unknown
    it renders the `unknown` atlas frame and the EntityPanel hides type/quantity/
    composition ("scan to assess"); `reveal()` (called from `completeScan`) sets
    `scanned` and flips to the resource frame. Small/medium asteroids are always
    known (their composition stays scan-gated as before). No save-schema change —
    `scanned` already persists. Manual mining of an unknown is allowed; auto-designate
    (company arrivals only) is unaffected.
  - Inputs: `AsteroidData` (from worldGenerator), per-frame orbital angle update from SpaceScene
  - Outputs: `selectedAsteroid` store (when selected); emits `'asteroid-selected'` event; `currentQuantity` consumed by AutoMiner
  - Maintains Keplerian orbit: `angle += ORBITAL_K / radius^1.5 * dt`
  - **Composition (Phase 5):** carries a `composition` (`world/composition.ts`, pure/tested: dominant resource 0.6–0.85 + weight-distributed traces, normalized) and a `scanned` flag. `resourceType` is retained as the **dominant** (= max-fraction), so texture/mining/net behaviour is unchanged; composition is latent until the ore pipeline (WI 541) consumes it and the scanner (WI 542) reveals it. Company asteroids skew high-value via `COMPANY_RESOURCE_WEIGHTS`.
  - **Scanner (Phase 5, WI 542):** the mining designation queue is reused via `kind: 'mine' | 'scan'`. A reusable scanner probe is a `{kind:'scanner'}` small-slot payload bought into station storage (`base.scannerCount`) — small so it does not compete with miners for medium slots. the dispatcher's scan task (executed by `executeScanTask` with the value-selected hauler, WI 756; `reconcileScanClaims` re-queues diverted haulers) sends a scanner-hauler (`Ship.isScanJob`) to a scan-designated asteroid; arrival branches to the `'scanning'` ship state; after `SCAN_DURATION_MS` the scene reveals + persists the asteroid's composition. Info-only — never gates mining; probe stays on the hauler (no detach/recovery).
  - **Explosive charge (Phase 8, WI 839):** a single-use `{kind:'charge'}` **small-slot** payload bought into station storage (`base.chargeCount`, `charge-purchase` price, a pure credit sink) via the BasePanel, exactly mirroring the scanner-probe item. WI 839 makes it buyable/storable/haulable/save-persistent.
  - **Fracture delivery (Phase 8, WI 840):** a `fracture` designation kind (dual of the WI 838 mine gate — offered only for **ungrippable** rocks; EntityPanel shows "Designate for Fracture") drives a deliver-charge dispatch task, mirroring the scanner flow: `shipCarriesCharge` capability (carry one or fetch from `chargeCount` into a free small slot), `FRACTURE_BASE_VALUE` in `dispatchValue`, `executeFractureTask` sends a charge-hauler (`Ship.isFractureJob`) that navigates (744) and on arrival enters `delivering-charge`, plays the WI 745 `shipDeploySeq` verb once, then `detonateFractureCharge` fires the `fractureAsteroid` detonation. The charge is consumed only on a successful detonation; every abort path routes through `returnChargeToStorage` (R1), and `reconcileFractureClaims` recovers a claim stranded by a save/reload (`isFractureJob` is not persisted; the charge sits in the slot). Fracture is non-preemptible (like scan). No save-schema bump — the `kind` union widens and serializes verbatim.
  - **Shatter-into-N (Phase 8, WI 841):** `fractureAsteroid` calls the pure, Phaser-free `world/fracture.ts` `fractureChildren(parent, worldSeed)`, removes the parent via the existing asteroid-removal lifecycle, spawns the children like `trySpawnCompanyAsteroid`, and plays a one-shot `PARTICLE_TEXTURE_KEY` detonation burst. `fractureChildren` is deterministic (RNG seeded from `worldSeed ^ hash(parent.id)`): it picks N ∈ [2, 4], conserves `round(currentQuantity × (1 − FRACTURE_DEBRIS_FRACTION))` split **exactly** across the children (base-1 + weighted round-robin surplus, every share ≥ 1), makes every child `medium` (grippable ⇒ R3 by construction), inherits composition/`resourceType`, marks them `scanned = true`, `isCompany = false`, and fans them across a small arc + jitter so positions never stack (R5). Children are ordinary `AsteroidData` (persist via the normal asteroid save path; no schema bump). Knobs (`FRACTURE_DEBRIS_FRACTION`, N cap, spawn spreads) feed WI 782. **⇒ the WI 746 loop closes: scan → gate (838) → charge (839) → deliver (840) → shatter (841) → mine.**

- **Ship** `/src/entities/Ship.ts` — `Phaser.GameObjects.Sprite` (orbital navigator; no
  physics body — WI 625)
  - **Motion (orbital, on-rails):** authoritative `orbitalRadius`/`orbitalAngle`
    (persisted, save v30; re-synced from `(x,y)` each frame so scene-parented states stay
    consistent). `updateSteering` dispatches per state: the five **tasked** transit states
    (`traveling-to-asteroid`/`-to-base`/`-to-hangar`, `responding-to-beacon`,
    `fetching-station-miner`) → `stepManeuver` (the WI 752 **burn-coast-burn phase machine**,
    below); manual `moving` → `steerTowardTarget` (the Phase 6 lead-intercept slew, kept
    unchanged by design); `coasting`/unkept-`idle` → `coastOnOrbit` (Keplerian drift, so an
    idle hull never freezes at a fixed point — WI 620 Finding 1); the non-transit maneuver
    states → RCS drain only (the scene positions the hull). Heading is derived from per-frame
    travel. An `underThrust` gate (true only during the departure/brake burns for a phased
    transfer) drives the exhaust plume and battery charge; the fly-by/slowdown gate
    (`isThrusting()`) stays on `inTransit()` for the whole trip. The scene's station-keep
    sets `stationKept` so near-base idlers park instead of coasting.
  - **Burn-coast-burn executor (WI 752):** a tasked transfer flies
    clearance (RCS) → departure burn (main) → coast (ballistic, no thruster) → flip (RCS) →
    brake burn (main) → terminal slew (RCS, the reused Phase 6 convergence guarantee),
    driven by the pure `world/maneuverExecutor`. `stepManeuver` lazily plans from current
    conditions (`beginManeuver`) — so a fresh order clears its body while an in-flight
    **re-plan on load** (`markManeuverResumed`, no schema bump) skips straight to coast —
    then advances one phase/frame (`advanceManeuver`), drawing **thruster only on the two
    burns and RCS on clearance/flip/terminal** (coast is free). The brake point is
    re-evaluated each frame vs. the target's current elements; `MIN_BRAKE_SPEED` + a
    distance-based terminal handoff guarantee no phase can freeze the hull. `maneuverDebug()`
    surfaces the phase + planned-vs-actual burn in the F9 overlay for the selected ship.
  - Inputs: per-frame `update(dt)` call from SpaceScene, state mutations from SpaceScene methods
  - Outputs: `selectedShip` store via `pushToStore()`; emits `'begin-unloading'`, `'unload-complete'` events
  - State machine: `idle` → `traveling-to-asteroid` → `deploying-miner` → `waiting-at-asteroid` → `collecting-nets` → `traveling-to-base` → `unloading` → `idle`; also `responding-to-beacon` → `loading-miner`; `resupplying-miner`
  - Key fields: `attachmentPoints: AttachmentPoint[]` (1 small net-store + 1 small empty + 2 medium empty by default), `collectSlotProgress`, fuel/power tanks (`thrusterFuel`, `rcsFuel`, `battery`, `chargeToggle` — **refilled gradually at a dock** by `SpaceScene.refuelDockedShip`, charged per-unit as they fill via `world/refuel.ts`, never an instant top-up — WI 629; the hauler holds the dock until topped), dock/hangar slot indices, and unload state (`unloadTimer` cargo bay; `attachUnloadTimer` + `attachUnloadActive` for the per-item timed attachment-unload phase). `drawSlotIndicators()` renders per-slot markers (empty / reserved / miner / net / net-store) below the hull each frame. `updateThrusters(dt)` drives two procedural particle emitters (texture `fx-particle`): a continuous exhaust plume off the hull rear while `underThrust` (actively burning, not merely in a transit state), and intermittent RCS flank puffs while `inManeuver()` — keyed to the actual `thrusterFuel`/`rcsFuel` draw.
  - Constants: `SHIP_SPEED=180`, `UNLOAD_DURATION=3s`, `ATTACHMENT_UNLOAD_DURATION=1.5s` (per item), `HAULER_ATTACH_MANEUVER_MS=1500`, fuel/RCS/battery rates, `CARGO_CAPACITY_TIERS=[200,350,550,800]`

- **AutoMiner** `/src/entities/AutoMiner.ts` — `Phaser.GameObjects.Image`
  - Appearance (WI 804, 801 stage 1): the body renders as a procedural **spider-miner
    silhouette** — central drill/crusher core, hex body hub, and eight radiating leg-root nubs —
    built once in `generateAutoMinerTexture` (22×22, `MINER_TEXTURE_KEY`), replacing the old
    diamond. Radially symmetric on purpose (the sprite is not rotated yet).
  - Final body art (WI 808, 801 art pass): when the asset-harness atlas is loaded (BootScene
    `dwa_miner`, single frame `autominer` — WI 813), the entity constructs from that frame and
    is scaled to `MINER_DISPLAY_SIZE` (≈16 px), mirroring the `Ship` atlas-primary /
    procedural-fallback pattern (`MINER_ATLAS_KEY`/`MINER_ATLAS_FRAME`). `generateAutoMinerTexture`
    stays as the fallback (tests / atlas-absent). The sprite is a radially-symmetric crusher hub
    whose rim sockets sit near the rig's leg roots, so the **procedural legs are unchanged** and
    pose over the finished body; `MINER_DISPLAY_SIZE` is the sole visual knob (range ~11↔22).
  - Articulated legs (WI 805, 801 stage 2): a **presentation-only** rig draws eight segmented
    legs around each visible miner every frame. Geometry comes from the pure `world/minerRig`
    helper (`defaultRigPose` — a static default splay; `shouldDrawLegs` — the LOD predicate),
    drawn by `SpaceScene.drawMinerRig()` on one pooled Graphics (`minerRigGfx`, created before any
    miner so legs sit behind bodies), called inside `update()`'s WI-794 pause region so legs
    freeze with the sim. LOD skips off-screen / zoomed-out / hidden miners. No new state; nothing
    here touches simulation or persistence. `minerRig` also exports `MAX_GRIPPABLE_ASTEROID_RADIUS`
    (leg-span → max grippable radius) and `isGrippableRadius(radius)` — the single grip test. WI 838
    calibrated it (`MINER_MAX_GRIP_PROPORTION = 1.0` → 19.5, between the medium (16) and large (25.6)
    displayed radii) and **enforces** it: the dispatcher raises no `mine` task for an ungrippable
    (large) rock (`MineDesignationInput.grippable`, set from `asteroidRadius(size)` in
    `buildDispatchSnapshot`) and `performDeploy` refuses to attach a miner to one. Large rocks need
    fracturing first (WI 840/841).
  - State poses (WI 806, 801 stage 3): `stateToPoseKind(state)` maps each miner state to a
    `MinerPoseKind` — **grip** (attaching/mining/ejecting-net: legs reach further on the
    asteroid-facing side of `attachAngle`), **reach** (net-starved/beaconing/stuck: splayed
    wider), **limp** (drifting/dark: retracted with a bounded `gameClock`-driven sway, frozen by
    pause), **folded** (station-stored/repair: tucked in), else **idle**. `rigPose(cx,cy,kind,
    attachAngle,time,condition)` applies them; `defaultRigPose` is the idle case. Facing is
    derived, not stored (the body stays un-rotated). F9 shows the pose kind per miner.
  - Grip hug (WI 816 → reworked WI 819): a gripping miner **rests on** its asteroid and **all**
    its legs wrap the rock with the distal segments tucked behind it.
    - *Body anchor:* `world/minerAttach.gripAnchor(cx, cy, angle, radius)` places the body at the
      asteroid centre + `min(MINER_ATTACH_OFFSET, R·MINER_GRIP_INSET_FRAC)` along `attachAngle`,
      so it overlaps the disk while leaning toward the WI 787 approach side. The deploy glide,
      the per-frame pin, restore, and attach-retry all use this one anchor (so no jump between
      them).
    - *Legs:* `drawMinerRig` passes the asteroid's centre + current `displayWidth/2` as the
      optional `AsteroidGrip` to `rigPose`; **every** present leg targets a point just inside the
      rim (`WRAP_TIP_FRAC·R`) in its own sector (bearing from the asteroid centre to the root),
      with a `WRAP_TANGENT_TWIST` curl and a two-bar-IK knee bowed outward. Legs past reach brace
      finitely (the WI 746 size gate). Pure/time-free; non-grip poses and the no-geometry case
      fall back to the normal splay.
    - *Two-pass depth (WI 819):* `drawMinerRig` uses two pooled layers — `minerRigGfx`
      (`DEPTH_LEG_BACK`, behind asteroids: distal `knee→tip` of grip legs + all non-grip legs)
      and `minerRigFrontGfx` (`DEPTH_LEG_FRONT`, above asteroids: proximal `root→knee` of grip
      legs). With the body at `DEPTH_MINER_BODY` (above front legs) and nets re-raised to
      `DEPTH_NET`, a grip miner's proximal legs + body sit on the rock while the distal legs
      disappear behind it. Depth constants live in `state/entityConstants`. No schema change.
    - *Deploy teleport fix (WI 819):* `performDeploy` tweens a progress value and lerps the miner
      from the ship to the **live** `gripAnchor` each frame (asteroids orbit), ending exactly on
      it, so there is no snap on the deploy→attaching handoff.
    - *Leg sprites (WI 817/818):* when the `dwa_miner_leg` atlas is loaded, `drawMinerRig` draws
      each leg as one pooled bendable `Rope` (frame `leg_segment`, a whole-leg knuckle→drill with
      teeth) on the front layer, instead of the strokes. The rope strip width equals the frame
      height, so it is scaled by `MINER_LEG_SPRITE_WIDTH / MINER_LEG_FRAME_HEIGHT` with points in
      that scaled local space (`resampleLocal`) — a fixed-width leg of the true world length. The
      pool is grown on demand, tail-hidden, LOD-culled, and frozen by the pause. Absent atlas →
      the WI 819 stroke two-pass fallback (which tests exercise). Single depth (on top), so sprite
      mode does not use the 819 front/back split; shed stubs stay strokes. Teeth-facing flip is a
      deferred knob. No schema change.
  - Arm-shedding (WI 807, 801 stage 4): legs break off as `condition` drops and regrow on
    repair — presence derives from the persisted `condition` (no schema). `presentLegCount`
    (all legs at/above `CONDITION_GRACE_THRESHOLD`, a symmetric floor `MIN_LEGS_AT_CAP` at/below
    `CONDITION_CAP_THRESHOLD` — the same band the mining-penalty curve uses — rounded-linear
    between) + `legIsPresent` (a fixed `LEG_SHED_ORDER` leaving a balanced remainder). Shed legs
    render as a short root stub; the `condition` arg to `rigPose` defaults to full health so the
    805/806 rig is unchanged at `condition = 1`. F9 shows `L<count>`. The two condition
    thresholds moved to `state/entityConstants` (WI 774 pattern) so the Phaser-free rig can
    source them.
  - Hauled-on-hull (WI 811, 801 stage 3): a carried (`in-transit`) miner in a hauler's
    attachment-point slot is placed on that ship's hull by `SpaceScene.positionCarriedMiners()`
    (each frame, offset behind the ship centre, made visible), with a `hauled` pose whose orient
    is the ship heading (recorded in `haulOrientByMiner`), so its legs trail limp behind travel.
    Reads the ship transform only — WI 745 owns it. `positionCarriedMiners` also safety-hides any
    in-transit miner not currently on a hull; deploy (`setVisible(true)`+tween) and store
    (`station-stored`+`setVisible(false)`) own the exit transitions. The slot marker is augmented,
    not replaced. No schema. Final art is WI 808.
  - Inputs: `updateMining(dt, asteroid)` call from SpaceScene when state is `'mining'`
  - Outputs: `selectedAutoMiner` store; emits `'net-ejected'` (CargoNet instance), `'beacon-emitted'` ({id, x, y})
  - State machine: `in-transit` → `deploying` → `attaching` → `mining` → `ejecting-net` → `mining` | `net-starved`; also `standby-beaconing` (asteroid depleted, or battery ≤10% — a mining miner starts beaconing at ≤20% while still working, then stops mining at ≤10%), `drifting` (attach retry), `stuck` (retries exhausted with no free slot to recover into; with a free slot the miner is recovered to `in-transit` instead and its asteroid enters an attach cooldown — see `ATTACH_COOLDOWN_MS`), `dark` (battery exhausted — beacon silent, recoverable by manual dispatch). `beaconReason` (`depleted` | `low-battery` | `stuck`) records why the miner is advertising.
  - Constants: `MINER_RATE=5` units/s, `NET_CAPACITY=50` units, `MINER_INITIAL_NETS=3`, `ATTACH_FAILURE_PROB=0.25`, `ATTACH_MAX_RETRIES=3`, `BEACON_INTERVAL_MS=3000`
  - Free-orbit fields: `freeOrbitalRadius`, `freeOrbitalAngle` — used when asteroid depletes and miner drifts unattached. **Motion-source guarantee (WI 626):** a deployed-state miner whose asteroid is gone with no free-orbit set adopts one from its current position in the scene's positioning pass, so a miner can never freeze (closes WI 620 Finding 2).
  - Surface attach (WI 787): `attachAngle` (radians from asteroid centre, persisted) is the first-contact side the miner attached on — set at deploy from the approaching ship's bearing (`world/minerAttach.bearingTo`) and consumed by **all four** attached-miner placement sites (deploy tween, per-frame re-pin, attach-retry, restore) via the pure `world/minerAttach.attachDrawPos` (a constant `MINER_ATTACH_OFFSET` from centre along `attachAngle`). `null` → straight up, exactly the pre-787 "top" placement (legacy saves). The asteroid-gone rescue path subtracts the same `attachOffsetVec` so the derived free-orbit anchor stays centre-equivalent (no sprite pop). Free-orbiting (detached) miner placement keeps the plain vertical draw offset — not an attached surface.

- **CargoNet** `/src/entities/CargoNet.ts` — `Phaser.GameObjects.Image`
  - Inputs: created by `AutoMiner.ejectNet()` or restored from save
  - **Phase 5:** carries **ore** — a `composition` (the source asteroid's, from the miner's `activeComposition`) + `quantity`; `resourceType` is the dominant, kept for display/colour. On unload, ore is deposited into the Base **raw-ore silo** (`acceptOre`), not separated resources into the resource silo.
  - States: `full-tethered` (at a miner, or orphaned in free-orbit — both visible), `in-transit` (carried on a hauler slot), `unloading` (at base)
  - Free-orbit fields (`freeOrbitalRadius`/`freeOrbitalAngle`) + `designatedForCollection`: when a miner is recovered without all its nets, the leftover nets are orphaned to free-orbit and stay recoverable via the player "designate for collection" action (never destroyed). **Motion-source guarantee (WI 626):** a visible full-tethered net with no positioning miner and no free-orbit likewise adopts one, so a net can never freeze.
  - Constants: `NET_LEAKAGE_FRACTION=0.05` (quantity loss on collection), `NET_COLLECT_DURATION_MS=1500`

- **Base** `/src/entities/Base.ts` — `Phaser.GameObjects.Container`
  - **Modular station render (WI 580):** the base is a container composed from the
    `dwa_station` atlas — a central `hub` child plus four radiating module sprites
    (`solar` N, `tank` W, `habitat` E, `dock` S). Each radiating module is
    **ownership-driven**: shown iff its backing field is `> 0` (`solarCapacity`,
    `propellantCapacity`, `ownedHangarCount`, `ownedDockCount`), re-evaluated by
    `syncModules()` on every `pushToStore()`. Visibility derives from
    already-persisted fields — **no save-schema change**. A container-local circular
    hit-area covers the whole assembly so any module click selects the base; orbit
    moves the container and children inherit the transform. Falls back to the
    procedural `BASE_TEXTURE_KEY` circle child if the atlas is absent.
  - Inputs: `acceptCargo()`, `sellResource()`, `commissionShip()`, `storeAutoMiner()`, station purchases (owned docks/hangars/miner slots, pressurization) from SpaceScene
  - Outputs: `baseState` store via `pushToStore()` (storage, credits, fleet size, station miner count/slots, owned dock/hangar counts, pressurization, autoDesignate)
  - **Orbits the planet**: `orbitalRadius`/`orbitalAngle` + `advanceOrbit(dt)`
    (Keplerian, `BASE_ORBIT_K`) advanced each frame; `orbitalAngle` persisted. The
    scene's `updateBaseAttachments(dt)` moves the label, slot/hangar markers, docked/
    serviced ships, and station-keeping idle ships with it. **Arrival glide (WI 788):** the
    rest-pin sites (dock slot, hangar bay, asteroid/miner park orbit) place the hull via
    `settlePin` → pure `world/arrivalSettle.stepToward` (move toward the rest point, capped at
    `SHIP_SETTLE_SPEED·dt`) instead of `setPosition`, so the residual arrival gap glides rather than
    snapping (no "blink"). A gap at/under the cap — including the `dt≤0` init/load path's infinite
    cap — lands exactly, so parked/docked tracking of the orbiting body is unchanged. The maneuver
    executor and WI 758 reservation timing are untouched.
  - Station: **docks are effectively infinite** — a returning hauler always docks at
    a free owned dock (no fee) else a public dock (fee, unlimited); a ship
    carries `dockIsPublic` and `chargeDockFee(isPublic)` charges accordingly. **Public overflow
    spreads (WI 792):** `chooseDock` places a public hauler on the least-loaded free ring position
    `[ownedDockCount .. SERVICE_SLOT_COUNT-1]` (ties → lowest), from a per-ring public-load count
    `assignDockSlot` derives from live `dockIsPublic` ships — so public haulers distribute around the
    ring instead of stacking on one position (they only stack once positions run out). The dock is
    reserved **on arrival** (`assignDockSlot` in the `begin-unloading` handler), not at
    departure (WI 758 late reservation), so an owned dock never sits reserved during transit;
    `unload-complete` releases it. Owned
    docks (occupancy-tracked) and hangar bays (finite, slow: upgrade/repair/storage)
    plus a station autominer inventory (`stationMinerIds`, cap
    `STATION_MINER_SLOT_CAP`). Autominers are **bought into station storage**
    (refused when full).
  - Resource silo: `storage` (per-resource) bounded by mutable `storageCapacity`,
    raised by `purchaseSiloCapacity()` (+`SILO_CAPACITY_INCREMENT`). The silo
    **soft-caps**: `acceptCargo()` always accepts an in-flight unload (may push
    transiently over capacity); `isSiloFull()` instead halts new acquisition
    (auto-designate) upstream. Selling stays explicit per-resource (`sellResource`).
  - Dynamic sell pricing: `markets` (per-resource `ResourceMarket` from
    `world/market.ts`, a pure/tested module) — selling depresses that resource's
    price (raises `pressure`), which decays back toward baseline over time
    (`recoverMarkets(dt)` each frame). `sellResource` realizes at the live price;
    `pushMarketToStore()` mirrors current/baseline to the `resourceMarket` store.
    Baseline = `RESOURCE_SELL_PRICES`. Sell pricing is a **stateful** resolver
    (distinct from the static `getPrice` fee seam).
  - Cost levers: per-lever capacity (`solarCapacity`/`propellantCapacity`/`foundryCapacity`)
    raised by `investInfrastructure(lever)` (spends silicates/ice/iron from the
    silo via `world/infrastructure.ts`). Effective consumable price =
    `effectivePrice(staticBase, capacity, demand)` = base × max(FLOOR, demand/(demand+capacity)).
    Demand is owned-fleet count (autominers → electricity & repair; haulers →
    fuel/RCS), computed in `SpaceScene` (which owns the fleet collections); the
    scene rewrites the three sinks (recharge, dock-refuel, repair) to charge the
    effective price and pushes the `infrastructure` store. Idle-safe: demand is a
    count, prices only paid on activity.
  - Market events: seeded, persisted exogenous shocks (`world/marketEvents.ts`,
    pure/tested) that shift a resource's sell baseline for a window (spike/glut/
    drought). The scene schedules them from a persisted `eventSeed` counter +
    `nextEventAt` (deterministic, reload-resumes), expires by window, and overlays
    multipliers via `Base.applyEventMultipliers` (baseline = `RESOURCE_SELL_PRICES`
    × event multiplier), composing with the WI 526 pressure. `activeMarketEvents`
    store drives the HUD readout. Events shift price only — never a charge.
  - Raw-ore silo & processing (Phase 5): `oreQuantity` + aggregate `oreComposition`
    bounded by `oreSiloCapacity` (`acceptOre` blends, `drainOre` removes,
    `isOreSiloFull` gates mining back-pressure). The scene's `processOre()` drains
    ore at `PROCESSING_RATE`, separates it into resources by composition
    (`world/processing.ts`, pure/tested — conserves mass) into the resource silo,
    and charges a flat `processing-fee` (1cr/unit, WI 568 — electricity term dropped
    as a balance tweak); it pauses when the
    resource silo is full (back-pressure chain: resource full → processing pauses →
    ore silo fills → mining halts). `oreSilo` store drives the UI. Idle-safe: cost
    only while consuming ore.
  - Constants: `BASE_STORAGE_CAPACITY`, `SILO_CAPACITY_INCREMENT`, `ORE_SILO_CAPACITY`,
    `ORE_SILO_INCREMENT`, `STARTING_CREDITS`,
    `SHIP_COMMISSION_COST`, `BASE_ORBIT_K` (and station purchase costs)

- **Planet** `/src/entities/Planet.ts`
  - Visual-only; at world origin; no game logic. Renders one of eight generated
    `dwa_planet` variants — frame `planet-${variant}`, `variant = worldSeed %
    PLANET_VARIANT_COUNT` so it is random per game and stable across reload (WI 619; no
    save field) — sized to `PLANET_RADIUS` and slowly z-rotating (looping tween;
    off-centre storm makes the spin read); procedural-texture fallback. Rotation is
    cosmetic — the slowdown uses the separate `PROXIMITY_PLANET_RADIUS`.

- **GameSaveService** `/src/services/GameSaveService.ts`
  - Inputs: `SaveState` plain objects; localStorage
  - Outputs: `SaveState | null` from `load()`; persists to localStorage on `save()`
  - Schema version: 31 (current); `migrate()` uses a fallthrough switch from v1→v31; each case upgrades one concern and falls through
  - Key migrations: v4 removed direct-mining fields + added attachment points; v6 split tetheredNets into a top-level cargoNets array; v11 cleared legacy `cargoContents`; v12+ added the Phase 3 fields (designations, station equipment, fuel/power, condition); v22 persists base `storageCapacity`; v23 persists per-resource `marketPressure`; v24 persists per-lever infrastructure capacities; v25 persists top-level `marketEvents`; v26 adds asteroid `composition` + `scanned`; v27 is the ore-pipeline cutover (net `composition` pure-from-resourceType, miner `activeComposition`, base raw-ore silo); v28 is scanner support (designation `kind='mine'`, base `scannerCount`, ship `isScanJob`); v29 makes ships orbital-authoritative (derive `orbitalRadius`/`orbitalAngle` from `x,y`); v30 adds Fleet `owner` to ships + miners; v31 adds miner `attachAngle` (WI 787, first-contact surface side); v32 adds base `chargeCount` (WI 839 explosive-charge storage; `charge` attachment payloads are serialized verbatim). Each new persisted field gets a one-version bump with a `?? default` migration; genuinely UI-only stores are not persisted and need no bump.

- **gameState** `/src/state/gameState.ts`
  - Type definitions only: `SaveState`, `ShipSnapshot`, `AutoMinerSnapshot`, `CargoNetSnapshot`, `AsteroidSnapshot`, `BaseSnapshot`
  - Not a Svelte store — holds the initial/default plain object for save state construction

- **entityConstants** `/src/state/entityConstants.ts` (Phaser-free, WI 774)
  - The persisted capacity/limit constants the save layer defaults missing fields to on older
    saves: `HAULER_FUEL_MAX`/`HAULER_RCS_MAX`/`HAULER_BATTERY_MAX`, `BASE_STORAGE_CAPACITY`/
    `ORE_SILO_CAPACITY`, `MINER_BATTERY_MAX`, plus the AutoMiner condition thresholds
    `CONDITION_GRACE_THRESHOLD`/`CONDITION_CAP_THRESHOLD` (WI 807, so the Phaser-free
    `world/minerRig` can source them for arm-shedding). Defined here (not in the Phaser entity classes) so
    `GameSaveService` pulls no Phaser; the entity classes **re-export** each, so existing
    imports (`import { HAULER_FUEL_MAX } from '../entities/Ship'`) are unchanged. `gameState.ts`
    also reads its base capacities from here instead of inlining literals.

- **fleet** `/src/state/fleet.ts` (pure/tested, WI 754)
  - `Fleet<S, M>`: the authoritative keyed registry of an owner's ships and miners
    (register/deregister/get/all/`shipsOf(owner)`/`minersOf(owner)`/counts). Generic over
    `{ id, owner }` so it is Phaser-free and unit-testable; the scene holds a
    `Fleet<Ship, AutoMiner>` and registers at every ship/miner spawn/purchase/load site,
    deregistering on destruction. **Populated but not yet consumed** — the Dispatcher (WI 755+)
    will operate over it; the future fleet HUD reads from it (WI 622 foundation).
  - `DEFAULT_OWNER = 'player'`: the single-player owner until multiplayer; `Ship`/`AutoMiner`
    carry `owner` (persisted, save v30). `withOwnerDefault`: the pure v29→v30 migration transform.

- **attachmentTypes** `/src/state/attachmentTypes.ts`
  - Types: `AttachmentPoint`, `AttachmentPointSize`, `NetStorePayload`, `AutoMinerPayload`, `CargoNetPayload`, `ReservedPayload` (a slot committed to an incoming miner/net before pickup — non-null so free-slot checks treat it as occupied; `kind` never matches a real payload), `AttachmentPayload`
  - `makeDefaultLoadout()`: returns `[small/net-store, small/empty, medium/empty, medium/empty]`
  - `NET_STORE_MAX_NETS=12`

- **shipStore** `/src/state/shipStore.ts`
  - Writable stores: `selectedShip: SelectedShipData | null`, `selectedAsteroid: SelectedAsteroidData | null`
  - `SelectedShipData` includes `collectSlotProgress: Record<number, number>` (keyed by attachment point array index)
  - Exports `ShipState` union type used by Ship entity and SpaceScene

- **autoMinerStore** `/src/state/autoMinerStore.ts`
  - Writable stores: `selectedAutoMiner`, `activeBeacons: BeaconData[]`, `autoMinerSummary: AutoMinerSummary`, `attachNotifications: AttachNotification[]`, `minerAvailability: MinerAvailability` (outstanding designations vs. available miners — drives the shortage indicator)

- **cargoNetStore** `/src/state/cargoNetStore.ts`
  - Writable store: `selectedCargoNet: SelectedCargoNetData | null` (includes `orphaned` + `designatedForCollection`)

- **designationStore** `/src/state/designationStore.ts`
  - Writable store: `designationQueue: MiningDesignation[]`
  - `MiningDesignation.status`: `queued | claimed | fulfilled` (fulfilled = a miner is deployed/mining; the entry persists until the asteroid depletes, marking it "being mined" and blocking re-designation)

- **baseStore** `/src/state/baseStore.ts`
  - Writable stores: `baseState: BaseState`, `basePanelOpen: boolean`, `stationUsage: StationUsage` (miner storage used/total; dock & hangar in-use/total/public — drives the Station Usage panel)
  - Economy stores (Phase 4): `resourceMarket` (per-resource current/baseline sell price), `infrastructure` (per-lever capacity/demand/effective-vs-base price), `activeMarketEvents` (HUD event list), `priceHistory` (per-resource bounded `{t,current,baseline}` series for the sparklines — **ephemeral, not persisted**)
  - Industry stores (Phase 5): `oreSilo` (raw-ore quantity/capacity/composition + processing status)

- **commandStore** `/src/state/commandStore.ts`
  - Writable store: `commandQueue: GameCommand[]`
  - `GameCommand` union: `sellResource`, `commissionShip`, `manualSave`, `upgradeShip`, `resupplyMiner`, `respondToBeacon`, `purchaseMiner`, `collectNets`, `purchaseMinerSlot`, `purchaseOwnedDock`, `purchaseHangar`, `purchasePressurization`, `designateAsteroid`, `undesignateAsteroid`, `collectNet`, `repairMiner`, `toggleAutoDesignate`, `toggleMinerCharge`

- **fleetStore** `/src/state/fleetStore.ts`
  - Writable store: `fleetSummary: { idle, active, returning }`

- **worldConfig** `/src/world/worldConfig.ts`
  - Constants: orbit radii, company arrival intervals, asteroid size configs, resource weights and sell prices
  - Types: `ResourceType` (`'iron' | 'ice' | 'silicates' | 'rare-metals'`), `SizeCategory` (`'small' | 'medium' | 'large'`)

- **worldGenerator** `/src/world/worldGenerator.ts`
  - Inputs: numeric seed
  - Outputs: `AsteroidData[]` (moon debris field + company asteroids)
  - `generateWorld(seed)`: moon debris cluster at `MOON_ORBIT_RADIUS=2200` + 4–8 company asteroids
  - `generateCompanyAsteroid(seed)`: single company asteroid for dynamic arrival events

- **rng** `/src/world/rng.ts`
  - Seeded RNG utilities: `createRng(seed)`, `rngInt()`, `rngFloat()`, `rngWeighted()`
  - Tested independently: `/src/world/rng.test.ts`

- **movement** `/src/world/movement.ts` (pure/tested, WI 581)
  - `flybyScale(speedMultiplier, minSpeed, maxScale)`: hauler display-scale for the
    fly-by "looming" effect — 1.0× at cruise → `maxScale` (1.5×) at full slowdown.
  - `asteroidProximityRadius(baseRadius, size)`: per-asteroid slowdown radius scaled
    by `SIZE_CONFIGS[size].scale` (small 60 / medium 120 / large 192; planet 600).
  - Consumed by `SpaceScene.computeSpeedMultiplier` (size-scaled asteroid radius) and
    the per-frame ship loop (`Ship.setFlybyScale` multiplies the spawn scale).
  - **Orbital substrate (WI 623, foundation for the Phase 6 orbital motion model):**
    the single source of truth for orbital position. `OrbitalElements` (`radius`,
    `phase`); `keplerianRate(radius, k)` = `k / max(radius,1)^1.5`; `advanceOrbit`,
    `toCartesian`/`fromCartesian` (inverse projection, no presentation offset),
    `shortestAngleDelta`, `navigateToward` (bounded-slew, overrides the coast) and
    `hasArrived`. Pure/Phaser-free. **Consumed (WI 624) by `Asteroid.updateOrbit`,
    `Base.advanceOrbit`, and the free-orbit miner/net loops in `SpaceScene` — the single
    `keplerianRate` is now the only rate definition.** The hauler is an orbital navigator
    (WI 625) via **`leadInterceptStep`** (WI 627) — a pure lead-intercept + coupled-slew
    step returning the next elements and a thrust/coast flag, unit-tested against a moving
    target (the convergence the WI 625 checkpoint caught). `navigateToward` remains as a
    general bounded-slew primitive.
  - **Maneuver planner + cost estimator (WI 751, Phase 7 nav foundation):** a pure
    burn-coast-burn *planner* and the trip *estimator* the Dispatcher v2 (WI 622) will
    price ships with. `planManeuverLeg(from, target, targetRate, env, floor)` co-solves a
    departure and brake burn (trapezoidal accel→cruise→brake, triangular for short hops),
    returning `{eta, thrusterFuel, rcs, departureBurn, brakeBurn, minRadius, brakePoint,
    errorBound}`; `planManeuver(ship, target, targetRate, refuel, env, floor, k)` wraps it
    with **round-trip feasibility** (reach the target *and* retain reserve — above the
    emergency reserve — to reach the nearest refuel; design Finding 2). The transfer
    minimum radius is clamped to a caller-supplied `floor` via a taut-string detour so a
    ballistic arc never dips through the planet (Finding 3); the `errorBound`
    (≈ `eta · |targetRate| · targetRadius`) exposes estimate uncertainty so WI 622 can set
    reassignment hysteresis above it (Finding 1). Envelope constants are passed in
    (`ManeuverEnvelope`), not imported, to keep the module pure. **No runtime behavior
    change** — the executor that consumes the plan is WI 752. `thrustAccel` is the burn
    characterization this estimator introduces (the runtime has no acceleration today);
    WI 752 must burn by the same model.
  - **Dispatch trip cost (WI 756):** `planTrip(ship, target, targetRate, refuel, env, floor, k,
    viaBase)` returns `{eta, thrusterFuel, rcs, feasible, errorBound}` for the value-based
    dispatcher (`errorBound` = the delivery arrival's positional uncertainty, feeding the WI 757
    preemption margin). With
    `viaBase = null` it is exactly `planManeuver` (single leg). With `viaBase` supplied (the ship
    must fetch a miner/scanner from base first) it composes ship→base→target, consuming the fetch
    leg's fuel/RCS *before* evaluating the delivery leg's round-trip feasibility — so a fetch that
    would strand the ship reads infeasible, and single-leg (carrying) is strictly cheaper than
    two-leg (fetching). `Ship.maneuverEnvelope()` builds the estimator envelope from the executor's
    burn constants + the ship's live fuel + real emergency reserve.

- **maneuverExecutor** `/src/world/maneuverExecutor.ts` (pure/tested, WI 752)
  - The stateful per-frame consumer of the WI 751 planner — the burn-coast-burn phase
    machine that `Ship.stepManeuver` drives for tasked transfers. `beginManeuver` selects
    the initial phase from current conditions (parked-far → clearance; in-flight-far →
    coast; within brake distance → brake; within capture radius → terminal), capturing the
    plan's ETA/fuel for the overlay. `advanceManeuver` steps one phase/frame, returning the
    next elements, the per-phase fuel draws (thruster on departure/brake, RCS on
    clearance/flip/terminal, nothing on coast), a `burning` plume flag, and an `arrived`
    flag. Cruise motion reuses `leadInterceptStep` with a phase-controlled speed cap, so the
    trajectory still converges on a moving target (terminal slew) while the phases supply the
    honest fuel/time cost — "cinematic-but-honest". Pure/Phaser-free; no second motion law.

- **followCamera** `/src/world/followCamera.ts` (pure/tested, WI 845)
  - The per-frame follow-camera step. `stepFollowCamera(state, center, target, dtMs)` keeps the
    focused subject pinned to screen centre as it orbits: **locked** ⇒ centre == target exactly
    (zero trailing lag at any subject speed — the fix for Phaser `startFollow`'s constant-lerp
    trailing offset); **acquiring** ⇒ glide the centre toward the moving subject by `lerp` until the
    gap is within `epsilon` **or** the acquisition window (`maxMs`) elapses, then hard-lock (so a new
    focus eases on without a snap, and acquisition always terminates even for a fast-fleeing subject).
    `SpaceScene.followEntity` seeds the centre from `cam.midPoint` and resets the state; the scene's
    `update()` tail advances it (after all entity positions are final) and calls `cam.centerOn`.
    Pure/Phaser-free; the tuning constants (`FOLLOW_ACQUIRE_LERP`, `FOLLOW_LOCK_EPSILON`,
    `FOLLOW_ACQUIRE_MAX_MS`) live in the module.

- **Hud** `/src/ui/Hud.svelte`
  - Reads: `baseState`, `fleetSummary`, `autoMinerSummary`, `activeBeacons`, `attachNotifications`
  - Writes: `commandQueue` (manualSave)
  - Displays: resource storage, credits, fleet counts (idle/active/returning), miner counts (mining/net-starved/beaconing/dark), beacon list, attach notifications

- **EntityPanel** `/src/ui/EntityPanel.svelte`
  - Reads: `selectedShip`, `selectedAsteroid`, `selectedAutoMiner`, `selectedCargoNet`, `designationQueue`
  - Writes: `commandQueue` (resupplyMiner, respondToBeacon, collectNets, upgradeShip, designate/un-designate asteroid, collectNet, repairMiner, toggleMinerCharge)
  - Displays: ship detail (state, cargo, attachment slots, fuel/RCS/battery meters), asteroid detail (+ designate / "being mined"), miner detail (condition/battery/RCS), net detail (+ "designate for collection" when orphaned)

- **BasePanel** `/src/ui/BasePanel.svelte`
  - Reads: `baseState`, `basePanelOpen`, `selectedShip`, `stationUsage`
  - Writes: `commandQueue` (sellResource, investInfrastructure, commissionShip, upgradeShip, purchaseMiner into Base storage, purchase owned dock/hangar/miner-slot/pressurization/silo-capacity)
  - Displays: market (live sell prices + Sell/Invest), PRICE HISTORY sparklines (`Sparkline.svelte`, hand-rolled SVG from `priceHistory`), INFRASTRUCTURE (cost-lever capacity/demand/price), ship commission, cargo upgrades, station purchases, and a Station Usage section (miner storage; dock/hangar in-use with public-fee notes)

---

## Dependency Chains

```
/src/main.ts
  → /src/scenes/BootScene.ts, MainMenuScene.ts, SpaceScene.ts
  → /src/ui/Hud.svelte, EntityPanel.svelte, BasePanel.svelte

/src/scenes/SpaceScene.ts
  → /src/entities/Asteroid.ts, Ship.ts, AutoMiner.ts, CargoNet.ts, Base.ts, Planet.ts
  → /src/scenes/dispatchLogic.ts
  → /src/services/GameSaveService.ts
  → /src/state/ (all stores)
  → /src/world/worldConfig.ts, worldGenerator.ts

/src/entities/Ship.ts
  → /src/entities/Base.ts (constructor ref for base position)
  → /src/state/shipStore.ts, attachmentTypes.ts
  → /src/world/worldConfig.ts (ResourceType)

/src/entities/AutoMiner.ts
  → /src/entities/CargoNet.ts (ejectNet creates instance)
  → /src/entities/Asteroid.ts (updateMining accepts Asteroid)
  → /src/state/autoMinerStore.ts

/src/entities/CargoNet.ts
  → /src/state/cargoNetStore.ts
  → /src/world/worldConfig.ts (ResourceType)

/src/entities/Base.ts
  → /src/state/baseStore.ts
  → /src/world/worldConfig.ts (ResourceType, RESOURCE_SELL_PRICES)
  → /src/entities/AutoMiner.ts (AUTOMINER_PURCHASE_COST)

/src/scenes/dispatchLogic.ts
  → /src/state/attachmentTypes.ts (AttachmentPoint interface only)

/src/services/GameSaveService.ts
  → /src/state/gameState.ts (SaveState type)
  → /src/state/attachmentTypes.ts (makeDefaultLoadout — used in v4→v5 migration)

/src/ui/*.svelte
  → /src/state/ (all stores)
  → /src/world/worldConfig.ts (ResourceType, RESOURCE_SELL_PRICES)
  → /src/entities/AutoMiner.ts, Ship.ts, Base.ts (exported constants only — no class refs)

/src/world/worldGenerator.ts
  → /src/world/worldConfig.ts
  → /src/world/rng.ts
```

---

## Linear Data Flow

### Game boot and world initialization
```
1. main.ts: Phaser.Game constructed with scene list; Svelte components mounted on #hud
2. BootScene.create(): immediately starts MainMenuScene
3. MainMenuScene.create(): GameSaveService.hasSave() determines button layout
4. Player clicks CONTINUE or NEW GAME → SpaceScene starts
5. SpaceScene.create():
   a. Procedural textures generated as fallbacks (miner, net, base circle, asteroid circles, planet) + vector-stroke legs; when the preloaded atlases are present the hauler (`dwa_ships`), base station (`dwa_station`), asteroids (`dwa_asteroids`), planet (`dwa_planet`), miner body (`dwa_miner`), and miner legs (`dwa_miner_leg`, drawn as ropes) render from them instead
   b. GameSaveService.load() → if save exists: loadFromSave(save); else: spawnWorld() using worldGenerator.generateWorld(worldSeed)
   c. Camera configured; input handlers attached; beforeunload handler registered
```

### AutoMiner mining lifecycle (designation-driven)
```
1. Player (or auto-designate-arrivals) designates an asteroid → 'designateAsteroid'
   command → addDesignation() enqueues a MiningDesignation (status 'queued').
2. SpaceScene.autoDispatch() (every 4s) does, in order:
   a. Idle carriers at base: recharge their in-transit miners and store them in
      station storage (deployment never auto-targets arbitrary asteroids).
   b. Reconcile fulfilled designations: a 'fulfilled' designation whose asteroid
      has no attached miner reverts to 'queued' (re-dispatch); re-queue stale scan
      claims; retire queued designations whose asteroid is gone/scanned.
   c. **Value-based dispatch (WI 755 core + WI 756 policy + WI 757 preemption):**
      `dispatcher.reconcile(buildDispatchSnapshot())` rebuilds the task list, then
      `assignOpenTasks(openTasks())` scores every feasible, capability-matching, same-owner
      candidate per open task by value net of the WI 751 `planTrip` cost and greedily matches
      one-to-one (highest net priority first; round-trip feasibility a hard gate; not-carrying
      priced as the composed ship→base→target trip). Candidates are **idle** ships (no threshold)
      **plus preemptible committed ships** — an early-transit ship (`traveling-to-asteroid` /
      `fetching-station-miner` / `responding-to-beacon`, not in a `flip/brake/terminal` phase, not
      a scan job) is offered task B only if B's net priority beats its current task A's by
      `preemptionMargin(...)` (which exceeds the estimator error bound, so estimate wobble cannot
      thrash it). Each winning (task, ship) pair runs its per-kind execute helper with the chosen
      ship: `executeMineTask` (carry / fetch-stored-miner / repair-first) + `claimDesignation`;
      `executeScanTask` (carried scanner / draw-from-storage); `executeRecoverTask` (service a
      miner's asteroid or respond to a free-orbit beacon); `initiateCollectOrphanNet`. When the
      chosen ship was already committed, `executeAssignment` first calls `releaseCommitment`
      (un-claim / free reserved slot / drop recovery-map, abort the maneuver) so the abandoned task
      re-opens next reconcile without stranding the ship; the ship's `assignedTask` hint records
      the new commitment. The manual `respondToBeacon` command keeps its own nearest-idle selection
      (and carries no hint, so it is never preempted).
   d. **Return-policy pass + loiter (WI 758):** after assignment, each **idle, away-from-base**
      ship is returned to base (`departShipForBase`) when `shipShouldReturnToBase` holds — it is
      full (no free medium slot) or its priced ship→base leg (`planManeuverLeg`, WI 751) is no
      longer affordable with the `RETURN_FUEL_MARGIN` headroom (re-checked each tick, so a
      drifting loiterer is recalled before it strands). Otherwise it **loiters** — an idle ship
      away from base already coasts on its orbit (free), a cheap nearby-work candidate the next
      assignment can pick up. The normal completion (`shouldReleaseWaitingHauler`) goes through
      `returnOrLoiter` rather than eagerly departing. Emergency returns (out-of-fuel,
      attach-exhaustion, full-at-attach) are unchanged direct returns. (Subsumes WI 489 collect
      + WI 545 return-full.)
   e. **Loiter to fill both net slots (WI 789):** after a hauler collects a net from a *still-
      producing* miner (`mining`/`ejecting-net`), the collect completion
      (`collectFromProducingMinerComplete`) keeps it parked (`waiting-at-asteroid`) to fill its
      remaining slot(s) instead of departing after the first net — heading home only when full or
      when `shipShouldReturnToBase` holds. Because waiting drains RCS/thruster and drifts, the
      return-policy pass also runs the same `shipShouldReturnToBase` check over loitering
      `waiting-at-asteroid` haulers each dispatch tick (skipping any mid attach/collect maneuver),
      so extended loiter cannot strand them. Only the producing-miner completion loiters; net-
      starved / resupply / recovery / depleted-asteroid completions still depart. Preemption of a
      loitering hauler is intentionally not added (WI 757 stays scoped to early transit).
3. Carrier arrives within MINER_DEPLOY_PROXIMITY → performDeploy(): tween miner to
   asteroid; fulfillDesignation() (→ 'fulfilled'); beginAttachAttempt()
   (ATTACH_FAILURE_PROB, up to ATTACH_MAX_RETRIES; condition raises fail chance,
   below threshold a catastrophic-loss roll). On success: state 'mining'. On
   exhaustion: hauler returns to base, the asteroid gets an ATTACH_COOLDOWN_MS.
   - **Deploy choreography (WI 745):** performDeploy also starts a transient `shipDeploySeq`
     entry. While it runs (~`DEPLOY_SEQ_DURATION`), the waiting-at-asteroid orbit-pin layers the
     pure `world/deployChoreography.deployTransform` offset + `Ship.setHeadingDeg` on the parked
     orbit point (feedback-free — base is the asteroid-relative orbit point) — a scripted
     lunge → aside → flip → settle delivery — and skips `updateSteering` for that ship. The
     miner tween smacks in concurrently; the attach outcome is unchanged. The transient auto-
     clears on completion, on `departShipForBase`, and via a per-frame duration expiry; guards at
     the return/collect sites skip a ship mid-sequence. No physics-law change; no schema.
4. AutoMiner.updateMining(dt, asteroid): extracts MINER_RATE; ejects a CargoNet at
   NET_CAPACITY (→ tethered); drains battery (≤20% begins beaconing while mining;
   ≤10% stops mining; 0 → 'dark'); depletion → 'standby-beaconing'.
5. Beacons fire 'beacon-emitted' every BEACON_INTERVAL_MS → activeBeacons store.
6. Collection: beginCollecting() reserves a slot per net and tweens each over
   NET_COLLECT_DURATION_MS, converting the reservation to the real cargo-net on
   completion (per-slot amber progress bars).
7. Recovery: a hauler dispatched to a beacon reserves a medium slot on dispatch
   (initiateRespondToBeacon); performRecovery() resolves the reservation to the
   real miner on arrival. A miner's nets that do not fit are orphaned to free-orbit
   (recoverable), never destroyed.
8. Return + unload at base: cargo bay drains over UNLOAD_DURATION; the per-item
   attachment-unload phase (processAttachmentUnloadTick) drains one net OR stores+
   recharges one in-transit miner per ATTACHMENT_UNLOAD_DURATION. Ship → 'idle'
   when both are done.
```

### UI command flow
```
1. User clicks action in EntityPanel or BasePanel → commandQueue.update(q => [...q, cmd])
2. SpaceScene.update() → drainCommandQueue(): commandQueue.update(q => []) → handleCommand(cmd) for each
3. handleCommand() dispatches to: addDesignation()/removeDesignation(),
   initiateCollectNets(), initiateResupplyMiner(), initiateRespondToBeacon(),
   collectNet (designate orphaned net), performPurchaseMiner(), commissionNewShip(),
   initiateShipUpgrade(), initiateRepair(), station purchases, toggles, etc.
```

### Save / load cycle
```
1. SpaceScene.update(): autoSaveAccumulator += dt; when >= 10s → GameSaveService.save(buildSaveState())
2. buildSaveState(): snapshots all entities to plain SaveState object (schemaVersion=28)
3. GameSaveService.save(): JSON.stringify(SaveState) → localStorage['dwa-save']
4. On load: GameSaveService.load() → JSON.parse → migrate() fallthrough switch upgrades schema → return SaveState
5. SpaceScene.loadFromSave(): re-creates all entity instances from snapshot data; restores timers and states
```

---

## Phase 3 Systems

- **Mining designation queue** (`designationStore`): clicking an asteroid enqueues
  a `MiningDesignation`. Lifecycle `queued → claimed → fulfilled`; a fulfilled
  entry persists (asteroid "being mined", re-designation blocked) until depletion
  retires it. autoDispatch reconciles a fulfilled designation back to queued if its
  asteroid loses its miner. Deployment is designation-only — no auto-deploy to
  arbitrary asteroids.
- **Attachment slot reservation model**: a slot a hauler is travelling to fill
  holds a `reserved` payload (not the real miner/net) until pickup, resolved via
  `resolveReservation`/`claimFreeMediumSlot`. Over-capacity recovery orphans
  leftover nets to free-orbit (player-designated collection), never destroying
  them.
- **Pricing seam** (`/src/world/pricingSeam.ts`): single `getPrice(key)` lookup for
  all consumable prices and service fees (fixed values in Phase 3; the integration
  point for Phase 4 dynamic pricing).
- **Condition / repair**: each autominer has a condition value; failed attaches
  degrade it along a bounded penalty curve (attach-fail + mining-rate, capped),
  and below a low threshold an attach may catastrophically destroy the miner.
  Repair is a timed hangar-bay service.
- **Station services**: **docks are effectively infinite** — free owned docks
  (occupancy-tracked) preferred, else unlimited public docks (per-use fee, stacked
  on one ring position); `dockIsPublic` drives the fee. Hangar bays (few, slow —
  upgrade, repair, miner storage) remain finite, public or owned. `stationUsage`
  surfaces owned-docks-used/total and public docks in use.
- **Base orbit**: the base orbits the planet; all base-relative geometry (slots,
  hangars, docked ships, idle station-keeping ships, free-orbit fallbacks,
  proximity, minimap) derives from the live base position each frame.
- **Fuel & power**: haulers hold thruster fuel (transit, trickle-charges battery),
  RCS gas (maneuvering, incl. the attach maneuver), and a small battery;
  autominers hold a large battery (mining/beaconing drain) and an RCS tank
  (attaching). Recharge is the priced electricity sink; parked fleet draws nothing
  (idle-cost guarantee).
- **Dev tooling** (F9 toggle, **off by default** — WI 793): a per-tick **invariant sweep**
  (`checkInvariants`, end of autoDispatch) logs structural violations at their
  origin — including the **dispatch invariants** (WI 759: no-unnecessary-idleness,
  no-stranding via `dispatchInvariants`) — and a **debug overlay** (`updateDebugOverlay`)
  draws per-entity state labels, now including each ship's dispatch **assignment** (kind +
  target; the selected ship also shows its task's value/eta/net-priority breakdown), a
  **no-fit** marker on open-task targets no ship can afford (economic abandonment), and a
  preemption notice when a committed ship is diverted. The bug-prone decisions are also
  unit-tested via `simLogic` and the headless dispatch policy sim (`dispatchSim`). The sweep
  includes **economy invariants** (`world/economyInvariants.ts`, pure/tested:
  non-negative silo/capacity/pressure, positive baseline, current ≤ baseline,
  active-event window validity — over-cap silo is legal and excluded), and the
  overlay shows an economy readout (prices, lever capacities, active events) near
  the base. The sweep also includes **industry invariants** (`world/industryInvariants.ts`,
  pure/tested: non-negative ore, normalized ore/asteroid compositions, scan-queue
  references valid), and the overlay readout adds ore level / probes / scanned
  count. The sweep also includes the **no-frozen-entity** check (WI 627,
  `world/motionInvariants.ts`, pure/tested): because the planet is at the world origin
  and every visible entity orbits, a visible ship/miner/full-tethered-net whose position
  is unchanged across a fixed sample interval is frozen — the standing guard for WI 620
  Findings 1 & 2. The sweep also runs **phase-legality** (WI 753,
  `checkManeuverPhase` in `world/motionInvariants.ts`, pure/tested): a soft-freeze the
  position check can miss — a tasked transfer held in one burn-coast-burn phase longer than
  a generous cap (60s; the longest legit phase is a full playfield coast ≈28s) has stalled.
  Headless coverage in `world/maneuverAgreement.test.ts` (WI 753) asserts convergence on
  static/moving/inner-orbit targets and that the executed trip agrees with the WI 751
  estimate within stated tolerances — the estimator measures **conservative** (executed
  trips arrive faster and burn ~73–82% of the planned thruster), a safe upper bound for the
  WI 622 dispatcher. All Phase 4–7 economy/industry/motion logic lives in pure, unit-tested `world/`
  modules (`market`, `infrastructure`, `marketEvents`, `history`, `economyInvariants`,
  `composition`, `processing`, `industryInvariants`). Invariant warnings are also
  recorded (deduped) in the `invariantLog` store, with HUD **Copy / Clear** buttons
  (debug-only) to copy a timestamped report to the clipboard.

---

## Known Gaps

- `Planet.ts` not traced — visual only; no inputs or outputs to document
- Minimap rendering (`drawMinimap()`) is fully internal to SpaceScene — no external interface
- Tests (`make test`, 50): `rng.test.ts` (seeded RNG), `dispatchLogic.test.ts`
  (dispatch pure functions), `simLogic.test.ts` (designation reconcile, dock
  choice, waiting-release, net collection split). Scene-bound behavior is verified
  manually + by the in-game invariant sweep.
- The base now orbits the planet (WI-458); `BASE_X/BASE_Y` is only the initial
  orbit point. A full end-to-end headless simulation test remains a future option
  (the pure `simLogic` decisions are the foundation).
- The `#5`/`#8` slot-overrun reports are believed closed by the reservation model (WI-467/468); no deterministic repro was captured
