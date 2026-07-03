import { writable } from 'svelte/store'

// WI 794: whether the F1 help / how-to-play overlay is open. Single source of truth shared by the
// SpaceScene F1 handler (which also pauses the sim while open) and the HelpOverlay component's
// open/close controls. Transient — not persisted.
export const helpOpen = writable(false)
