// Unit suite for the release build script (scripts/release-image.sh): the
// version-to-buildx contract, exercised without a registry. The real script
// runs under `sh` with a stand-in `docker` first on PATH: the stand-in
// records its argv instead of building anything, so the captured command line
// is the one semantic-release's exec plugin runs in the release job.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { releaseImagePath, repositoryRoot } from '../helpers/repository.ts'
import { cacheSource, readWorkflow, releaseRepository } from '../helpers/workflow.ts'

// The image the release job publishes: GHCR, under the repository it guards
// on. Nothing here writes the name a second time.
const workflow = await readWorkflow()
const image = `ghcr.io/${releaseRepository(workflow)}`
const source = `https://github.com/${releaseRepository(workflow)}`

let standInDirectory = ''

beforeAll(() => {
  standInDirectory = mkdtempSync(join(tmpdir(), 'workspace-webtop-release-image-'))
  const docker = join(standInDirectory, 'docker')
  writeFileSync(
    docker,
    [
      '#!/bin/sh',
      // Its own process ID, then one ":argument" line per argv word, so an
      // empty argument is a visible ":" line rather than blank-looking text.
      'printf \'%s\\n\' "$$"',
      'for argument in "$@"; do printf \':%s\\n\' "$argument"; done',
      'exit 0',
      '',
    ].join('\n'),
  )
  chmodSync(docker, 0o755)
})

afterAll(() => {
  rmSync(standInDirectory, { force: true, recursive: true })
})

interface ScriptResult {
  exitCode: number | null
  // The process ID of the `sh` that ran the script.
  pid: number | undefined
  stdoutLines: string[]
  stderrText: string
}

// The script once, from a directory that is not the repository: the build
// context must come from the script's own location, never from the CWD.
const runScript = (versionArguments: string[]): ScriptResult => {
  const result = spawnSync('sh', [releaseImagePath, ...versionArguments], {
    cwd: standInDirectory,
    // The stand-in first on PATH: the script `exec`s `docker`, resolved there.
    env: { PATH: [standInDirectory, process.env.PATH].filter(Boolean).join(':') },
    encoding: 'utf8',
  })
  return {
    exitCode: result.status,
    pid: result.pid,
    stdoutLines: (result.stdout ?? '').split('\n').filter((line) => line !== ''),
    stderrText: result.stderr ?? '',
  }
}

// The argv words the exec'd docker received, its own name excluded.
const dockerArguments = (result: ScriptResult): string[] => result.stdoutLines.slice(1).map((line) => line.slice(1))

describe('release-image.sh version-to-buildx contract', () => {
  test('a bare X.Y.Z version builds and pushes vX.Y.Z and latest with the release mechanics', () => {
    const result = runScript(['1.2.3'])
    expect(result.exitCode).toBe(0)
    expect(dockerArguments(result)).toEqual([
      'buildx',
      'build',
      '--push',
      '--pull',
      '--platform',
      'linux/amd64',
      '--tag',
      `${image}:v1.2.3`,
      '--tag',
      `${image}:latest`,
      '--label',
      'org.opencontainers.image.version=1.2.3',
      '--label',
      `org.opencontainers.image.source=${source}`,
      '--cache-from',
      `type=registry,ref=${image}:buildcache`,
      '--cache-to',
      `type=registry,ref=${image}:buildcache,mode=max`,
      '--cache-to',
      'type=inline',
      join(repositoryRoot, 'src'),
    ])
  })

  // A forked docker would hand its exit code to a shell that has already done
  // its work; the exec'd one hands it straight to semantic-release, so a
  // failed push fails the release and no tag is created.
  test('exec replaces the shell: docker runs as the script process itself', () => {
    const result = runScript(['1.2.3'])
    expect(result.exitCode).toBe(0)
    expect(result.stdoutLines[0]).toBe(String(result.pid))
  })

  // The exec plugin runs `scripts/release-image.sh <version>` through a
  // shell from the checkout root: by its path, never through `sh <file>`, so
  // the file has to carry its executable bit or the release job cannot start
  // it. Every other test here runs it through `sh` and would not notice.
  test('is executable: the exec plugin runs it by its path', () => {
    expect(statSync(releaseImagePath).mode & 0o111).not.toBe(0)
  })

  // The Test suite job pulls the latest release to warm its build cache: that
  // has to be the image this script pushes as latest, which carries the
  // inline cache half.
  test('the Test suite job warms its build cache from the image the release pushes as latest', () => {
    expect(cacheSource(workflow)).toBe(`${image}:latest`)
  })

  // semantic-release passes one bare version. Anything else — no argument,
  // a leading v (which would double up as a vv… tag), a wrong or an empty
  // segment, a prerelease suffix — must fail before the registry is touched:
  // better a failed release than a malformed tag pushed for good.
  test.each([
    ['no argument', []],
    ['two arguments', ['1.2.3', '1.2.4']],
    ['a leading v', ['v1.2.3']],
    ['a missing segment', ['1.2']],
    ['a fourth segment', ['1.2.3.4']],
    ['an empty segment', ['1..2']],
    ['a prerelease suffix', ['1.2.3-rc.1']],
  ])('%s exits 64 with the usage, without invoking docker', (_case, versionArguments) => {
    const result = runScript(versionArguments)
    expect(result.exitCode).toBe(64)
    expect(result.stdoutLines).toEqual([])
    expect(result.stderrText).toContain('usage: release-image X.Y.Z')
  })

  test.each([
    ['a leading v', ['v1.2.3']],
    ['a missing segment', ['1.2']],
    ['a fourth segment', ['1.2.3.4']],
    ['an empty segment', ['1..2']],
    ['a prerelease suffix', ['1.2.3-rc.1']],
  ])('%s is refused as a version that is not a bare X.Y.Z', (_case, versionArguments) => {
    const result = runScript(versionArguments)
    expect(result.stderrText).toContain(`${versionArguments[0]}: not a bare X.Y.Z version`)
  })
})
