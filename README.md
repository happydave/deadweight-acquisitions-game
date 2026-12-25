# Deadweight Acquisitions

A web-based space mining, resource gathering, and logistics game. You work as a contractor for Deadweight Acquisitions Corp — a company that measures its workers in tonnage.

Built with Phaser 3, Svelte 5, TypeScript, and Vite 8. Runs entirely in the browser; no backend required.

## Requirements

- Docker
- Make

## Development

```bash
make install   # install dependencies
make dev       # start dev server at http://localhost:5173
```

## Other Targets

```bash
make build     # production build → dist/
make compile   # TypeScript type-check (no emit)
make test      # run unit tests (Vitest)
make clean     # remove node_modules/ and dist/
```

## License

- **Code** is released into the public domain — see [`UNLICENSE`](UNLICENSE).
- **Bundled sprite atlases** (`public/assets/dwa_*`) are AI-generated, and their
  license is **conditional**: the images come from Apache 2.0 models, but the step that
  removed their backgrounds is not cleared. See [`ASSETS.md`](ASSETS.md), which also
  covers the other generated assets.
