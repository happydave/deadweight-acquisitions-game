import type { AttachmentPoint } from '../state/attachmentTypes'

// Pure slot-capability predicates over a structural ship shape (no Phaser dependency), used by
// the value-based dispatcher's capability check (SpaceScene.shipCapabilityFor) and other scene
// call sites. The former nearest-idle *selectors* (selectDispatchTarget / selectHaulerForDesignation
// / selectScanHauler / selectDeployTarget) were removed in WI 781 — the WI 756 value assignment
// (and designation-driven deployment) superseded them, leaving no production caller.

export interface SlottedShip {
  readonly id: string
  readonly shipState: string
  readonly x: number
  readonly y: number
  readonly attachmentPoints: AttachmentPoint[]
}

export function shipHasFreeMediumSlot(ship: SlottedShip): boolean {
  return ship.attachmentPoints.some(ap => ap.size === 'medium' && ap.payload === null)
}

export function shipHasFreeSmallSlot(ship: SlottedShip): boolean {
  return ship.attachmentPoints.some(ap => ap.size === 'small' && ap.payload === null)
}

export function shipCarriesScanner(ship: SlottedShip): boolean {
  return ship.attachmentPoints.some(ap => ap.payload?.kind === 'scanner')
}

export function shipCarriesCharge(ship: SlottedShip): boolean {
  return ship.attachmentPoints.some(ap => ap.payload?.kind === 'charge')
}
