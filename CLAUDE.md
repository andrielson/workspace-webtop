# Agent guidelines

This file provides guidance to coding agents working with code in this repository.

## Repository state

This is a GitHub template for Bun-based DevOps projects (created with `bun init`, Bun v1.4.2). There is no application entry point — `index.ts` was intentionally removed; the product is the Workspace image built by `src/Dockerfile` (see **Workspace image**). The quality tooling is prewired: Biome and Prettier with strict ownership, ShellCheck, `tsc`, a test suite of two (see **Testing**), Husky hooks (activated by `bun install`), continuous integration (`.github/workflows/ci.yml`), automated releases (semantic-release, `release.config.js`; see **Releases**), automated dependency updates (Renovate, `renovate.json`), and the agent tooling described below. The `.husky/*.ts` hooks count as TypeScript inputs, so `bun run typecheck` covers them like every other file.

## Workspace image

`src/Dockerfile` builds the Workspace image — the Webtop image plus a working Embedded Docker and an SSH server — from the `src/` context. `README.md` covers the build and the compose posture the image needs; `docs/adr/` records why the Embedded Docker keeps its data under `/config`. Use the terms of `GLOSSARY.md`.

- The Webtop image is supervised by s6-overlay, and this repository adds services to its tree under `src/s6-overlay/s6-rc.d/<service>/`. A service keeps its logic in `run.sh`, a file ShellCheck and Prettier cover.
- s6 requires a longrun's entry point to be named `run`: that file is a two-line shim that execs `run.sh`, and the one shell file `lint:sh` cannot see. A oneshot has no `run`: its `up` file names its `run.sh`.
- Both use the absolute path `/etc/s6-overlay/s6-rc.d/<service>/run.sh`: s6 copies only `run` into its compiled database, so a path relative to the script does not resolve.
- A service starts at boot only with an empty file of its name in `src/s6-overlay/s6-rc.d/user/contents.d/`. The unit suite checks every service in the tree against this contract.
- `tests/fixtures/docker-compose.yml` is the runtime posture above as the container suite runs it — `privileged: true`, a named volume at `/config`, port 22 published ephemerally on the loopback — and the reference the README's compose snippet renders.
- To check the image by hand, use a uniquely named throwaway container with its own named volume, and remove both afterwards: `docker run --detach --name <name> --privileged --mount type=volume,source=<name>-config,target=/config --publish 127.0.0.1::22 workspace-webtop:local`. Never touch the Workspace containers that are running on the host.

## Commands

- `bun install` — install dependencies (also activates the git hooks, via the `prepare` script)
- `bun run <file>` — run a script directly
- `bun test` — run both suites; `bun test tests/unit` for the unit suite alone, `bun test tests/container` for the container suite alone, `bun test -t "<name>"` for one test
- `bun run lint` / `bun run lint:fix` — Biome check (TS family), with and without auto-fix
- `bun run lint:sh` — ShellCheck over the tracked shell scripts
- `bun run lint:compose` — validate the Compose fixture (`docker compose config --quiet`, client-side)
- `bun run format` / `bun run format:check` — Prettier write/check (markdown, YAML, shell, Dockerfile)
- `bun run typecheck` — `tsc --noEmit`
- `bun run agents:generate` / `bun run agents:check` — regenerate the per-agent configuration from `.rulesync/` (rules, skills, MCP, permissions), and verify the generated files are up to date
- `bun build <entry.ts|entry.html|entry.css>` — bundle
- `docker build --tag workspace-webtop:local src` — build the Workspace image (context: `src/`)

## TypeScript strictness (tsconfig.json)

- `strict` and `noUncheckedIndexedAccess` are on — indexing an array/map yields `T | undefined`.
- `verbatimModuleSyntax` is on — type-only imports must use `import type { ... }`.
- `allowImportingTsExtensions` is on — relative imports may include the `.ts` extension.

## Code style (Biome, `biome.json`)

- Single quotes (JSX included), semicolons omitted (`asNeeded`), 2-space indent, 120-column lines.
- Imports are auto-organized into blank-line-separated groups, in order: `bun:*` → `node:*` → packages → aliases → relative paths.
- `package.json` keys are kept sorted (`useSortedPackageJson`).

`bun run lint:fix` and the pre-commit lint-staged fixers correct style automatically, but matching it upfront avoids churn.

## Testing

`bun test` runs two suites; the commands are under **Commands**. Consult the `tdd` skill before adding a test.

