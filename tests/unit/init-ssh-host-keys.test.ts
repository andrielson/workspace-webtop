// Unit suite for the s6 oneshot init-ssh-host-keys
// (src/s6-overlay/s6-rc.d/init-ssh-host-keys/run.sh), run without Docker. The
// real script runs under bash with a stand-in for every command it calls
// through PATH (the PATH-shim technique): each stand-in records its argv
// instead of doing anything, so the host needs neither root, /config nor
// ssh-keygen. The key directory is fixed to /config/ssh_host_keys inside the
// script, so only the first start — no key readable, every one generated — is
// reachable this way; what the script does with keys it finds is the container
// suite's to prove, with the real tools.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { $ } from 'bun'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { hostKeysScriptPath } from '../helpers/repository.ts'

const keyDirectory = '/config/ssh_host_keys'
// The key types of a first start, in the order the script generates them.
const keyTypes = ['ed25519', 'ecdsa', 'rsa']

// Absolute path to bash: the stand-in-led PATH below must resolve the
// interpreter without relying on it. bash has no long form for -c, and the
// script's own shebang names an s6-overlay helper that exists only inside a
// booted container.
const bash = Bun.which('bash') ?? '/bin/bash'

// A stand-in for a command: it appends its own name to the log, then one
// ":argument" line per argument, so an empty argument is a visible ":" line —
// a call that then fails is still a call the script made — and only after
// that runs its behaviour, which may exit non-zero. sh has no long options,
// and neither has printf's format argument.
const standIn = (command: string, ...behaviour: string[]): string =>
  [
    '#!/bin/sh',
    `printf '%s\\n' ${command} >> "$STAND_IN_LOG"`,
    'for argument in "$@"; do printf \':%s\\n\' "$argument" >> "$STAND_IN_LOG"; done',
    ...behaviour,
    'exit 0',
    '',
  ].join('\n')

// The recorded invocations, each as [command, ...arguments].
const recorded = (log: string): string[][] => {
  const invocations: string[][] = []
  for (const line of log.split('\n').filter((line) => line !== '')) {
    const last = invocations.at(-1)
    if (line.startsWith(':') && last !== undefined) {
      last.push(line.slice(1))
    } else {
      invocations.push([line])
    }
  }
  return invocations
}

const key = (keyType: string): string => `${keyDirectory}/ssh_host_${keyType}_key`

// What a first start does: the key directory, root-owned and closed to
// everyone else; then, per key type, the probe for a readable key, the
// removal of any leftovers, the generation, and the ownership and the modes
// re-asserted.
const firstStart = (): string[][] => [
  ['install', '--directory', '--owner=root', '--group=root', '--mode=0700', keyDirectory],
  ...keyTypes.flatMap((keyType) => [
    ['ssh-keygen', '-q', '-y', '-P', '', '-f', key(keyType)],
    ['rm', '--force', key(keyType), `${key(keyType)}.pub`],
    // ssh-keygen has no long options.
    ['ssh-keygen', '-q', '-t', keyType, '-N', '', '-f', key(keyType)],
    ['chown', 'root:root', key(keyType), `${key(keyType)}.pub`],
    ['chmod', '0600', key(keyType)],
    ['chmod', '0644', `${key(keyType)}.pub`],
  ]),
]

describe('init-ssh-host-keys', () => {
  let workDirectory = ''
  let logPath = ''

  beforeAll(() => {
    workDirectory = mkdtempSync(join(tmpdir(), 'workspace-webtop-init-ssh-host-keys-'))
    logPath = join(workDirectory, 'stand-in.log')
    const binDirectory = join(workDirectory, 'bin')
    mkdirSync(binDirectory)
    const standIns: Record<string, string> = {
      install: standIn('install'),
      chown: standIn('chown'),
      chmod: standIn('chmod'),
      rm: standIn('rm'),
      'ssh-keygen': standIn(
        'ssh-keygen',
        // The flags are looked up wherever they sit among the arguments.
        'for argument in "$@"; do',
        // -y reads a private key back and prints its public half: nothing is
        // readable here, as on a fresh volume.
        '  if [ "$argument" = -y ]; then exit 1; fi',
        // -t generates a key: STAND_IN_FAIL makes it fail, for the test on a
        // generation that goes wrong.
        '  if [ "$argument" = -t ] && [ -n "$STAND_IN_FAIL" ]; then exit 1; fi',
        'done',
      ),
    }
    for (const [command, source] of Object.entries(standIns)) {
      const path = join(binDirectory, command)
      writeFileSync(path, source)
      chmodSync(path, 0o755)
    }
  })

  afterAll(() => {
    if (workDirectory !== '') rmSync(workDirectory, { recursive: true, force: true })
  })

  // The real script, once, with the stand-ins first on PATH.
  const run = async (
    environment: Record<string, string> = {},
  ): Promise<{
    exitCode: number
    stdout: string
    stderr: string
    invocations: string[][]
  }> => {
    rmSync(logPath, { force: true })
    const result = await $`${bash} ${hostKeysScriptPath}`
      .env({ PATH: `${join(workDirectory, 'bin')}:${process.env.PATH ?? ''}`, STAND_IN_LOG: logPath, ...environment })
      .nothrow()
      .quiet()
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      invocations: recorded(existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''),
    }
  }

  test('a first start creates the key directory for root only, then generates one key per type', async () => {
    const result = await run()
    expect(result.exitCode).toBe(0)
    expect(result.invocations).toEqual(firstStart())
    // One line per generated key, for the service log.
    expect(result.stdout.split('\n').filter((line) => line !== '')).toEqual(
      keyTypes.map((keyType) => `[init-ssh-host-keys] generated the ${keyType} host key`),
    )
  })

  // s6 runs svc-ssh only once this oneshot succeeded: a key that cannot be
  // generated must fail the service here, not hand sshd a key it cannot load.
  test('stops at the first key it cannot generate, before asserting ownership of it', async () => {
    const result = await run({ STAND_IN_FAIL: '1' })
    expect(result.exitCode).not.toBe(0)
    expect(result.invocations).toEqual([
      ['install', '--directory', '--owner=root', '--group=root', '--mode=0700', keyDirectory],
      ['ssh-keygen', '-q', '-y', '-P', '', '-f', key('ed25519')],
      ['rm', '--force', key('ed25519'), `${key('ed25519')}.pub`],
      ['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', key('ed25519')],
    ])
    expect(result.stdout).toBe('')
  })
})
