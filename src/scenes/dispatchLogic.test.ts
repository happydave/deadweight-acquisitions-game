import { describe, it, expect } from 'vitest'
import { shipHasFreeMediumSlot, shipCarriesCharge } from './dispatchLogic'
import type { AttachmentPoint } from '../state/attachmentTypes'

let _shipSeq = 0
function slot(size: 'small' | 'medium', occupied: boolean): AttachmentPoint {
  return {
    id: 'id',
    size,
    payload: occupied ? { kind: 'net-store', maxNets: 12, currentNets: 12 } : null,
  }
}

function ship(
  shipState: string,
  x: number,
  y: number,
  slots: AttachmentPoint[],
  id?: string,
) {
  return { id: id ?? `ship-${++_shipSeq}`, shipState, x, y, attachmentPoints: slots }
}

// ── shipHasFreeMediumSlot ──────────────────────────────────────────────────

describe('shipHasFreeMediumSlot', () => {
  it('returns true when a medium slot is empty', () => {
    const s = ship('idle', 0, 0, [slot('medium', false)])
    expect(shipHasFreeMediumSlot(s)).toBe(true)
  })

  it('returns false when all medium slots are occupied', () => {
    const s = ship('idle', 0, 0, [slot('medium', true), slot('medium', true)])
    expect(shipHasFreeMediumSlot(s)).toBe(false)
  })

  it('returns false when there are no medium slots', () => {
    const s = ship('idle', 0, 0, [slot('small', false)])
    expect(shipHasFreeMediumSlot(s)).toBe(false)
  })

  it('ignores small slots when checking medium capacity', () => {
    const s = ship('idle', 0, 0, [slot('small', false), slot('medium', true)])
    expect(shipHasFreeMediumSlot(s)).toBe(false)
  })
})

// ── shipCarriesCharge (WI 840) ─────────────────────────────────────────────

describe('shipCarriesCharge', () => {
  const chargeSlot = (): AttachmentPoint => ({ id: 'c', size: 'small', payload: { kind: 'charge' } })

  it('returns true when any slot holds a charge payload', () => {
    const s = ship('idle', 0, 0, [slot('medium', false), chargeSlot()])
    expect(shipCarriesCharge(s)).toBe(true)
  })

  it('returns false when no slot holds a charge (scanner is not a charge)', () => {
    const s = ship('idle', 0, 0, [slot('small', false), { id: 'sc', size: 'small', payload: { kind: 'scanner' } }])
    expect(shipCarriesCharge(s)).toBe(false)
  })
})
