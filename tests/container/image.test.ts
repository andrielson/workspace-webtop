// Container suite: proves that the built Workspace image does what the README
// promises — its Embedded Docker runs Inner containers as abc and keeps them
// across a Restart and a Recreation, and its SSH server accepts public-key
// logins for abc and nothing else. The suite builds the image itself and runs
// it through the Compose fixture in tests/fixtures/, the reference posture of
// the README; every path is resolved from tests/helpers/repository.ts.
//
// Lifecycle per Docker suite file — defensive teardown, build, bring-up,
// tests, teardown; no shared singleton stack. Docker is driven only through
// its CLI, as an argument vector interpolated into Bun Shell: one argument per
// element, never a command line a shell parses.
//
// Docker is optional on a developer machine: without it the suite skips, with
// a visible notice. In CI the same situation is a failure — a wedged daemon
// must not leave the required check green with everything skipped.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { $ } from 'bun'

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveComposeProject } from '../helpers/compose-project.ts'
import { dockerSuiteSkipped, isDockerAvailable } from '../helpers/docker-availability.ts'
import { pollUntil } from '../helpers/poll-until.ts'
import {
  composeEnvPath,
  composeFilePath,
  daemonJsonPath,
  serviceTreeDirectory,
  sshdConfigPath,
} from '../helpers/repository.ts'
import { expectedImageMode, listFiles } from '../helpers/service-tree.ts'
import { missingDirectives, parseSshdDirectives } from '../helpers/sshd-config.ts'

// The test stack's per-worktree identity, resolved from (or generated into)
// tests/.env — see tests/helpers/compose-project.ts for the record's
// contract. The explicit flag below outranks both that .env and any stray
// exported COMPOSE_PROJECT_NAME in a shell, so nothing can hijack the suite's
// identity.
const project = resolveComposeProject(composeEnvPath)
const compose = ['docker', 'compose', '--file', composeFilePath, '--project-name', project]

// bun:test kills hooks and tests after 5 s by default. A Docker operation
// takes seconds; the lifecycle tests bring the stack down and up again.
const testTimeoutMs = 120_000
const lifecycleTimeoutMs = 300_000
// The build and the first start on a cold cache: the base image, apt, the
// Docker download, the first Inner images.
const bringUpTimeoutMs = 10 * 60_000
const teardownTimeoutMs = 120_000
// Readiness budgets, one pair per kind of start. sshd comes up with the
// container's own boot, which downloads nothing; the Embedded Docker waits
// for its binaries first — a Recreation, which keeps only /config, downloads
// them again, a Restart finds them in place. A boot that never brings sshd
// up is reported on the first budget, not after the download one.
const sshdFirstStartTimeoutMs = 2 * 60_000
const embeddedDockerFirstStartTimeoutMs = 5 * 60_000
const sshdRestartTimeoutMs = 60_000
const embeddedDockerRestartTimeoutMs = 2 * 60_000

// The Inner images the suite pulls through the Embedded Docker: the smallest
// image that runs a command, a web server for the published port, and a Linux
// whose setuid binary the Embedded Docker data test reads back.
const helloWorldImage = 'hello-world:latest'
const nginxImage = 'nginx:alpine3.24'
const setuidImage = 'ubuntu:24.04'
// The Inner container the suite keeps for the persistence tests. It lives in
// the Embedded Docker of the test stack, and derives from the project
// identity like every other name the suite makes up.
const innerContainer = `${project}-web`

// The Webtop image's service tree, which the Dockerfile merges into
// /etc/s6-overlay/, and the host-key oneshot where s6 runs it from.
const imageServiceTree = '/etc/s6-overlay/s6-rc.d'
const imageHostKeysScript = `${imageServiceTree}/init-ssh-host-keys/run.sh`

const fileName = (path: string): string => path.split('/').at(-1) ?? ''

// The key type a host key file names: ssh_host_<type>_key.
const keyTypeOf = (path: string): string =>
  fileName(path)
    .replace(/^ssh_host_/, '')
    .replace(/_key$/, '')

// The host keys the policy names (`HostKey /config/ssh_host_keys/…`, one per
// line of src/ssh/sshd_config), and the directory they live in.
const policyHostKeyPaths = parseSshdDirectives(readFileSync(sshdConfigPath, 'utf8')).get('hostkey') ?? []
const policyHostKeyNames = policyHostKeyPaths.map(fileName)
const hostKeyDirectory = policyHostKeyPaths[0]?.slice(0, policyHostKeyPaths[0].lastIndexOf('/')) ?? ''

