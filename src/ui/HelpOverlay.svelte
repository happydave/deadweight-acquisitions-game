<script lang="ts">
  // WI 794: F1 help / how-to-play overlay. Toggled by the SpaceScene F1 handler (which also pauses
  // the sim while open) and by the controls here — all via the shared `helpOpen` store. When closed
  // a small "F1 Help" chip provides discoverability.
  import { helpOpen } from '../state/helpStore'

  function close(): void {
    helpOpen.set(false)
  }
  function open(): void {
    helpOpen.set(true)
  }
</script>

{#if $helpOpen}
  <!-- Full-screen backdrop captures pointer input so it does not reach the paused game canvas.
       Click-to-dismiss is a mouse convenience; keyboard close is the ✕ button and F1. -->
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="backdrop" on:click={close} role="presentation">
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="panel" on:click|stopPropagation role="dialog" tabindex="-1" aria-label="How to play">
      <div class="header">
        <span class="title">HOW TO PLAY</span>
        <button class="close-btn" on:click={close} aria-label="Close help">✕</button>
      </div>

      <div class="scroll">
        <p class="goal">
          Run a space-mining operation: mine asteroids for ore, sell it at your station for credits,
          and reinvest to expand the fleet. The game is paused while this help is open.
        </p>

        <h3>The core loop</h3>
        <ol>
          <li><b>Select an asteroid</b> — left-click it. Its panel opens on the right.</li>
          <li><b>Designate for Mining</b> — the dispatcher sends a hauler carrying an AutoMiner and
            deploys it onto the asteroid.</li>
          <li>The <b>AutoMiner mines ore</b> into cargo nets; a hauler <b>collects full nets</b> and
            returns to your station.</li>
          <li>Ore is unloaded into your <b>silo</b>; <b>sell it</b> from the station panel for
            credits.</li>
          <li><b>Reinvest</b> — buy more miners, docks, and upgrades to mine more at once.</li>
        </ol>

        <h3>Scanning</h3>
        <p>
          Select an asteroid and <b>Designate for Scanning</b> to reveal its composition and value
          before you commit — unscanned asteroids read “unknown — scan to assess”. Buy
          <b>Scanner Probes</b> at the station; a scanner-carrying hauler is sent to survey it.
        </p>

        <h3>Managing miners</h3>
        <p>Select a deployed AutoMiner to act on it:</p>
        <ul>
          <li><b>Resupply</b> — top up its cargo nets so it keeps mining.</li>
          <li><b>Repair</b> — restore its condition (needs Foundry capacity).</li>
          <li><b>Recover</b> — answer its beacon. Miners beacon when <i>net-starved</i>,
            <i>low-battery</i>, <i>stuck</i>, or <i>dark</i>; a hauler brings them home.</li>
        </ul>

        <h3>Cargo nets</h3>
        <p>
          Haulers collect full nets automatically. If a miner is recovered without all its nets, the
          leftovers drift free — select one and <b>Designate for Collection</b> to send a hauler.
        </p>

        <h3>Your station</h3>
        <ul>
          <li><b>Sell</b> ore from the silo for credits (prices recover over time).</li>
          <li><b>AutoMiner</b> / <b>Scanner Probe</b> — buy into station storage.</li>
          <li><b>Owned Dock</b> (fee-free) vs public docks (charge a fee) — more docks = more haulers
            unloading at once.</li>
          <li><b>Hangar</b> — services and repairs haulers; <b>Miner Slot</b> — storage for
            AutoMiners.</li>
          <li>Infrastructure: <b>Solar → Power</b>, <b>Propellant → Fuel/RCS</b>,
            <b>Foundry → Repair</b>.</li>
          <li><b>Auto-Designate</b> — let the station queue mining designations for you.</li>
        </ul>

        <h3>Controls</h3>
        <table class="keys">
          <tbody>
            <tr><td>Left-click</td><td>Select an asteroid, hauler, miner, or net</td></tr>
            <tr><td>Right / middle drag</td><td>Pan the camera</td></tr>
            <tr><td>W A S D / Arrows</td><td>Pan the camera</td></tr>
            <tr><td>F</td><td>Follow the selected entity</td></tr>
            <tr><td>Home</td><td>Recenter on your planet</td></tr>
            <tr><td>Esc</td><td>Clear the current selection</td></tr>
            <tr><td>F1</td><td>Open / close this help</td></tr>
            <tr><td>F9</td><td>Developer debug overlay</td></tr>
          </tbody>
        </table>

        <h3>Tips</h3>
        <ul>
          <li>Haulers burn fuel to fly and refuel at docks — keep enough docks for your fleet.</li>
          <li>AutoMiners run on battery; resupply and repair them before they go dark.</li>
          <li>Scan large or unknown asteroids first so you commit haulers to the richest ones.</li>
        </ul>
      </div>

      <div class="footer">Press <b>F1</b> or ✕ to close and resume.</div>
    </div>
  </div>
{:else}
  <button class="help-chip" on:click={open} aria-label="Open help (F1)">F1 Help</button>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(2, 5, 12, 0.72);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
  }
  .panel {
    background: rgba(5, 10, 20, 0.96);
    border: 1px solid #2a4a6a;
    border-radius: 6px;
    width: 560px;
    max-width: 92vw;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    font-family: monospace;
    color: #aaccee;
    box-shadow: 0 8px 40px rgba(0, 0, 0, 0.6);
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    border-bottom: 1px solid #1a3a5a;
  }
  .title {
    color: #44aaff;
    font-weight: bold;
    letter-spacing: 1px;
  }
  .close-btn {
    background: none;
    border: none;
    color: #6a8a9a;
    font-family: monospace;
    font-size: 15px;
    cursor: pointer;
  }
  .close-btn:hover {
    color: #cce0f0;
  }
  .scroll {
    overflow-y: auto;
    padding: 12px 16px;
    line-height: 1.5;
    font-size: 12.5px;
  }
  .goal {
    color: #cce0f0;
    margin: 0 0 12px;
  }
  h3 {
    color: #ffaa66;
    font-size: 12.5px;
    margin: 14px 0 6px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  ol, ul {
    margin: 0 0 6px;
    padding-left: 20px;
  }
  li {
    margin: 3px 0;
  }
  b {
    color: #cce0f0;
  }
  i {
    color: #ffdd88;
    font-style: normal;
  }
  .keys {
    width: 100%;
    border-collapse: collapse;
    margin: 2px 0 4px;
  }
  .keys td {
    padding: 2px 8px 2px 0;
    vertical-align: top;
  }
  .keys td:first-child {
    color: #ffdd88;
    white-space: nowrap;
    width: 130px;
  }
  .footer {
    padding: 8px 14px;
    border-top: 1px solid #1a3a5a;
    color: #7a8a99;
    font-size: 11px;
  }
  .help-chip {
    position: fixed;
    bottom: 10px;
    left: 10px;
    background: rgba(5, 10, 20, 0.85);
    border: 1px solid #2a4a6a;
    border-radius: 4px;
    color: #6a8a9a;
    font-family: monospace;
    font-size: 11px;
    padding: 4px 9px;
    cursor: pointer;
    z-index: 60;
  }
  .help-chip:hover {
    color: #cce0f0;
    border-color: #44aaff;
  }
</style>