- **Unit** (`tests/unit/`) needs no Docker and runs in the pre-commit hook and in CI: the test helpers, the image sources read as files, `init-ssh-host-keys/run.sh` and `scripts/release-image.sh` under PATH shims, `commitlint.config.js` through its own CLI, and the Renovate rules against the pins they must cover.
- **Container** (`tests/container/`) builds the image and runs it through `tests/fixtures/docker-compose.yml`: the image contract, the Embedded Docker as `abc`, persistence across a Restart and a Recreation, the SSH server and the host keys. It stays outside the hooks because it builds an image; CI runs it in the **Test suite** job (see **Continuous integration**). Without Docker it skips with a visible notice; under `CI` the same condition throws, so a required check never passes with everything skipped.

How the suites are written:

- Test at a seam, and take every expected value from the repository — `src/`, the ADRs, the README — rather than writing it a second time. The readers in `tests/helpers/` turn those files into the values the tests assert against.
- Drive Docker as an argument vector interpolated into Bun Shell, one argument per element. A `--format` template rides a variable: written as template text, Bun Shell parses its `{{ … }}` as its own syntax.
- The test stack takes its name per worktree from `tests/.env`, written by `tests/helpers/compose-project.ts`, and every name a test makes up derives from it. Resolve ports at run time, on every use: the published SSH port is ephemeral and changes at every start of the Workspace container.
- Run a shell script under test with a stand-in first on `PATH` that records its argv. The technique reaches what a script calls through `PATH`: `init-ssh-host-keys/run.sh` names its key directory by a fixed absolute path, so the container suite proves its other branches with the real tools.
- The SSH tests run the host's `ssh` with `-F /dev/null` and a throwaway `known_hosts`, so a personal configuration cannot change what they prove. Space refused logins: OpenSSH's `PerSourcePenalties` drops a source address after a few, and every `ssh-keyscan` connection costs as much as a refusal.
- `bun test tests/container --test-name-pattern "<name>"` runs one container test on its own, except the two persistence tests, which build on the Embedded Docker tests.

## Bun over Node.js

Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.

### APIs

- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.
- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.
- `Bun.redis` for Redis. Don't use `ioredis`.
- `Bun.sql` for Postgres. Don't use `pg` or `postgres.js`.
- `WebSocket` is built-in. Don't use `ws`.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

### Frontend

Use HTML imports with `Bun.serve()`. Don't use `vite`. HTML imports fully support React, CSS, Tailwind.

Server:

```ts#index.ts
import index from "./index.html"

Bun.serve({
  routes: {
    "/": index,
    "/api/users/:id": {
      GET: (req) => {
        return new Response(JSON.stringify({ id: req.params.id }));
      },
    },
  },
  // optional websocket support
  websocket: {
    open: (ws) => {
      ws.send("Hello, world!");
    },
    message: (ws, message) => {
      ws.send(message);
    },
    close: (ws) => {
      // handle close
    }
  },
  development: {
    hmr: true,
    console: true,
  }
})
```

HTML files can import .tsx, .jsx or .js files directly and Bun's bundler will transpile & bundle automatically. `<link>` tags can point to stylesheets and Bun's CSS bundler will bundle.

```html#index.html
<html>
  <body>
    <h1>Hello, world!</h1>
    <script type="module" src="./frontend.tsx"></script>
  </body>
</html>
```

With the following `frontend.tsx`:

```tsx#frontend.tsx
import React from "react";
import { createRoot } from "react-dom/client";

// import .css files directly and it works
import './index.css';

const root = createRoot(document.body);

export default function Frontend() {
  return <h1>Hello, world!</h1>;
}

root.render(<Frontend />);
```

Then, run index.ts

```sh
bun --hot ./index.ts
```

For more information, read the Bun API docs in `node_modules/bun-types/docs/**.mdx`.

## Agent skills

All skills live in `.agents/skills/`, so every agent this repository is configured for sees them. Most are third-party and installed by the `skills` CLI: the `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`; the workflow docs in `docs/agents/` describe how those skills are configured here) and `gh` (GitHub CLI invocation patterns: `--json` structured output, pagination limits, search vs. list, `gh api` fallbacks). `deepwiki` (third-party repo research; see Conventions) is maintained by hand. rulesync mirrors the skills into the agents that do not read `.agents/skills/` (see Conventions).

### Issue tracker

Issues are tracked in GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root, created lazily when terms or decisions actually get resolved. See `docs/agents/domain.md`.

## Continuous integration

`.github/workflows/ci.yml` has four jobs, all with Bun taken from the `packageManager` field in `package.json` except **Release**, which runs on Node:

