<!-- redoma:template-readme: this page presents the template. `npm run rename` replaces it with a starting README for your project, and from then on the file is yours. -->
<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/logo-light.svg" alt="Redoma" width="300">
</picture>

**A bell jar for your web server.**<br>
A TypeScript template for Cloudflare Workers and Linux, built to be driven by AI coding agents.

<a href="LICENSE"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/badge-license.svg" alt="license: MIT" height="24"></a>
<a href="package.json"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/badge-node.svg" alt="node: 22.18 or newer" height="24"></a>
<a href="wrangler.jsonc"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/badge-runtime.svg" alt="runtime: Cloudflare Workers" height="24"></a>
<a href="package.json"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/badge-dependencies.svg" alt="runtime dependencies: 0" height="24"></a>

</div>

<br>

*Redoma* is Portuguese for a glass bell jar: everything inside is visible, and nothing gets in or out except through it. Your app lives under the jar, in `sandbox/`. It reaches the outside world only through six capabilities declared in `deps/`. An engine you never have to read implements them, on Cloudflare and on your own Linux machine alike, and it is not even in your repository: `npm install` fetches it as the `redoma-engine` package, from this repository's [`engine` branch](https://github.com/Moljud-Open-Source/Redoma/tree/engine).

### What you get

- **A contract an agent reads in a minute.** `deps/` is nine short files of types and examples. That is the whole API.
- **No setup, anywhere.** Databases appear on first use, cron needs no config, files and secrets are one call. Nothing to create in a dashboard, no identifiers to paste.
- **Two ways to publish.** Connect the repository in the Cloudflare dashboard and push, or run one command. Both are first-class.
- **The same app on your own server.** One command installs it as a Linux service with its data on local disk.
- **A lock you control.** `npm run restrict on` confines the app, and the agent, to `sandbox/`. Only a person at a terminal can turn it off.
- **A repository with only your app in it.** `sandbox/`, `deps/` and a few config files. The engine is one npm package, pinned in `package-lock.json`, updated with `npm run update`.
- **Plain tools.** TypeScript end to end, no build step, no framework, no runtime dependencies. Node is the only prerequisite.

<br>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/diagram-dark.svg">
  <img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/engine/assets/diagram-light.svg" alt="The app in sandbox/ sits under a bell jar. The six capabilities declared in deps/ are the only way through the glass. The engine implements them on Cloudflare Workers and on Linux." width="760">
</picture>
</p>

## Quickstart

Press **Use this template** → **Create a new repository** on GitHub, clone your new repository and open a terminal in it. You need [Node.js](https://nodejs.org) 22.18 or newer. Nothing else.

```bash
npm install
```

```bash
npm run rename my-app
```

```bash
npm run dev
```

Open the address it prints. You should see a small link shortener that saves to databases. That is the example app, in `sandbox/`.

To publish, connect the repository in the Cloudflare dashboard (**Workers & Pages** → **Create application** → **GitHub**, same project name as `npm run rename`) and push; or run `npm run deploy`. The manual has the details.

> [!WARNING]
> The example has no login. Anyone who can reach a published copy can read and add notes. Add your own access control before you put anything private in it.

## What is in this repository

| Path | What it is |
|---|---|
| `sandbox/` | Your app: `main.ts`, its tests, and `public/` for the static frontend. |
| `deps/` | The contract: everything the app can use, as documented types. |
| `package.json` | The `npm run` commands and the engine (`redoma-engine`, from the `engine` branch). |
| `wrangler.jsonc` | Generated Cloudflare config. Commit it when `npm run test` changes it. |
| `tsconfig.json`, `.agents/redoma.md` | TypeScript settings and the rules for AI agents, both from the engine. |
| `README.md`, `AGENTS.md`, `CLAUDE.md` | Yours. |

## Manual

Everything else is in **[the manual](https://github.com/Moljud-Open-Source/Redoma/blob/engine/README.md)**, also in `node_modules/redoma-engine/README.md` once installed: publishing to Cloudflare, secrets, updating the engine, running on your own Linux server, restrict mode, known limitations and the full list of commands.

This `README.md` becomes yours: `npm run rename` swaps it for a short starting page for your project, and `npm run update` never touches it, nor your `AGENTS.md` and `CLAUDE.md`.

## License

[MIT](LICENSE). The license covers the template. Your own app is yours: keep, replace or remove the file as you see fit.
