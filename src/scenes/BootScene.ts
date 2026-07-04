import Phaser from 'phaser'

export class BootScene extends Phaser.Scene {
  constructor() {
    super({ key: 'BootScene' })
  }

  preload(): void {
    // Generated ship atlas (asset-harness, Z-Image clean stack). Frames: 'hauler', 'miner'.
    this.load.atlas('dwa_ships', 'assets/dwa_ships.png', 'assets/dwa_ships.json')
    // Generated station module atlas (asset-harness). Frames: 'hub', 'tank', 'habitat', 'solar', 'dock'.
    this.load.atlas('dwa_station', 'assets/dwa_station.png', 'assets/dwa_station.json')
    // Generated asteroid atlas (asset-harness). Frames: 'iron','ice','silicates','rare-metals','unknown'.
    this.load.atlas('dwa_asteroids', 'assets/dwa_asteroids.png', 'assets/dwa_asteroids.json')
    // Generated planet sprite (asset-harness). Single frame 'planet'.
    this.load.atlas('dwa_planet', 'assets/dwa_planet.png', 'assets/dwa_planet.json')
    // Generated spider-miner body/head sprite (asset-harness WI 813, Z-Image clean stack).
    // Radially-symmetric crusher hub; single frame 'autominer'. The articulated legs stay
    // procedural (WI 805-807) and pose over this body. Integration = WI 808.
    this.load.atlas('dwa_miner', 'assets/dwa_miner.png', 'assets/dwa_miner.json')
    // Generated spider-miner leg sprite (asset-harness WI 818). One whole-leg frame 'leg_segment'
    // (knuckle->drill, teeth inner edge); WI 817 draws it as a bendable rope per leg over the
    // procedural rig geometry, falling back to vector strokes when this atlas is absent.
    this.load.atlas('dwa_miner_leg', 'assets/dwa_miner_leg.png', 'assets/dwa_miner_leg.json')
    // Generated flame sprite (asset-harness vfx, additive on black) for the thruster plume.
    this.load.image('fx-flame', 'assets/fx_flame.png')
    // Generated thruster SFX (asset-harness audio: Stable Audio 3 -> ffmpeg). Loop burn bed +
    // ignition/shutdown one-shot transients layered on the rising/falling edge of thrust.
    this.load.audio('sfx-thruster', 'assets/sfx_thruster.ogg')
    this.load.audio('sfx-thruster-start', 'assets/sfx_thruster_start.ogg')
    this.load.audio('sfx-thruster-stop', 'assets/sfx_thruster_stop.ogg')
  }

  create(): void {
    this.scene.start('MainMenuScene')
  }
}
