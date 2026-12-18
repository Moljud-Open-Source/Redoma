# Redoma engine

This is the `engine` branch of Redoma: the npm package `redoma-engine` that every Redoma project installs from here. Projects start from the `main` branch, which holds only the app (`sandbox/`), the contract (`deps/`) and a few config files. The manual is `README.md`.

- `src/` is the Node side, in TypeScript with erasable syntax only. Projects run `dist/`, compiled from it: after any change to `src/`, run `npm run build` and commit `dist/` too. Never edit `dist/` by hand.
- `worker/` is the Worker, bundled by Wrangler from TypeScript. `deps/` is the contract, `template/` the files `npm run update` copies into projects.
- Before reporting work as done: `npm run build`, `npm run check` and `npm run selftest`.
- Every push here reaches every project on its next `npm run update`. Keep `deps/` backwards compatible unless the user asks otherwise.