- **Changed paths** diffs the commit range of the event and gates **Hygiene** and **Test suite**. **Hygiene** runs unless only documentation changed (`README.md`, `GLOSSARY.md`, `docs/`). **Test suite** runs only when `src`, `tests`, the workflow, the dependency manifests (`package.json`, `bun.lock`) or the release tooling the unit suite reads (`renovate.json`, `commitlint.config.js`, `scripts/release-image.sh`) changed, and only on a pull request that is not a draft or on a manual dispatch — never on a push to `main`.
- **Hygiene** is the gates of the pre-commit hook run over the whole repository, plus the Compose schema check (`bun run lint:compose`) and, on a pull request, commitlint on its title. ShellCheck comes from a release tarball pinned in the workflow: the runner's apt package is older than the README requires.
- **Test suite** is `bun test` — both suites, the container suite included — with one full retry, after warming the build cache from the latest release of the image on GHCR.
- **Release** runs on a push to `main` or a manual dispatch, never on a pull request. It reads the results of the gates instead of depending on them plainly, since each is skipped by design: it publishes when **Changed paths** succeeded and neither gate failed.

When a gate is added to the pre-commit hook, add it to the **Hygiene** job too, and the other way around: the hook protects commits, the workflow protects what bots and other people push. The exception is commitlint, which has no counterpart in a hook: a hook sees commit messages, and the pull request title is what the squash merge turns into the commit. When the suites start reading a file outside `src/` and `tests/`, add its path to the tests gate of the **Changed paths** job.

## Releases

Versions come from the conventional commits on `main`, and no file carries one: `semantic-release` (`release.config.js`) derives each. The decision and its reasons are in `docs/adr/0003-conventional-commit-versioning-via-semantic-release.md`.

- Work lands through a pull request with a conventional-commit title, squash-merged: the title becomes the commit, and **Hygiene** checks it with commitlint (`commitlint.config.js`). `feat` releases a minor, `fix` a patch and a breaking change a major; anything else releases nothing.
- On a push to `main`, the **Release** job runs semantic-release, which calls `scripts/release-image.sh <X.Y.Z>` to build and push the Workspace image to `ghcr.io/andrielson/workspace-webtop` as `vX.Y.Z` and `latest`, then pushes the git tag and opens the GitHub Release. The image push runs in `prepare`, before the tag: a failed build leaves no tag behind.
- Releases come only from that job: the version, the git tag and the GitHub Release are its to create. `release.config.js` stays without `@semantic-release/git` and `@semantic-release/npm`, so no release commit goes to `main` and the release notes live in the GitHub Release.
- The job runs semantic-release and `@semantic-release/exec` from exact `npx --package` pins on a Node it sets up itself. They stay out of the dependency tree, and this is the one place where something runs on Node rather than Bun.

## Dependency updates

Renovate keeps dependencies current through `renovate.json` (the Mend-hosted GitHub App; cadence and grouping are described in the README). Routine version bumps are therefore not done by hand: merge the Renovate PRs instead.

- The Webtop image is followed by the digest of its reference: every upstream build arrives as a PR typed `fix`, so the merge publishes a patch release, and the PR merges by itself once CI is green.
- Minor, patch and lock file maintenance PRs merge themselves once CI is green, by squash. Majors and everything else need a manual merge, after the usual checks.
- The tooling pinned in the workflow — ShellCheck, semantic-release, its exec plugin and the Node that runs them — keeps a PR of its own and is merged by hand. A unit test fails when a version literal in the workflow has no manager in `renovate.json`.
- The `$schema` URL in `biome.json` carries the `@biomejs/biome` version. Renovate keeps both in the same PR; when bumping Biome by hand, bump the `$schema` in the same change.
- `packageManager` (Bun) is a dependency like any other. CI and Renovate both install the Bun it declares, so a `packageManager` bump is tested with the new version.
- The dependency dashboard is off on purpose: issues are the request surface for agent triage (see `docs/agents/issue-tracker.md`), and the dashboard would add a bot-authored issue to every triage.

## Claude Code specifics

`.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc` (permissions and the enabled `claude-md-management` plugin). When Claude Code offers to change it — enabling a plugin, adding a permission — mirror the change in `.rulesync/permissions.jsonc` instead, so every agent stays in step; Claude Code-only personal settings belong in `.claude/settings.local.json`, which rulesync does not manage.

