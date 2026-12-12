# workspace-webtop

The **Workspace image** — the
[Webtop image](https://docs.linuxserver.io/images/docker-webtop/) from
LinuxServer.io (an Ubuntu desktop in the browser) plus a working **Embedded
Docker** and an **SSH server** — turns the desktop into a development
workspace: `abc` builds and runs **Inner containers** whose state survives a
**Restart** and a **Recreation**, and reaches the workspace over SSH with a
public key. This repository builds, proves and releases it; the terms are
defined in [`GLOSSARY.md`](GLOSSARY.md).

Around the image, the repository carries the tooling that proves and releases
it — a test suite of two, git hooks, continuous integration, automated
releases, automated dependency updates and agent tooling — which comes from
[bun-devops-template](https://github.com/andrielson/bun-devops-template).

## Prerequisites

- **Bun** (1.4+) — runs the scripts, the test suite and the git hooks.
- **ShellCheck** (0.10+) — shell linting (`lint:sh` and the pre-commit
  gate). Shell _formatting_ needs no host binary: it goes through Prettier
  and `prettier-plugin-sh`.
- **Docker** — builds and runs the Workspace image, and runs the container
  suite (see [Testing](#testing)); everything else stays green without it.
- **OpenSSH client** (`ssh`, `ssh-keygen`) — only for the SSH tests of the
  container suite; everything else stays green without it.

## Getting started

To use the image, pull `ghcr.io/andrielson/workspace-webtop` and run it with
the posture under [Run](#run); nothing needs to be cloned for that. To work on
the repository, clone it and install the dependencies:

```bash
bun install
```

`bun install` also activates the git hooks: the `prepare` lifecycle script
points `core.hooksPath` at `.husky/_`, so a fresh clone needs zero manual
setup.

## The Workspace image

`src/Dockerfile` builds it on the base `linuxserver/webtop:ubuntu-xfce`, and
the subsections below cover how to build and run it and what each added part
does.

### Build

The build context is `src/`:

```bash
docker build --tag workspace-webtop:local src
```

The base is the rolling `ubuntu-xfce` tag pinned by digest. Renovate follows
the digest and proposes the upstream builds as pull requests (see
[Dependency updates](#dependency-updates)), so a Webtop image bump is never
done by hand.

Each release of the image is published to GHCR as
`ghcr.io/andrielson/workspace-webtop`, tagged `vX.Y.Z` and `latest` (see
[Releases](#releases)).

### Run

The Workspace image needs three things from the host. With Docker Compose:

```yaml
services:
  workspace:
    image: workspace-webtop:local
    privileged: true
    shm_size: "1gb"
    environment:
      PUID: "1000"
      PGID: "1000"
    ports:
      - target: 22
        published: 2222
        protocol: tcp
    volumes:
      - type: volume
        source: workspace-config
        target: /config

volumes:
  workspace-config:
```

- **`privileged: true`** — the upstream `svc-docker` service starts the
  **Embedded Docker** daemon only in a privileged container (with
  `START_DOCKER=true`, the image default; `START_DOCKER=false` keeps the
  daemon off). The Docker binaries are downloaded at first start, not baked
  into the image.
- **A volume at `/config`** — the home of `abc` and the only state that
  survives a **Recreation**. `PUID` and `PGID` set the user and group `abc`
  maps to, and they own `/config`.
- **Port 22 published** — the **SSH server** listens on 22 inside the
  container. Publish it on a host port, on loopback unless the network is
  trusted.

`shm_size` is not required by this image: it is the upstream recommendation
for the desktop.

The test suite runs this same posture: `tests/fixtures/docker-compose.yml`
carries it with a `build:` and an ephemeral port on the loopback, in place
of the image tag and the fixed port.

### Embedded Docker

`abc` runs `docker` without sudo. The **Embedded Docker data** — the images,
the **Inner containers** and their volumes — is kept in `/config/.docker-data`,
the directory `src/docker/daemon.json` names (see
[ADR 0002](docs/adr/0002-embedded-docker-data-directory-under-config.md)): the
daemon cannot run containers on the root filesystem of the **Workspace
container** itself, so its data lives on the volume at /config, in a directory
of its own that only the daemon writes to. It is still there after a
**Restart** and after a **Recreation** of the **Workspace container**. Not to
be confused with `/config/.docker`, the Docker CLI configuration of `abc`,
right beside it: that one belongs to `abc`, the daemon's belongs to `root`. A
running **Inner container** does not come back by itself when the daemon does:
it stays listed as exited. Start it again with `docker start`, or run it with
`--restart unless-stopped` and the daemon starts it.

### SSH server

The **SSH server** is always on. It listens on port 22 and accepts
public-key logins for `abc` only (`src/ssh/sshd_config`): no password, no
`root`, no X11 forwarding. SFTP goes through OpenSSH's internal SFTP
server.

Put the public keys in `/config/.ssh/authorized_keys`, owned by `abc`
(directory `0700`, file `0600`). From the host, for example:

```bash
docker compose exec --user abc workspace sh -c 'umask 077 && mkdir --parents /config/.ssh && cat >> /config/.ssh/authorized_keys' < ~/.id_ed25519.pub
ssh -p 2222 abc@localhost
```

The host keys are created at first start in `/config/ssh_host_keys`, owned
by `root`, so the server keeps its identity across a **Restart** and a
**Recreation**. A key that is missing or unreadable is replaced at the next
start.

### Services and scripts under `src/`

The Webtop image is supervised by s6-overlay, and this repository adds two
services to its service tree:

```text
src/
├── Dockerfile
├── docker/daemon.json         # where the Embedded Docker data lives
├── ssh/sshd_config            # policy of the SSH server
└── s6-overlay/s6-rc.d/
    ├── init-ssh-host-keys/    # oneshot: creates the host keys at first start
    │   ├── run.sh
    │   ├── type               # oneshot
    │   └── up                 # names the script s6 runs
    ├── svc-ssh/               # longrun: sshd in the foreground
    │   ├── run                # shim that execs run.sh
    │   ├── run.sh
    │   └── type               # longrun
    └── user/contents.d/       # one empty file per service, so s6 starts it
```

A service keeps its logic in `run.sh`, a file ShellCheck and Prettier cover
like any `*.sh`. s6 requires a longrun's entry point to be named `run`, so
`svc-ssh/run` is a two-line shim that execs `run.sh`; it is the one shell
file `lint:sh` cannot see. A oneshot has no `run`: its `up` file names the
script directly. Both use the absolute path
`/etc/s6-overlay/s6-rc.d/<service>/run.sh`, because s6 copies only `run`
into its compiled database.

To add a service, create its directory under `src/s6-overlay/s6-rc.d/` —
the Dockerfile merges the tree into `/etc/s6-overlay/` — and add an empty
file with the same name under `user/contents.d/`, or s6 never starts it.

## Testing

One command runs everything:

```bash
bun test
```

Two suites:

- **Unit** (`tests/unit/`) — the test helpers; the image sources read as
  files (the Dockerfile's base reference, exposed port and copies, the daemon
  configuration, the SSH policy, the s6 service tree against its contract);
  the host-key script and the release build script with stand-in commands
  first on `PATH`; the commitlint configuration through its own CLI; and the
  Renovate rules against the pins they must cover. No Docker, about a second.
  The pre-commit hook and CI run it.
- **Container** (`tests/container/`) — the built image, through the Compose
  fixture in `tests/fixtures/`: its contract (the files it carries, the policy
  `sshd -T` reports, `sshd` supervised by s6), the **Embedded Docker** as
  `abc` (`hello-world`, and an **Inner container** answering HTTP 200 from
  inside), persistence across a **Restart** and a **Recreation**, the
  **Embedded Docker data** intact when the Webtop image reinstalls its
  proot-apps, the **SSH server** (authorized key, wrong key, `root`, the host
  key kept across a **Recreation**) and the host-key script with the real
  tools. CI runs it on every pull request that is not a draft (see
  [Continuous integration](#continuous-integration)).

No Docker on the machine? The container suite skips with a visible notice
instead of failing the run. In CI the same situation is a failure: a wedged
daemon must not leave a required check green with everything skipped.

The container suite builds the image itself and pulls three **Inner images**
through the **Embedded Docker**, so expect a slow first run. It tears the
whole project down afterwards, volumes included, so a failed run leaves
nothing behind either. Its stack is named per worktree —
`workspace-webtop-tests-<8 hex>`, generated into the git-ignored `tests/.env`
— so runs from several worktrees share one daemon without colliding; two runs
in the same worktree still do. Every port it publishes is ephemeral and bound
to the loopback. It is one file with one lifecycle: `bun test tests/container
--test-name-pattern "<name>"` runs a single container test, except the two
persistence tests, which build on the **Embedded Docker** tests before them.

## Commands

| Command                                         | What it does                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `bun install`                                   | Install dependencies (and activate the git hooks)                                            |
| `bun run lint`                                  | Biome check (TS family)                                                                      |
| `bun run lint:fix`                              | Biome check with auto-fix                                                                    |
| `bun run lint:sh`                               | ShellCheck over the tracked shell scripts outside `skills/` directories                      |
| `bun run format`                                | Prettier write (markdown/YAML/shell/Dockerfile)                                              |
| `bun run format:check`                          | Prettier check, no changes applied                                                           |
| `bun run typecheck`                             | `tsc --noEmit`                                                                               |
| `bun run agents:generate`                       | Regenerate the per-agent files from `.rulesync/`, and mirror the skills in `.agents/skills/` |
| `bun run agents:check`                          | Fail when the generated agent files are out of date                                          |
| `bun test`                                      | Run both suites ([Bun's test runner](https://bun.com/docs/test-writer) is built in)          |
| `bun test tests/unit`                           | Run the unit suite alone (no Docker)                                                         |
| `bun test tests/container`                      | Run the container suite alone (builds the image)                                             |
| `bun run lint:compose`                          | Validate the test Compose file (`docker compose config --quiet` — client-side)               |
| `docker build --tag workspace-webtop:local src` | Build the Workspace image (context: `src/`)                                                  |

## Lint, formatting and type checking

Formatting is split between two tools with strict ownership — they never
touch the same file. Biome has precedence: Prettier is only used for what
Biome cannot handle — or does not handle stably yet.

- **Biome** owns the TS family (`ts`, `tsx`, `js`, `jsx`, `json`, `jsonc`):
  lint, formatting and import organization, configured in `biome.json`.
- **Prettier** owns Markdown (`md`, `markdown`), YAML (`yaml`, `yml`, `cff`),
  shell and Dockerfile, configured in `.prettierrc` with `prettier-plugin-sh`
  (which embeds shfmt's engine for shell). `.prettierignore` excludes the
  Biome-owned extensions so a repo-wide Prettier run never crosses the
  boundary.

Markdown and YAML are the one exception to that precedence. Biome can
format both, but upstream still lists the support as "in progress", so
`biome.json` disables its formatter for the two languages
(`markdown.formatter.enabled` and `yaml.formatter.enabled` are `false`).
Without those switches, `bun run lint:fix` would rewrite Markdown and YAML
with Biome behind Prettier's back — and since Biome does not parse
frontmatter by default, agent skill files (`SKILL.md`) would lose their
`metadata` block. Keep the switches off until Biome marks the support as
stable.

Skill directories are left alone by every formatter and linter: `.agents/skills/`
holds third-party skills whose hash the `skills` CLI checks, and
`.claude/skills/` and `.junie/skills/` are rulesync mirrors that must stay
identical to their source. Biome, Prettier and ShellCheck alike skip them
(see [Agent tooling](#agent-tooling)).

`.shellcheckrc` holds the ShellCheck policy (bash dialect, optional rules
enabled, known-noise codes disabled). `lint:sh` targets every tracked `*.sh`
file outside `skills/` directories (`git ls-files`), so it respects
`.gitignore`. The one shell file it cannot see is the extensionless
`svc-ssh/run` shim (see [Services and scripts under `src/`](#services-and-scripts-under-src)).

The policy declares bash, since most scripts here are bash. The exception is
`scripts/release-image.sh`: it is POSIX sh, because it runs on the GitHub
runner's `/bin/sh`, and it says so with a `# shellcheck shell=sh` directive —
`lint:sh` then checks it as POSIX sh, so a bashism fails the gate instead of
the release.

## Git hooks (Husky)

Hooks run through [Husky](https://typicode.github.io/husky/) and activate
themselves (see [Getting started](#getting-started)). Hook logic is
TypeScript executed by Bun; each extensionless hook under `.husky/` is a
minimal shell shim delegating to its sibling `.ts` implementation — the
same files `lint` and `typecheck` cover.

- `pre-commit` — lint-staged runs the fixers on staged files and re-stages
  what changed (Biome and Prettier, each on the files it owns, configured
  in `.lintstagedrc.json`); then the blocking gates: ShellCheck on staged
  shell files, a check that the rulesync-generated agent files are up to
  date, the full type check and the unit suite (`bun test tests/unit`). The
  container suite never runs in a hook: it builds an image.
- `post-checkout` / `post-merge` — rerun `bun install` so `node_modules`
  never goes stale after a checkout, merge or pull.

Escape hatches for emergencies: `git commit --no-verify` skips the hook
once, and `HUSKY=0` disables Husky entirely (e.g. `HUSKY=0 bun install`
skips hook activation).

VS Code is preconfigured (`.vscode/`, `.editorconfig`) to format on save
with the same tools as the hooks: Biome for the TS family, the Prettier
extension for markdown, YAML, shell and Dockerfile.

## Continuous integration

`.github/workflows/ci.yml` is one workflow with four jobs, triggered on
every pull request (opened, synchronized, reopened and marked ready for
review), on every push to `main` and on manual dispatch:

- **Changed paths** — diffs the commit range of the event and decides which
  of the jobs the changes concern.
- **Hygiene** — the gates of the pre-commit hook over the whole repository,
  plus the Compose schema check: `bun install --frozen-lockfile`, then
  `bun run lint`, `bun run format:check`, `bun run typecheck`,
  `bun run lint:sh`, `bun run lint:compose`, `bun run agents:check` and
  `bun test tests/unit`. On a pull request it also runs commitlint on the
  title, which the squash merge turns into the commit (see
  [Releases](#releases)).
- **Test suite** — `bun test`, both suites. The container suite builds the
  **Workspace image** and pulls three **Inner images** through the **Embedded
  Docker** (see [Testing](#testing)), which makes it the slow job. It needs
  **Hygiene** to pass first and gets one full retry: the **Inner images**
  come from Docker Hub, so a registry hiccup gets a second chance, while a
  real regression fails twice.
- **Release** — `semantic-release`, on a push to `main` or a manual dispatch
  and never on a pull request: it publishes the **Workspace image** to GHCR,
  then the git tag and the GitHub Release (see [Releases](#releases)).

The changed paths decide which of **Hygiene** and **Test suite** run. A
change to `src/`, `tests/`, the workflow itself, the dependency manifests
(`package.json`, `bun.lock`) or the release tooling the unit suite reads
(`renovate.json`, `commitlint.config.js`, `scripts/release-image.sh`) runs
both. Any other change that is not documentation runs **Hygiene** only.
Documentation alone (`README.md`, `GLOSSARY.md`, `docs/`) runs neither: no
gate reads it, and the pre-commit hook formatted it on commit.

The event decides the rest. A draft pull request runs **Hygiene** only;
**Test suite** joins when the pull request is marked ready for review. A
push to `main` runs **Hygiene** only, since a change reaches `main` through
a pull request where the suite already ran. A manual dispatch runs both jobs
whatever the paths. A skipped job still reports its check as skipped, so a
required check is never left waiting.

`main` is protected by a ruleset, "main: pull requests with CI gates", so
the flow above is enforced rather than assumed: a change lands only through
a pull request whose **Hygiene** and **Test suite** checks have reported, on
a branch up to date with `main`, so the checks ran against the code they
merge into. No approval is required, which keeps Renovate's automerge
working (see [Dependency updates](#dependency-updates)), and nobody bypasses
the rules, administrators included: a direct push to `main` is rejected, and
the branch can be neither force-pushed nor deleted. Squash is the only merge
method, head branches are deleted on merge, and the commit takes the title
of the pull request.

**Release** cannot simply depend on those two, because each is skipped by
design and a skipped job skips whatever depends on it. It waits for them and
reads their results instead: it runs on every push to `main` where **Changed
paths** succeeded and neither gate failed, and on a manual dispatch only once
the suite has passed too. A superseded run is cancelled on a pull request but
never on `main`, where it may be in the middle of publishing.

Before the suite, **Test suite** pulls the latest release of the image from
GHCR (`ghcr.io/andrielson/workspace-webtop:latest`) and warms the build
cache from it. Before the first release exists, the pull finds nothing and
the build is a cold one.

Bun comes from the `packageManager` field in `package.json`
(`bun-version-file` in `oven-sh/setup-bun`), so CI runs the same Bun
version as the local hooks. ShellCheck is installed from a pinned release
tarball, because the GitHub-hosted runner image ships a version older than
the one listed in Prerequisites. The **Release** job is the one job with no
Bun at all: it runs semantic-release on a Node it sets up and pins itself.

## Releases

A merge to `main` becomes a versioned **Workspace image** on GHCR, and nobody
bumps a version by hand
([ADR 0003](docs/adr/0003-conventional-commit-versioning-via-semantic-release.md)):

1. **The title is the commit.** Pull requests are squash-merged — squash is
   the only merge method, enforced by the ruleset on `main` (see
   [Continuous integration](#continuous-integration)) — and the title becomes
   the commit on `main`, whatever the branch's own commits are titled, so it
   has to be a conventional commit (`feat:`, `fix:`, `ci:`, …): commitlint
   checks it in the **Hygiene** job, from `commitlint.config.js`.
2. **The commits decide the version.** On the push to `main`, the **Release**
   job runs semantic-release (`release.config.js`) over the commits since
   the last release: `feat` bumps the minor, `fix` the patch and a breaking
   change the major. Anything else — `ci:`, `docs:`, `test:` — releases
   nothing.
3. **The image is published first.** semantic-release calls
   `scripts/release-image.sh <X.Y.Z>`, which builds `src/` for `linux/amd64`
   and pushes `ghcr.io/andrielson/workspace-webtop:vX.Y.Z` and `:latest`,
   with the build cache the **Test suite** job later warms from.
4. **The tag is the publication record.** Only once the push succeeded does
   the git tag `vX.Y.Z` land, followed by the GitHub Release that carries the
   notes — there is no CHANGELOG file. A failed build leaves no tag behind,
   and the next release-worthy merge tries the whole range again.

For the same reason a new build of the Webtop image is typed `fix:`: a
Renovate pull request merged with the default `chore` prefix would ship a
changed image under no new version.

semantic-release is not a dependency of this project. The **Release** job
runs it, with its exec plugin, from exact `npx --package` pins on a Node the
job sets up itself — the one place where something runs on Node rather than
Bun. Renovate proposes their updates; those pull requests are merged by
hand, since no pull request can exercise them.

The package is public from its first release: nobody switches it by hand, and
an anonymous `docker pull` works from then on — which is what the **Test
suite** job's cache warm-up relies on.

## Dependency updates

Dependencies are kept current by [Renovate](https://docs.renovatebot.com/),
the Mend-hosted GitHub App, configured in `renovate.json`. The app is
installed on this repository, and the configuration is on the default branch,
so there is no onboarding PR. Job logs are on the
[Mend Developer Portal](https://developer.mend.io).

- **Cadence** — update PRs open on Mondays (before 06:00 UTC). Lock file
  maintenance, which refreshes the transitive dependencies in `bun.lock`,
  runs on Thursdays so the two never fight over the lockfile.
- **The Webtop image** — `src/Dockerfile` references the rolling
  `ubuntu-xfce` tag pinned by digest, and Renovate follows the digest: every
  upstream build arrives as a pull request. It is typed `fix`, so the merge
  publishes a patch release — the default `chore` prefix would ship a changed
  image under no new version — and it merges by itself once CI is green,
  under the cooldown and the schedule above.
- **Grouping** — minor and patch updates share one PR; a major update gets
  a PR of its own.
- **Lockstep** — the `$schema` URL in `biome.json` carries the
  `@biomejs/biome` version, and both always travel in the same PR. The Bun
  version in `packageManager` is updated like any other dependency.
- **Automerge** — PRs for minor, patch and lock file maintenance updates
  merge themselves once CI is green, by squash, which is how pull requests
  merge here; majors and everything else wait for a manual merge.
- **Tooling pinned in the workflow** — ShellCheck, semantic-release, its exec
  plugin and the Node that runs them are pinned in `.github/workflows/ci.yml`
  and tracked by the regex managers of `renovate.json`. Each keeps a PR of
  its own and is merged by hand.
- **Cooldown** — a release must be three days old before it is proposed.
  Lock file maintenance is exempt, by an explicit rule: Bun regenerates the
  whole lockfile, so Renovate has no release timestamp to age the update
  against, and under the cooldown it would hold the branch forever — its
  `renovate/stability-days` check would stay pending, and the PR would never
  merge by itself. The weekly regeneration can therefore bring in transitive
  dependencies younger than three days.
- **Vulnerability alerts** — direct dependencies with an
  [OSV](https://osv.dev/) advisory get a PR through the same pipeline.

The dependency dashboard is off, so a rule that quietly stops covering a pin
would go unnoticed: `bun test tests/unit` fails on a version literal in the
workflow that no manager extracts, on a Webtop image bump that is not typed
`fix`, on an automerge rule that does not merge by squash, and on a cooldown
that reaches lock file maintenance.

## Agent tooling

The repository ships coding-agent tooling alongside the image:

- **rulesync** — `.rulesync/` is the source of truth for the instruction
  files and permissions of the agents this repository is configured for:
  Claude Code, OpenCode, ZCode, Kilo Code and JetBrains Junie.
  [rulesync](https://github.com/dyoshikawa/rulesync) generates each agent's
  files from it — `CLAUDE.md`, `AGENTS.md`, `.junie/AGENTS.md` and the
  permission configuration — for the agents listed in `rulesync.jsonc`. It
  is a devDependency run through Bun, so no global install is needed.
- **Generated files are committed and never edited by hand.** Agents read
  them from the working tree, so a fresh clone works before `bun install`.
  Change the source instead, run `bun run agents:generate` and commit the
  result; `bun run agents:check` (also a pre-commit gate) fails when the
  generated files are stale. GitHub collapses their diffs because
  `.gitattributes` marks them `linguist-generated`.
- **Skills (`skills` CLI)** — `.agents/skills/` is the single canonical
  skills directory. Third-party skills are installed there by the
  [`skills` CLI](https://github.com/vercel-labs/skills), which records the
  source commit and a hash of every skill in `skills-lock.json`: the
  `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`) and `gh`
  (GitHub CLI invocation patterns) from `cli/cli`. OpenCode and ZCode read
  the directory directly, and the rulesync documentation says Junie does
  too; as that last point was not verified here, a second rulesync run
  (`rulesync.agents-skills.jsonc`) mirrors every skill into
  `.claude/skills/` and `.junie/skills/`. Claude Code needs the mirror: it
  does not read `.agents/skills/`. Add more with
  `bunx skills@latest add <owner/repo> --agent universal --skill <name>` and
  update with `bunx skills@latest update`, then run `bun run
agents:generate`. Always pass `--agent universal`: without it the CLI also
  links the skills into every agent it detects on the machine. The CLI sends
  usage telemetry and queries the skills.sh audits unless `DO_NOT_TRACK=1`
  is set.
- **`deepwiki`** — the one skill written in this repository, kept in
  `.agents/skills/` next to the installed ones: third-party repository
  research.
- **DeepWiki MCP** — the `deepwiki` MCP server
  (`https://mcp.deepwiki.com/mcp`) is a free, no-authentication service that
  answers questions about public GitHub repositories from AI-generated
  documentation. It is installed at user level, not by this repository:
  `.rulesync/mcp.jsonc` is empty on purpose, so no project declares a server.
- **Agent workflows** — `docs/agents/` holds the workflows for coding agents
  (issue tracker via `gh`, triage labels, domain docs); start at `AGENTS.md`
  (`CLAUDE.md` in Claude Code).

To add an agent, add it to `targets` in `rulesync.jsonc` and regenerate. To
declare a project-scoped MCP server, add it to `.rulesync/mcp.jsonc` and list
the `mcp` feature for the target. `.claude/settings.json` is generated
entirely from `.rulesync/permissions.jsonc` (permissions and enabled
plugins); Claude Code-only personal settings belong in
`.claude/settings.local.json`, which is git-ignored.

rulesync prints a warning about the trust-affecting keys it writes to
`.claude/settings.json` on every `agents:generate`. It is expected here,
since the permissions file is this repository's own; `agents:check` runs
silently. rulesync also never removes what it stops generating: a key
dropped from a source stays in its output file, and `delete` is deliberately
off in `rulesync.agents-skills.jsonc` (the sweep it enables also removes
hand-written skills). Retiring a skill or a setting is therefore manual —
delete the source and the generated copies by hand; for
`.claude/settings.json`, delete the file and regenerate.

## Conventions

- All repository content is written in English.
- Commands use long options wherever the tool provides them.
- Compose files use the long syntax for volumes and ports.
- Formatting is split with strict ownership (see
  [Lint, formatting and type checking](#lint-formatting-and-type-checking)).

The full list, including Bun-over-Node preferences and shell quoting rules,
lives in `.rulesync/rules/` (generated into `CLAUDE.md`, `AGENTS.md` and
`.junie/AGENTS.md`).
