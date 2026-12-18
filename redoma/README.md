# Redoma manual

The manual for the commands of [Redoma](https://github.com/MateusMoutinhoOrg/Redoma), the template this project is built with. This `redoma/` folder belongs to the template: `npm run update` replaces it. The `README.md`, `AGENTS.md` and `CLAUDE.md` at the root of the project are yours, and the update never touches them.

## The four folders

- `sandbox/` is your app, and the only place an agent writes by default. `main.ts` is the entry point, `public/` holds the static frontend (plain HTML, CSS and JavaScript), and tests sit next to the code as `*.test.ts`.
- `deps/` is the contract: type declarations with documentation and examples for everything the app can use. There is no `docs/` folder; these files are the docs.
- `engine/` implements `deps/` and runs the app. You should never need to open it.
- `scripts/` has one file per command below.

The template also keeps its documentation out of your way: this manual in `redoma/`, and its rules for AI agents in `.agents/redoma.md`, with an identical copy in `.claude/rules/redoma.md` that Claude Code loads on its own. Your own instructions for agents go in the root `AGENTS.md`.

## Step by step

### 1. Create your repository

On GitHub, press **Use this template** → **Create a new repository**. It can be private. Clone it to your computer and open a terminal in its folder.

### 2. Install and name it

```bash
npm install
```

```bash
npm run rename my-app
```

`rename` puts your project's name everywhere it is needed. The first time, it also swaps the template's `README.md` for a short starting page for your project and puts the name in the title of `AGENTS.md`; both files are yours to rewrite. Use lowercase letters, digits and dashes. Do it now: renaming a published app later creates a new, empty one.

### 3. Run it on your computer

```bash
npm run dev
```

It uses the first free port from 3000 upward and prints the address. It reloads when you save a file in `sandbox/`. Stop it with Ctrl+C. What the app stores goes to the `.data/` folder.

### 4. Check your work

```bash
npm run test
```

It checks types, runs the restrict gates if the lock is on, and runs the tests in `sandbox/` against the real local runtime. If it prints `✓ All good`, the work is ready. Agents run this before they say they are done.

### 5. Publish to Cloudflare

There are two ways. Pick one; you can switch later.

**A. Connect the repository in the dashboard (no command line login)**

1. Push your repository to GitHub.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **Workers & Pages** and select **Create application**.
3. Select **GitHub**, authorize Cloudflare if it asks, and pick your repository.
4. For the project name, type the same name you gave `npm run rename`. Leave the build command empty and keep the deploy command it suggests (`npm run deploy` or `npx wrangler deploy`; both work).
5. Select **Save and Deploy**. When it finishes, the page shows your app's address.

From then on, every push to your main branch publishes the app. Cloudflare runs the same checks as `npm run deploy` before it deploys, so a push that would fail `npm run test` on types or on the restrict lock is not published.

**B. From your terminal**

```bash
npm run deploy
```

The first time, it opens a browser so you can log in to Cloudflare. Then it checks the app, publishes it and prints the address. For unattended use, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment instead of logging in.

To check everything without publishing (no login needed):

```bash
npm run deploy:check
```

A free Cloudflare account is enough. One exception: an app that uses `files` needs R2 turned on for the account (dashboard → **R2** → finish the one-time setup). Apps that do not use `files` need nothing.

### 6. Secrets

A secret is an API key or token your app needs. The app reads it with `deps.secrets.get("NAME")`. You set it; an agent never does.

```bash
npm run secret set NAME
```

It asks for the value at a hidden prompt (it never appears on screen, in your shell history or in a chat), saves it on this machine, and tells you exactly where else it went.

A secret has to be set in each place the app runs:

| Where the app runs | How to set the secret there |
|---|---|
| Your computer (`npm run dev`) | `npm run secret set NAME` |
| Cloudflare, published from your terminal | The same command sends it to Cloudflare too when the terminal is logged in. It says so. |
| Cloudflare, published through Git | In the dashboard: **Workers & Pages** → your app → **Settings** → **Variables and Secrets** → **Add** → type **Secret** → enter the name and value → **Deploy** |
| A Linux server | `npm run secret set NAME` on that server |

Secrets added in the dashboard stay there through every later deploy, from either way of publishing. Tests never use real secrets; each test supplies its own made-up values.

```bash
npm run secret list
```

```bash
npm run secret remove NAME
```

`list` shows names only, never values. If the app asks for a secret that is not set, the error names the secret and repeats these instructions.

### 7. Update the template

```bash
npm run update
```

It downloads the latest version of this template and replaces `engine/`, `deps/`, `scripts/` and the other files the template owns: this `redoma/` folder, the agent rules (`.agents/redoma.md` and `.claude/rules/redoma.md`), `tsconfig.json` and `.gitignore`; `package.json` is merged. It never touches `sandbox/`, or your `README.md`, `AGENTS.md` and `CLAUDE.md`. It refuses to run while those files have uncommitted changes, shows what will change, asks you to confirm, and then tells you whether your app still passes. Run it yourself; agents are told not to.

A project created before this layout is converted once, by its first update, which says what it did. The root `REDOMA.md` is removed, because the manual now lives here. `AGENTS.md`, which used to be the template's copy of the agent rules, becomes a short starting page that points to `.agents/redoma.md`. A link to `REDOMA.md` in your `README.md` is pointed here. An even older project, with the manual inside its `README.md`, keeps its title and what it wrote between the `redoma:project` markers.

### 8. Run it on your own Linux server

The same app runs on a Linux machine with systemd, with all its data on that machine's disk.

```bash
npm run service:install
```

It installs a service on port 3000 that restarts on failure and starts on boot. Give a port (`npm run service:install 8080`) or a range to take the first free port in it (`npm run service:install 3000:3100`).

```bash
npm run service:status
```

```bash
npm run service:remove
```

To have the server follow your repository, install the watcher. Every 60 seconds (or the number you give) it pulls new commits and restarts the service:

```bash
npm run watcher:install
```

```bash
npm run watcher:remove
```

Things to know:

- No `sudo` is involved. If you run a command with `sudo` by mistake it refuses, because root-owned files in the project would break every later command. To keep the service running after you log out, one administrator command may be needed once; `service:install` prints it if so.
- The service listens on all network interfaces over plain HTTP. For HTTPS, put a reverse proxy (Caddy, nginx) or a Cloudflare Tunnel in front of it. A proxy on the same machine is trusted to report the visitor's address and `https`.
- Secrets are not in the repository. Set them on the server too.
- For a private repository, the server needs its own access to it (a deploy key) for the watcher to pull.

## Where your data lives

- On Cloudflare: databases are SQLite-backed Durable Objects, files are in an R2 bucket named after your app. Both are created automatically.
- On your computer and on a Linux server: everything is in the `.data/` folder inside the project. **That folder is what you back up.** Stop the service before copying it. `.data/` and the secrets file `.dev.vars` are never committed.

## Restrict mode

By default the sandbox is open: it may import npm packages, and agents are only *asked* to stay inside `sandbox/`. Locking it is your decision.

```bash
npm run restrict on
```

```bash
npm run restrict status
```

```bash
npm run restrict off
```

With the lock on:

1. **Imports.** `dev`, `test`, `deploy`, Cloudflare's builds and the Linux service refuse sandbox code that imports anything other than files in `sandbox/` and `deps/`. Dynamic `import()`, `require`, `eval`, `new Function`, `.constructor` tricks and `globalThis`/`self` are refused too.
2. **Globals.** Every global the sandbox touches is checked against the list in `deps/globals.ts`. There is no `fetch`, no `process`, no bindings: only the JavaScript language, that list, and `deps`.
3. **The agent.** Claude Code is denied edits to `engine/`, `deps/`, `scripts/`, the root configuration, its own settings and the lock itself, and denied running the `restrict`, `secret` and `update` commands.

`restrict off` asks for confirmation at a terminal, so an agent cannot switch it off. `restrict status` also tells you if a protected file changed since you locked.

Be clear about what this is: **a strong guardrail, not a security boundary.** An agent with unrestricted shell access can still change files with ordinary shell commands, outside Claude Code's edit tools. Other agents ignore Claude Code's settings entirely; only gates 1 and 2 cover them. If you need a real boundary, use the operating system: run the agent in a container or virtual machine that only mounts `sandbox/` for writing, as a separate user without write permission to the rest of the project, or with your agent's own OS-level sandbox (Claude Code has one for shell commands).

## Known limitations

- **No login.** There is no authentication capability in this version. Anything you publish is public until you build access control into your app.
- **Linux runs Cloudflare's local runtime.** The service runs the same Worker under `workerd` through Wrangler, which Cloudflare documents for development and testing. Redoma puts its own front door before it and never exposes the runtime's maintenance endpoints, but expect roughly 300 MB of memory, and treat it as a single-machine setup.
- **Cloudflare's free plan.** 100,000 requests a day, 10 ms of CPU per request and per cron run (waiting on a database or the network is free), 50 outbound `http` calls per request, 5 GB of database storage. An app that uses `cron` takes one of the account's five Cron Triggers.
- **Databases.** Integers beyond ±2^53 lose precision when read. There are no `BEGIN`/`COMMIT`; use `batch`. Each database is limited to 10 GB.
- **Cron.** Minute precision, UTC. A run that fails is not retried, and minutes missed while the app was down are not made up.
- **Files.** Need R2 enabled on the Cloudflare account. `list` returns at most 1000 entries.
- **Renaming is a new identity.** After `rename`, a published app becomes a new app with empty data, and local data stays under the old name.
- **Preview deployments for other branches** are not set up; only the production branch is covered.
- **`wrangler.jsonc` is generated.** Do not edit it. Custom domains and similar settings are made in the Cloudflare dashboard and survive deploys.
- **If a Cloudflare build fails on `npm ci` with "out of sync"**, your npm is newer than the builder's. Add your npm version to `package.json` as `"packageManager": "npm@<version>"`.
- Developed and tested on Linux. The service commands are Linux-only.

## Commands

| Command | What it does |
|---|---|
| `npm run rename NAME` | Rename the project everywhere it is named. |
| `npm run dev` | Run locally on the first free port from 3000 and print the address. |
| `npm run test` | Check types, run the restrict gates if on, run the sandbox tests. |
| `npm run deploy` | Check, publish to Cloudflare, print the address. |
| `npm run deploy:check` | Check and build only. Publishes nothing. |
| `npm run secret set NAME` | Store a secret on this machine and, when logged in, on Cloudflare. |
| `npm run secret list` | Show secret names. Never values. |
| `npm run secret remove NAME` | Delete a secret. |
| `npm run restrict on` / `off` / `status` | Lock the app into `sandbox/`, unlock it, or inspect the lock. |
| `npm run update` | Bring `engine/`, `deps/`, `scripts/` and the template's other files up to date. |
| `npm run service:install [PORT or FROM:TO]` | Install the app as a systemd service (default port 3000). |
| `npm run service:remove` | Remove the service. |
| `npm run service:status` | Show whether it runs, its port and recent log lines. |
| `npm run watcher:install [SECONDS]` | Pull new commits and restart the service every SECONDS (default 60). |
| `npm run watcher:remove` | Remove the watcher. |

Every command prints one line when it succeeds. When it fails it says what went wrong, where, and what to do next. Full tool output is kept in `.wrangler/redoma/` for whoever needs it.

Changing the template itself? Run `node engine/selftest/run.ts` afterwards: it drives every command against a fixture app that uses every capability.

## License

[MIT](LICENSE). The license covers the template. Your own app is yours: keep, replace or remove the file as you see fit.
