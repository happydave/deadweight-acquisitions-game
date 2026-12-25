# Asset Attribution & Licensing

This project's **source code** is released into the public domain (see
[`UNLICENSE`](UNLICENSE)).

The bundled **sprite art** is generated and is not covered by that release. Its
licensing is documented here, and one step of it is unresolved.

## Generated sprite atlases

The in-game sprites in [`public/assets/`](public/assets/) are **AI-generated**,
not hand-drawn, via the "asset-harness" pipeline:

| Atlas | Contents |
|-------|----------|
| `dwa_ships` | player hauler, mining vessel |
| `dwa_station` | station modules (hub, tank, habitat, solar, dock) |
| `dwa_asteroids` | per-resource asteroids (iron, ice, silicates, rare-metals) + an `unknown` variant |
| `dwa_planet` | eight planet variants (`planet-0`..`planet-7`); one chosen per game from the world seed (WI 619) |
| `dwa_miner` | spider-miner body |
| `dwa_miner_leg` | spider-miner leg |

### Generation chain and licenses

| Component | Role | License |
|-----------|------|---------|
| [Z-Image Turbo](https://huggingface.co/Tongyi-MAI) (Alibaba Tongyi) | image generation engine | Apache 2.0 |
| Z-Image Fun ControlNet Union 2.1 | structure / angle control | Apache 2.0 |
| [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) (HR-matting) | background removal | MIT tag on the weights; training data under other terms (below) |

No LoRAs or finetunes are used. (ComfyUI orchestrates the pipeline; as the GPL
*tool* that runs the models it does not impose its license on the generated
output.)

**Effective license of the generated sprites: conditional.** The images come from
Apache 2.0 models, and that text is bundled at
[`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt). Their backgrounds were
removed by BiRefNet. Its weights are tagged MIT, but its author says that some of
its training data is under other terms
([issue #306](https://github.com/ZhengPeng7/BiRefNet/issues/306)). Whether
those terms reach an image it cut out is not settled, so all six atlases are
treated as **not cleared for commercial use or redistribution** until they are cut
out again without it.

*Corrected 2026-12-25: this file listed BiRefNet as MIT and the sprites as Apache
2.0, commercially redistributable.*

### Notes

- AI-generated images may not be copyrightable in some jurisdictions; this
  attribution is provided regardless.

## Generated audio (SFX)

The bundled sound effects in [`public/assets/`](public/assets/) are **AI-generated**
via the asset-harness audio pipeline:

| File(s) | Contents |
|---------|----------|
| `sfx_thruster.ogg`, `sfx_thruster_start.ogg`, `sfx_thruster_stop.ogg` | hauler engine — sustained burn loop + ignition / shutdown transients (re-rolled, WI 630) |

| Component | Role | License |
|-----------|------|---------|
| [Stable Audio 3 Medium](https://stability.ai) (Stability AI) | SFX generation | Stability AI Community License (free commercial use under $1M org revenue; outputs owned by the user; training data fully licensed) |
| bundled T5Gemma text encoder | prompt encoding | Gemma Terms of Use |

ffmpeg post (EBU R128 normalize, seamless-loop authoring, fades, ogg encode) adds no
license obligations. Provenance and revenue gate recorded in the asset-harness audio
gen log.

## Summary

- **Code** → Unlicense (public domain), `UNLICENSE`.
- **Generated sprite atlases** (`public/assets/dwa_*`) → conditional: Apache 2.0
  images, not cleared because of the background removal, as above.
- **Generated flame sprite** (`public/assets/fx_flame.png`) → Apache 2.0 (Z-Image,
  drawn on black, no background removal), license text in
  `licenses/Apache-2.0.txt`.
- **Generated audio** (`public/assets/*.ogg`) → Stability AI Community License
  (revenue-gated free commercial use), attributed above.