Claude Code does not read `.agents/skills/`, so rulesync mirrors the skills installed there into `.claude/skills/`: treat that directory as generated in full. The same goes for `CLAUDE.md` — do not edit it in place even when a plugin or command offers to update it.

## Conventions

- Write everything the agent produces in English, regardless of the language the user speaks in the conversation (e.g., Portuguese). This covers code, code comments, documentation and any other files added to the repo, commit messages, GitHub content created via `gh` (issues, issue comments, pull request descriptions, review comments), written plans and design/spec documents produced before or during implementation, and any other generated artifact or written output. Only direct conversational replies in chat may mirror the user's language.
- Always use the long format for command arguments (e.g., `docker compose --file ... --project-name ...`, not `-f`/`-p`) — it is easier to read for someone unfamiliar with the options. This covers shell commands in general, including `RUN` statements in Dockerfiles and the shell scripts of projects derived from this template. Where a tool has no long options (e.g., BusyBox utilities in Alpine-based images), short flags are fine — leave a comment saying so.
- In Docker Compose files, prefer the long syntax too: volumes as `type:`/`source:`/`target:` entries and ports as `target:`/`published:`, not the `- source:target` or `- host:container` shorthand.
- Prefer nested `.gitignore` files (e.g., `tests/.gitignore`) instead of including everything in the root `.gitignore`.
- Keep `README.md` current. Whenever the project is modified, check whether the README still reflects reality — objective, architecture, setup commands, tests — and update it in the same change whenever it does not.
- Lint, formatting and type checking are enforced by two formatters with strict ownership plus `tsc`. Biome owns the TS family (`ts`, `tsx`, `js`, `jsx`, `json`, `jsonc`) via `bun run lint` (check) and `bun run lint:fix` (auto-fix); Prettier owns Markdown (`md`, `markdown`), YAML (`yaml`, `yml`, `cff`), shell and Dockerfile via `bun run format` (write) and `bun run format:check`, using `prettier-plugin-sh` (policy in `.prettierrc`); `bun run typecheck` runs `tsc --noEmit`. The two formatters must never own the same file — `.prettierignore` excludes the Biome-owned extensions so a repo-wide Prettier run never crosses the boundary, and `biome.json` turns the Biome formatter off for Markdown and YAML (`markdown.formatter.enabled` and `yaml.formatter.enabled` are `false`) so a repo-wide Biome run never crosses it the other way.
- Biome has precedence over Prettier: Prettier is only used for file types Biome cannot handle. Markdown and YAML are the one exception, and it is deliberate: Biome can format both, but its support is still listed as in progress upstream and its Markdown formatter does not parse frontmatter by default, so both stay with Prettier and the two switches above stay off. Revisit only when Biome marks the support as stable. Whenever a file type moves from one tool to the other, move it everywhere in the same change — `biome.json`, `.prettierignore`, `.lintstagedrc.json`, `.vscode/settings.json` and the docs describing the split (this file and `README.md`).
- Never turn Biome's Markdown formatter back on without enabling `markdown.parser.frontmatter` first. Biome does not parse frontmatter by default, so the YAML between the `---` lines is read as Markdown and rewritten: a nested `metadata:` block becomes a null key plus top-level siblings, which breaks agent skill files (`SKILL.md`). `bunx biome migrate` does not enable it on its own (`biome migrate prettier` does; see biomejs/biome#13267 and #13570), so a configuration that migrates cleanly can still rewrite frontmatter.
- Git hooks run through Husky and activate themselves: the `prepare` lifecycle script runs on every `bun install` and points `core.hooksPath` at `.husky/_`, so a fresh clone needs zero manual setup. Escape hatches: `git commit --no-verify` skips a hook once, `HUSKY=0` disables Husky entirely. Hook logic is always written in TypeScript executed by Bun. Because Husky runs hook files through `sh` (a Bun shebang would not be honored), every extensionless hook under `.husky/` is a minimal shell shim delegating to its sibling `.ts` implementation — `exec bun "$(dirname -- "$0")/<hook>.ts" "$@"` — which is the only place Biome and `tsc` see the hooks (`tsconfig.json` includes `.husky/` explicitly because TypeScript's `**` skips dot-directories; `biome.json` mirrors the include); new hooks must follow this shape. To run subprocesses, hooks use the Bun Shell — `import { $ } from "bun";` — whenever possible, in preference to `Bun.spawn`. Three hooks exist: `pre-commit` runs lint-staged first — the fixers in `.lintstagedrc.json` (Biome and Prettier on staged files, re-staging whatever changed; blocking verifiers deliberately stay out of lint-staged because it runs glob groups concurrently and a checker racing a writer is not deterministic) — then the gates: ShellCheck on staged shell files, a check that the rulesync-generated agent files are up to date, and the full type check; `post-checkout` and `post-merge` rerun `bun install` unconditionally (a no-op install is sub-second, and file checkouts can also restore dependency manifests from another commit).
- Whenever information about a third-party project is needed (APIs, CLI, runtime behavior, releases, internals), research it through the `deepwiki` MCP against that project's GitHub repository (e.g., Bun via `oven-sh/bun`). The `deepwiki` skill in `.agents/skills/deepwiki/` describes the workflow. The MCP server itself is installed at user level and is not declared by this repository (`.rulesync/mcp.jsonc` is empty on purpose), so it is available in every project of the user who installed it.
- Instruction files and permissions are generated by [rulesync](https://github.com/dyoshikawa/rulesync) from `.rulesync/`: the rules in `.rulesync/rules/` become the instruction files (`CLAUDE.md`, `AGENTS.md`, `.junie/AGENTS.md`), and `.rulesync/permissions.jsonc` becomes the permission configuration of the agents listed in `rulesync.jsonc`. Never edit a generated file by hand — `bun run agents:generate` overwrites it, and the pre-commit gate rejects stale output. Change the source instead, then run `bun run agents:generate`: a rule file under `.rulesync/rules/` (numeric prefixes fix the order, which is lexicographic), a permission or Claude Code setting in `.rulesync/permissions.jsonc`, or an agent in the `targets` list of `rulesync.jsonc`. Declare MCP servers in `.rulesync/mcp.jsonc` and list the `mcp` feature for the target; none is declared today because servers are installed at user level. rulesync never deletes a generated file, and a key dropped from a source is not removed from its output: `.claude/settings.json` keeps it and `agents:check` still passes. Retiring something is therefore manual — delete the leftover by hand (for `.claude/settings.json`, delete the file and regenerate). `.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc`; when Claude Code offers to change it, mirror the change there instead, and keep Claude Code-only personal settings in `.claude/settings.local.json`, which rulesync does not manage.
- `.agents/skills/` is the single canonical skills directory. OpenCode and ZCode read it directly, and so does Junie according to the rulesync documentation; Claude Code does not. A second rulesync run, configured in `rulesync.agents-skills.jsonc`, mirrors the skills as plain copies into `.claude/skills/` and `.junie/skills/` (Junie is included because that point was not verified against Junie itself), so treat those two directories as generated in full. Third-party skills are added with `bunx skills@latest add <owner/repo> --agent universal --skill <name>` and updated with `bunx skills@latest update`, never edited: `--agent universal` keeps the CLI from linking skills into the agent directories it detects on the machine. `deepwiki` is maintained by hand. `delete` is deliberately off in `rulesync.agents-skills.jsonc` (with it on, the orphan sweep also removes hand-written skills), so retiring a skill is manual: remove it from `.agents/skills/` (`bunx skills@latest remove <name>` for a CLI-installed one) and delete its mirrored copies by hand.
- Skill directories are left alone by every linter and formatter in this repository (Biome, Prettier, ShellCheck). The `skills` CLI records a hash of each third-party skill it installs, so any reformatting would make it look tampered with, and the mirrors rulesync writes must stay identical to their source. Hand-written skills such as `deepwiki` are not linted either.
- Shell scripts are linted with ShellCheck via `bun run lint:sh`, over the tracked `*.sh` files outside `skills/` directories (the extensionless s6 `run` shim under `src/` is the exception, see **Workspace image**), using the local `shellcheck` binary (see the README prerequisites); `.shellcheckrc` holds the repo-wide ShellCheck policy (bash dialect, enabled optional rules, disabled codes). Formatting goes through Prettier with `prettier-plugin-sh`, which embeds the shfmt engine — no host `shfmt` binary is needed — via `bun run format` / `bun run format:check`, with the shell policy (indent, `switchCaseIndent`, `spaceRedirects`, `binaryNextLine`) living in `.prettierrc`. The pre-commit hook runs ShellCheck on staged `*.sh` files, with the same exclusion; their formatting rides the same lint-staged Prettier task as every other Prettier-owned file.
- In shell scripts, prefer single quotes for literal strings without expansions; switch to double quotes as soon as the string contains a variable or command substitution (ShellCheck's SC2016 flags the mistake). prettier-plugin-sh preserves quote style, so this is an authoring convention enforced by review, not by tooling.