// `docker inspect --format` templates always ride a variable, never a
// template-literal text: Bun Shell reads `{{… }}` constructs containing
// spaces as its own expansion syntax.
const imageIdFormat = '{{.Image}}'
const exposedPortsFormat = '{{json .Config.ExposedPorts}}'
const driverAndRootFormat = '{{.Driver}} {{.DockerRootDir}}'
const containerStateFormat = '{{.State.Status}}'
const serverVersionFormat = '{{.ServerVersion}}'
// sshd answering inside the container. bash has no long form for -c, and
// /dev/tcp is a bash feature.
const sshdProbe = 'exec 3<>/dev/tcp/127.0.0.1/22'

interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

// A host key as a client records it and as a .pub file carries it: "type
// key", without the host name or the comment.
const asTypeAndKey = (line: string): string => line.trim().split(/\s+/).slice(0, 2).join(' ')

const containerTest = (name: string, body: () => Promise<unknown>, timeout: number = testTimeoutMs): void =>
  test(name, body, timeout)

describe.skipIf(dockerSuiteSkipped(isDockerAvailable(), process.env.CI !== undefined))('the Workspace image', () => {
  // The running Workspace container and the image it runs, resolved at
  // runtime — resolve, don't derive: nothing assumes Compose's naming
  // scheme. A Recreation replaces the container, so it is resolved again
  // after one.
  let container = ''
  let image = ''

  const logsOf = async (id: string): Promise<string> => await $`docker logs ${id} 2>&1`.quiet().nothrow().text()

  const runningContainer = async (): Promise<string> => {
    const id = (await $`${compose} ps --quiet workspace`.quiet().text()).trim()
    expect(id).not.toBe('')
    return id
  }

  // A command inside the Workspace container, as `user`, without any shell.
  // Reports instead of throwing, for the callers that read the exit code.
  const runIn = async (user: string, command: readonly string[], id: string = container): Promise<CommandResult> => {
    const result = await $`docker exec --user ${user} ${id} ${command}`.quiet().nothrow()
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }

  // The same command, failing the test with the command's own error when it
  // exits non-zero; returns its standard output.
  const inContainer = async (user: string, command: readonly string[], id: string = container): Promise<string> => {
    const result = await runIn(user, command, id)
    if (result.exitCode !== 0) {
      throw new Error(`${command.join(' ')} exited with code ${result.exitCode} as ${user}:\n${result.stderr.trim()}`)
    }
    return result.stdout
  }

  // One command in a throwaway container of the image under test, with no
  // network at all: the image alone, never booted. The container removes
  // itself when it exits.
  const runInOneOff = async (entrypoint: string, ...arguments_: string[]): Promise<CommandResult> => {
    const result = await $`docker run --rm --network none --entrypoint ${entrypoint} ${image} ${arguments_}`
      .quiet()
      .nothrow()
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }

  const sshdAnswers = async (id: string): Promise<boolean> =>
    (await $`docker exec ${id} bash -c ${sshdProbe}`.quiet().nothrow()).exitCode === 0

  // The Embedded Docker answering abc, as it does for `docker info` once
  // the upstream svc-docker service has started the daemon.
  const embeddedDockerAnswers = async (id: string): Promise<boolean> =>
    (await $`docker exec --user abc ${id} docker info --format ${serverVersionFormat}`.quiet().nothrow()).exitCode === 0

  // `up --wait` gates on the container running, not on sshd or the Embedded
  // Docker answering, so both are polled after every start, each within its
  // own budget.
  const waitUntilReady = async (sshdTimeout: number, embeddedDockerTimeout: number): Promise<void> => {
    const id = container
    await pollUntil(
      async () => (await sshdAnswers(id)) || undefined,
      sshdTimeout,
      500,
      async () =>
        new Error(`sshd did not answer within ${sshdTimeout} ms; the container's docker logs:\n${await logsOf(id)}`),
    )
    await pollUntil(
      async () => (await embeddedDockerAnswers(id)) || undefined,
      embeddedDockerTimeout,
      500,
      async () =>
        new Error(
          `the Embedded Docker did not answer within ${embeddedDockerTimeout} ms — its binaries are downloaded at every first start; the container's docker logs:\n${await logsOf(id)}`,
        ),
    )
  }

  // A Restart of the Workspace container: the same instance started again.
  const restart = async (): Promise<void> => {
    await $`docker restart ${container}`.quiet()
    await waitUntilReady(sshdRestartTimeoutMs, embeddedDockerRestartTimeoutMs)
  }

  // A Recreation of the Workspace container: `down` without `--volumes`,
  // then `up` again — a new instance keeping only /config.
  const recreate = async (): Promise<void> => {
    const previous = container
    await $`${compose} down --remove-orphans`.quiet()
    await $`${compose} up --detach --wait`.quiet()
    container = await runningContainer()
    expect(container).not.toBe(previous)
    await waitUntilReady(sshdFirstStartTimeoutMs, embeddedDockerFirstStartTimeoutMs)
  }

  // The published port of the SSH server, resolved at runtime: a Recreation
  // replaces the container, and the ephemeral port with it.
  const publishedPort = async (): Promise<string> => {
    const published = (await $`${compose} port workspace 22`.quiet().text()).trim()
    // The binding stays on the loopback: a throwaway-key SSH server never
    // reaches another interface.
    expect(published).toMatch(/^127\.0\.0\.1:\d+$/)
    return published.slice('127.0.0.1:'.length)
  }

  // The SSH harness of the suite: a throwaway key pair that authorizes abc
  // and a second one that does not. It is set up with the stack, so every
  // test that speaks to the SSH server — its own block and the host-key
  // block alike — finds it in place, whichever test is selected to run.
  let keyDirectory = ''
  let identity = ''
  let wrongIdentity = ''
  let knownHosts = ''

  const setUpSshHarness = async (): Promise<void> => {
    // The SSH tests speak to the server from the host: they need the
    // OpenSSH client there (README, Prerequisites).
    for (const tool of ['ssh', 'ssh-keygen']) {
      if (Bun.which(tool) === null) {
        throw new Error(`${tool} is not on PATH: the SSH tests need the OpenSSH client on the host`)
      }
    }
    keyDirectory = mkdtempSync(join(tmpdir(), 'workspace-webtop-tests-ssh-'))
    identity = join(keyDirectory, 'id_ed25519')
    wrongIdentity = join(keyDirectory, 'id_ed25519_wrong')
    knownHosts = join(keyDirectory, 'known_hosts')
    // ssh-keygen has no long options: -q quiets the banner, -t names the
    // type, -N takes the (empty) passphrase, -C the comment, -f the file.
    for (const file of [identity, wrongIdentity]) {
      await $`ssh-keygen -q -t ed25519 -N '' -C workspace-webtop-tests -f ${file}`.quiet()
    }

    // The public key goes where the README says, through the README's own
    // command: as abc, on the volume. stdin reaches the container only with
    // --interactive — without it the file is written empty, and every login
    // fails.
    const publicKey = `${identity}.pub`
    const installAuthorizedKey = 'umask 077 && mkdir --parents /config/.ssh && cat >> /config/.ssh/authorized_keys'
    await $`docker exec --interactive --user abc ${container} sh -c ${installAuthorizedKey} < ${publicKey}`.quiet()
    expect(await inContainer('abc', ['cat', '/config/.ssh/authorized_keys'])).toBe(readFileSync(publicKey, 'utf8'))
  }

  // The host key a client recorded under an alias: a known_hosts line is
  // "alias type key".
  const recordedHostKey = (alias: string): string => {
    const record = readFileSync(knownHosts, 'utf8')
      .split('\n')
      .find((line) => line.startsWith(`${alias} `))
    return record === undefined ? '' : record.trim().split(/\s+/).slice(1, 3).join(' ')
  }

  // The public half of a host key on the volume, as "type key".
  const publicHalf = async (path: string): Promise<string> =>
    asTypeAndKey(await inContainer('root', ['cat', `${path}.pub`]))

  // ssh has no long options. BatchMode never prompts, IdentitiesOnly
  // ignores any agent, and the throwaway UserKnownHostsFile keeps the
  // host's own known_hosts out of the test. -F /dev/null ignores the
  // developer's ssh configuration, so a personal ControlMaster,
  // ProxyCommand or anything else cannot change what the test proves.
  // HostKeyAlias keys the record by a fixed name, so it survives the port
  // change a Recreation brings; the strict check then pins the host key
  // across it. The published port itself is resolved on every call, never
  // cached: it is an ephemeral one, drawn again at every start of the
  // Workspace container — a Restart included. No ssh-keyscan anywhere: each
  // of its unauthenticated connections adds to the same PerSourcePenalties
  // budget as a refused login.
  const ssh = async (
    key: string,
    user: string,
    command: string,
    hostKeyChecking: 'accept-new' | 'yes' = 'accept-new',
    alias: string = project,
  ): Promise<CommandResult> => {
    const port = await publishedPort()
    const options = [
      '-F',
      '/dev/null',
      '-i',
      key,
      '-p',
      port,
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `UserKnownHostsFile=${knownHosts}`,
      '-o',
      `StrictHostKeyChecking=${hostKeyChecking}`,
      '-o',
      `HostKeyAlias=${alias}`,
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ConnectTimeout=15',
    ]
    const target = `${user}@127.0.0.1`
    const result = await $`ssh ${options} ${target} ${command}`.quiet().nothrow()
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }

  beforeAll(async () => {
    // Defensive teardown first: afterAll does not run when a prior run was
    // killed, so this run's `down` cleans its leftovers. nothrow: a stack
    // that was never up is the normal first-run case.
    await $`${compose} down --volumes --remove-orphans`.nothrow().quiet()
    // Not quiet: build progress echoes live, and a failure throws ShellError
    // with stderr attached.
    await $`${compose} build --pull`
    await $`${compose} up --detach --wait`
    container = await runningContainer()
    image = (await $`docker inspect --format ${imageIdFormat} ${container}`.quiet().text()).trim()
    await waitUntilReady(sshdFirstStartTimeoutMs, embeddedDockerFirstStartTimeoutMs)
    await setUpSshHarness()
  }, bringUpTimeoutMs)

  afterAll(async () => {
    // The throwaway SSH keys leave no residue, along with the stack.
    if (keyDirectory !== '') rmSync(keyDirectory, { recursive: true, force: true })
    await $`${compose} down --volumes --remove-orphans`.nothrow().quiet()
  }, teardownTimeoutMs)

  describe('image contract', () => {
    containerTest('exposes port 22 beside the ports of the Webtop image', async () => {
      const ports = JSON.parse(
        await $`docker image inspect --format ${exposedPortsFormat} ${image}`.quiet().text(),
      ) as Record<string, unknown>
      expect(Object.keys(ports)).toContain('22/tcp')
    })

    containerTest('carries the Embedded Docker configuration exactly as the repository ships it', async () => {
      // dockerd reads its configuration from that path by default.
      const carried = await runInOneOff('cat', '/etc/docker/daemon.json')
      expect(carried.exitCode).toBe(0)
      expect(JSON.parse(carried.stdout)).toEqual(JSON.parse(await Bun.file(daemonJsonPath).text()))
    })

    containerTest('carries the SSH server policy exactly as the repository ships it', async () => {
      // The path sshd reads by default.
      const carried = await runInOneOff('cat', '/etc/ssh/sshd_config')
      expect(carried.exitCode).toBe(0)
      expect(carried.stdout).toBe(await Bun.file(sshdConfigPath).text())
    })

    containerTest('carries the service tree, every file at the mode the Dockerfile sets', async () => {
      // stat exits non-zero when a file is missing, and prints one
      // "mode path" line per file.
      const paths = listFiles(serviceTreeDirectory)
      const carried = await runInOneOff('stat', '--format=%a %n', ...paths.map((path) => `${imageServiceTree}/${path}`))
      expect(carried.exitCode).toBe(0)
      const modes = new Map(
        carried.stdout
          .trim()
          .split('\n')
          .map((line) => {
            const [mode = '', path = ''] = line.split(' ')
            return [path.slice(`${imageServiceTree}/`.length), mode] as const
          }),
      )
      for (const path of paths) {
        // The entry points are executable, and nothing depends on the
        // umask of the checkout.
        expect(modes.get(path), path).toBe(expectedImageMode(path))
      }
    })

    // openssh-server generates a set of host keys at install time; the
    // Dockerfile removes it, and the SSH server creates its own at first
    // start, on the volume.
    containerTest('bakes no host key', async () => {
      // sh has no long options. ls lists whatever host key file it finds,
      // and the command fails if it finds any.
      const noHostKey =
        'ls /etc/ssh/ssh_host_*_key /etc/ssh/ssh_host_*_key.pub 2> /dev/null && exit 1; test ! -e /config/ssh_host_keys'
      const probe = await runInOneOff('sh', '-c', noHostKey)
      expect(probe.exitCode, probe.stdout).toBe(0)
    })

    containerTest('runs sshd with the policy the image ships', async () => {
      // `sshd -T` prints the configuration sshd runs with, defaults
      // included. It needs host keys it can load, so it runs in the booted
      // Workspace container, as root.
      const effective = parseSshdDirectives(await inContainer('root', ['/usr/sbin/sshd', '-T']))
      const shipped = parseSshdDirectives(readFileSync(sshdConfigPath, 'utf8'))
      expect(missingDirectives(shipped, effective)).toEqual([])
    })

    containerTest('s6 supervises the SSH server with sshd in the foreground', async () => {
      // "up (pid 395 pgid 395) 57 seconds"
      const status = (await inContainer('root', ['s6-svstat', '/run/service/svc-ssh'])).trim()
      const pid = /^up \(pid (\d+) pgid \d+\) \d+ seconds$/.exec(status)?.[1]
      expect(pid, status).toMatch(/^\d+$/)
      // The supervised process is sshd itself — the run script exec'd it,
      // so a stop reaches sshd directly — started in the foreground with
      // its log on stderr. sshd rewrites its command line into a process
      // title that carries the arguments it was given.
      const commandLine = await inContainer('root', ['cat', `/proc/${pid}/cmdline`])
      expect(commandLine.replaceAll('\0', ' ')).toContain('/usr/sbin/sshd -D -e')
    })
  })

  describe('the Embedded Docker', () => {
    const asAbc = (...command: string[]): Promise<string> => inContainer('abc', command)

    containerTest(
      'keeps the Embedded Docker data at the path the image ships, on the kernel overlay driver',
      async () => {
        const daemon = JSON.parse(await Bun.file(daemonJsonPath).text()) as { 'data-root'?: string }
        const info = (await asAbc('docker', 'info', '--format', driverAndRootFormat)).trim().split(' ')
        expect(info[1]).toBe(daemon['data-root'])
        // Docker 29 names the driver of the containerd image store overlayfs,
        // older engines overlay2. A fuse-overlayfs fallback, or a driver that
        // copies layers, would both fail here.
        expect(info[0]).toMatch(/^(overlayfs|overlay2)$/)
      },
    )

    // The regression test for the nested-overlayfs failure (ADR 0002): with
    // the daemon's default data-root, on the root filesystem of the
    // Workspace container, the same command exits 125 with
    // `failed to mount …: fstype: overlay … err: invalid argument`.
    containerTest('runs a container as abc, without sudo', async () => {
      expect(await asAbc('docker', 'run', '--rm', helloWorldImage)).toContain('Hello from Docker!')
    })

    // The port is published ephemerally and resolved through `docker port`:
    // no port of the Workspace container is assumed free.
    containerTest(
      'runs an Inner container whose published port answers HTTP 200 from inside the Workspace container',
      async () => {
        // A crashed predecessor's Inner container must not block the name.
        await runIn('abc', ['docker', 'rm', '--force', innerContainer])
        await asAbc('docker', 'run', '--detach', '--name', innerContainer, '--publish', '127.0.0.1::80', nginxImage)
        const address = (await asAbc('docker', 'port', innerContainer, '80')).trim()
        expect(address).toMatch(/^127\.0\.0\.1:\d+$/)

        // From inside the Workspace container, as abc. curl needs no
        // shell: each word is an argument. The last probe is kept for the
        // error, so a probe that fails for its own reason says so.
        let lastProbe = 'no attempt made'
        const status = await pollUntil(
          async () => {
            const probe = await runIn('abc', [
              'curl',
              '--silent',
              '--show-error',
              '--output',
              '/dev/null',
              '--write-out',
              '%{http_code}',
              '--max-time',
              '10',
              `http://${address}/`,
            ])
            lastProbe = `exit code ${probe.exitCode}, standard error: ${probe.stderr.trim() || '(empty)'}`
            return probe.exitCode === 0 && probe.stdout === '200' ? probe.stdout : undefined
          },
          60_000,
          500,
          async () =>
            new Error(
              `the Inner container did not answer HTTP 200 within 60 s (last probe: ${lastProbe}); its docker logs:\n${await asAbc('docker', 'logs', innerContainer)}`,
            ),
        )
        expect(status).toBe('200')
      },
    )
  })

  describe('persistence', () => {
    // What the Embedded Docker lists, each by ID: the two Inner images and
    // the Inner container the Embedded Docker block leaves behind. The
    // tests below build on them: run the whole file, or select both blocks.
    // A listing is the proof — an image or a container that is gone prints
    // nothing.
    const listedIds = async (): Promise<string[]> => [
      (await inContainer('abc', ['docker', 'image', 'ls', '--quiet', helloWorldImage])).trim(),
      (await inContainer('abc', ['docker', 'image', 'ls', '--quiet', nginxImage])).trim(),
      (await inContainer('abc', ['docker', 'ps', '--all', '--quiet', '--filter', `name=${innerContainer}`])).trim(),
    ]
    const innerState = async (): Promise<string> =>
      (await inContainer('abc', ['docker', 'inspect', '--format', containerStateFormat, innerContainer])).trim()

    containerTest(
      'still lists the Inner images and containers after a Restart',
      async () => {
        const before = await listedIds()
        expect(
          before.filter((id) => id === ''),
          'the Inner images and the Inner container must exist first',
        ).toEqual([])
        expect(await innerState()).toBe('running')

        await restart()

        expect(await listedIds()).toEqual(before)
        // An Inner container with the default restart policy does not come
        // back by itself: it stays listed as exited.
        expect(await innerState()).toBe('exited')
      },
      lifecycleTimeoutMs,
    )

    containerTest(
      'still lists the Inner images and containers after a Recreation',
      async () => {
        const before = await listedIds()
        await recreate()
        expect(await listedIds()).toEqual(before)
        expect(await innerState()).toBe('exited')
      },
      lifecycleTimeoutMs,
    )
  })

  // The Embedded Docker data against the init of the Webtop image. The test
  // restarts the stack, so the block comes after the ones that build on what
  // the Embedded Docker block leaves behind.
  describe('the Embedded Docker data', () => {
    // The regression test for the proot-apps reinstall (ADR 0002). The Webtop
    // image's init-selkies-config runs `chown -R abc:abc ~/.local` whenever it
    // (re)installs proot-apps: at first start, when a base bump changes
    // /proot-apps/pversion, when the bwrap symlink differs. An Embedded Docker
    // data under ~/.local was in the way of that command, file by file, and
    // what it changed could not be restored: an Inner image lost the root
    // ownership and the setuid bits of its files, an Inner volume its owners.
    containerTest(
      'keeps the owners and the setuid bits of an Inner image and an Inner volume when the Webtop image reinstalls proot-apps',
      async () => {
        // The version marker of proot-apps: the image's, and the copy the
        // first start left under ~/.local/bin. A start reinstalls proot-apps
        // when the two differ — what a base bump does.
        const imageMarker = '/proot-apps/pversion'
        const installedMarker = '/config/.local/bin/pversion'

        // An Inner image with a setuid binary of root (su, as Ubuntu ships
        // it), and an Inner volume with a file abc does not own. Each is read
        // back from a container of this test's own, so the Inner container
        // the persistence tests build on is not touched.
        const setuidBinary = '/usr/bin/su'
        const keptDirectory = '/kept'
        const keptFile = `${keptDirectory}/file`
        const foreignOwner = '999:999'
        const keptVolume = `${project}-kept`
        const withKeptVolume = ['--volume', `${keptVolume}:${keptDirectory}`]
        // The root of a new volume is root's: 999 cannot write in it before
        // it is handed over.
        await inContainer('abc', [
          'docker',
          'run',
          '--rm',
          ...withKeptVolume,
          setuidImage,
          'chown',
          foreignOwner,
          keptDirectory,
        ])
        await inContainer('abc', [
          'docker',
          'run',
          '--rm',
          '--user',
          foreignOwner,
          ...withKeptVolume,
          setuidImage,
          'touch',
          keptFile,
        ])

        // One reading: stat inside a container of this test's own — from the
        // image alone, or with the Inner volume mounted. The setuid binary
        // comes with the rights ls -l prints and the owner under its name (abc
        // is `ubuntu` in this image), the file of the volume by its ids, since
        // 999 has no name in every image.
        const statOf = async (format: string, path: string, ...options: string[]): Promise<string> =>
          (await inContainer('abc', ['docker', 'run', '--rm', ...options, setuidImage, 'stat', format, path])).trim()
        const readings = async (): Promise<string[]> => [
          await statOf('--format=%A %U:%G', setuidBinary),
          await statOf('--format=%u:%g', keptFile, ...withKeptVolume),
        ]

        // What the reinstall has to leave as it is: a setuid binary of root,
        // and a file abc does not own.
        const intact = ['-rwsr-xr-x root:root', foreignOwner]
        expect(await readings()).toEqual(intact)

        // A base bump, simulated: the installed marker is made to differ from
        // the image's.
        await inContainer('root', ['sh', '-c', `echo 'a simulated base bump' > ${installedMarker}`])
        expect((await runIn('root', ['cmp', '--silent', imageMarker, installedMarker])).exitCode).toBe(1)

        await restart()

        // The reinstall ran: the installed marker is the image's again. A
        // start that found nothing to reinstall would leave it as it was set.
        expect((await runIn('root', ['cmp', '--silent', imageMarker, installedMarker])).exitCode).toBe(0)

        expect(await readings()).toEqual(intact)
      },
      lifecycleTimeoutMs,
    )
  })

  describe('the SSH server', () => {
    containerTest('runs a command as abc with a key from /config/.ssh/authorized_keys', async () => {
      // The login records the host key under the project's alias.
      const result = await ssh(identity, 'abc', 'id --user --name')
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout.trim()).toBe('abc')

      // What the client recorded is the public half of a key on the volume:
      // the first start put it there.
      const recorded = recordedHostKey(project)
      const type = (recorded.split(' ')[0] ?? '').replace(/^ssh-/, '')
      const served = policyHostKeyPaths.find((path) => keyTypeOf(path) === type) ?? ''
      expect(served).not.toBe('')
      expect(recorded).toBe(await publicHalf(served))
    })

    containerTest(
      'serves after a Recreation the host key it served before',
      async () => {
        // A client records the host key. The record is keyed by the alias,
        // so the port change a Recreation brings does not touch it.
        const client = `${project}-before-recreation`
        const recorded = await ssh(identity, 'abc', 'true', 'accept-new', client)
        expect(recorded.exitCode, recorded.stderr).toBe(0)

        // The same client still accepts the server after: a changed key
        // fails the strict check.
        const result = await ssh(identity, 'abc', 'true', 'yes', client)
        expect(result.exitCode, result.stderr).toBe(0)
      },
      lifecycleTimeoutMs,
    )

    // OpenSSH's PerSourcePenalties is on, and every connection through a
    // published port reaches sshd from the bridge gateway: a few failed
    // logins in quick succession drop the later connections for about 20 s.
    // Two refusals this far apart stay far below the threshold, so each one
    // is refused for its own reason.
    const refusalGapMs = 7_000
    const denied = 'Permission denied (publickey)'

    containerTest('refuses a key that /config/.ssh/authorized_keys does not carry', async () => {
      const result = await ssh(wrongIdentity, 'abc', 'true')
      expect(result.exitCode).toBe(255)
      expect(result.stderr).toContain(denied)
    })

    containerTest(
      'refuses root, even with the authorized key',
      async () => {
        await Bun.sleep(refusalGapMs)
        const since = new Date().toISOString()
        const result = await ssh(identity, 'root', 'true')
        expect(result.exitCode).toBe(255)
        expect(result.stderr).toContain(denied)
        // The server names the reason in its own log, which reaches
        // `docker logs` because sshd runs with -e.
        const logs = await $`docker logs --since ${since} ${container} 2>&1`.quiet().nothrow().text()
        expect(logs).toContain('not listed in AllowUsers')
      },
      testTimeoutMs + refusalGapMs,
    )
  })

  // The host-key oneshot, with the real tools: the script at its own path
  // in the image, as root, exactly where s6 runs it from. Its last test
  // restarts the stack, so the block comes last.
  describe('init-ssh-host-keys', () => {
    const start = async (): Promise<CommandResult> => await runIn('root', [imageHostKeysScript])

    // The private host keys on the volume: file name → content.
    const privateHostKeys = async (): Promise<Map<string, string>> => {
      const names = (await inContainer('root', ['ls', '--almost-all', hostKeyDirectory])).trim().split('\n')
      const keys = new Map<string, string>()
      for (const name of names.filter((name) => !name.endsWith('.pub'))) {
        keys.set(name, await inContainer('root', ['cat', `${hostKeyDirectory}/${name}`]))
      }
      return keys
    }

    // The key directory and every key in it, as "mode owner path" lines.
    const ownershipAndModes = async (): Promise<string[]> => {
      const paths = policyHostKeyNames.flatMap((name) => [
        `${hostKeyDirectory}/${name}`,
        `${hostKeyDirectory}/${name}.pub`,
      ])
      const stat = await inContainer('root', ['stat', '--format=%a %U:%G %n', hostKeyDirectory, ...paths])
      return stat.trim().split('\n')
    }
    // How the script leaves them: root only, the private keys closed and the
    // public halves readable.
    const expectedOwnershipAndModes = [
      `700 root:root ${hostKeyDirectory}`,
      ...policyHostKeyNames.flatMap((name) => [
        `600 root:root ${hostKeyDirectory}/${name}`,
        `644 root:root ${hostKeyDirectory}/${name}.pub`,
      ]),
    ]

    containerTest('a start that finds every key readable keeps each one, and says nothing', async () => {
      // Exactly the keys the policy names, private and public halves alike.
      const expectedFiles = policyHostKeyNames.flatMap((name) => [name, `${name}.pub`]).sort()
      const listed = (await inContainer('root', ['ls', '--almost-all', hostKeyDirectory])).trim().split('\n').sort()
      expect(listed).toEqual(expectedFiles)

      const before = await privateHostKeys()
      const started = await start()
      expect(started.exitCode, started.stderr).toBe(0)
      expect(started.stdout).toBe('')
      expect(await privateHostKeys()).toEqual(before)
      expect(await ownershipAndModes()).toEqual(expectedOwnershipAndModes)
    })

    containerTest('a start re-asserts the ownership and the modes of the keys, however they were left', async () => {
      // Slipped since the start before: the directory open, a private key
      // owned by abc and readable by others, a public half closed. sshd
      // refuses to load a private key this way.
      const [first = '', second = ''] = policyHostKeyPaths
      await inContainer('root', ['chmod', '0755', hostKeyDirectory])
      await inContainer('root', ['chown', 'abc:abc', first])
      await inContainer('root', ['chmod', '0644', first])
      await inContainer('root', ['chmod', '0600', `${second}.pub`])
      expect(await ownershipAndModes()).not.toEqual(expectedOwnershipAndModes)
      const before = await privateHostKeys()

      const started = await start()
      expect(started.exitCode, started.stderr).toBe(0)
      expect(await privateHostKeys()).toEqual(before)
      expect(await ownershipAndModes()).toEqual(expectedOwnershipAndModes)
    })

    containerTest('replaces a key ssh-keygen cannot read, and keeps the others', async () => {
      const [replaced = '', ...kept] = policyHostKeyPaths
      const before = await privateHostKeys()
      // The damage an interrupted first start leaves behind: a truncated
      // file sshd cannot load.
      await inContainer('root', ['truncate', '--size=20', replaced])

      const started = await start()
      expect(started.exitCode, started.stderr).toBe(0)
      const type = keyTypeOf(replaced)
      expect(started.stdout.trim()).toBe(`[init-ssh-host-keys] generated the ${type} host key`)

      const after = await privateHostKeys()
      expect(after.get(fileName(replaced))).not.toBe(before.get(fileName(replaced)))
      for (const path of kept) {
        expect(after.get(fileName(path))).toBe(before.get(fileName(path)))
      }
      // The replacement is a key of the right type, and ssh-keygen reads it
      // back. ssh-keygen has no long options: -l prints the fingerprint.
      const fingerprint = await inContainer('root', ['ssh-keygen', '-l', '-f', replaced])
      expect(fingerprint).toContain(`(${type.toUpperCase()}`)
    })

    containerTest('derives again a public half that went missing', async () => {
      // A key the test before did not touch.
      const derived = policyHostKeyPaths[1] ?? ''
      await inContainer('root', ['rm', '--force', `${derived}.pub`])

      const started = await start()
      expect(started.exitCode, started.stderr).toBe(0)
      expect(started.stdout).toBe('')

      // Back on the volume, and it is the public half of the private key
      // that stayed: ssh-keygen -y derives it from the private key.
      expect(await publicHalf(derived)).toBe(
        asTypeAndKey(await inContainer('root', ['ssh-keygen', '-y', '-P', '', '-f', derived])),
      )
    })

    // The README's promise: a key that is missing or unreadable is replaced
    // at the next start. The client is the judge.
    containerTest(
      'an unreadable host key is replaced at the next start',
      async () => {
        // A client records the host key. The key type it negotiated is the
        // one whose replacement it will notice.
        const client = `${project}-before-restart`
        const recorded = await ssh(identity, 'abc', 'true', 'accept-new', client)
        expect(recorded.exitCode, recorded.stderr).toBe(0)
        const negotiated = (recordedHostKey(client).split(' ')[0] ?? '').replace(/^ssh-/, '')
        const replaced = policyHostKeyPaths.find((path) => keyTypeOf(path) === negotiated) ?? ''
        expect(replaced).not.toBe('')

        // The damage an interrupted start leaves behind.
        await inContainer('root', ['truncate', '--size=20', replaced])
        await restart()

        // The server serves another key now: the client that recorded the
        // one served before refuses it.
        const refused = await ssh(identity, 'abc', 'true', 'yes', client)
        expect(refused.exitCode).toBe(255)
        expect(refused.stderr).toContain('Host key verification failed')

        // And the key it serves is the one on the volume.
        const after = `${project}-after-restart`
        const fresh = await ssh(identity, 'abc', 'true', 'accept-new', after)
        expect(fresh.exitCode, fresh.stderr).toBe(0)
        expect(recordedHostKey(after)).toBe(await publicHalf(replaced))
      },
      lifecycleTimeoutMs,
    )
  })
})
