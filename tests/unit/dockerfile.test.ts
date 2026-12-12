// Unit suite for the Dockerfile readers (tests/helpers/dockerfile.ts): the
// suites never write an image reference, a copied path or an exposed port a
// second time, so the readers must see exactly what the Dockerfile says —
// across continuation lines, comments, flags and either case of an
// instruction.
import { describe, expect, test } from 'bun:test'

import { resolve } from 'node:path'

import { parseBaseImages, parseCopies, parseExposedPorts, readDockerfile } from '../helpers/dockerfile.ts'
import { buildContextDirectory, daemonJsonPath, serviceTreeDirectory, sshdConfigPath } from '../helpers/repository.ts'

const digest = `sha256:${'a'.repeat(64)}`

const sample = [
  '# a comment that mentions FROM not-an-image and EXPOSE 80',
  `FROM example/base:1.2@${digest}`,
  'RUN apt-get update \\',
  '  && apt-get install --yes curl',
  'COPY --chown=root:root a.conf b.conf /etc/ \\',
  '  --link',
  'COPY tree/ /etc/tree/',
  'expose 22 8080/tcp',
].join('\n')

describe('parseBaseImages', () => {
  test('reads every FROM: repository, tag and digest', () => {
    expect(parseBaseImages(sample)).toEqual([{ name: 'example/base', tag: '1.2', digest }])
  })

  test('reads a reference with a registry port without mistaking it for the tag', () => {
    expect(parseBaseImages(`FROM registry.example:5000/team/base@${digest}\n`)).toEqual([
      { name: 'registry.example:5000/team/base', tag: undefined, digest },
    ])
  })

  test('reads scratch and an undigested reference without inventing parts', () => {
    expect(parseBaseImages('FROM scratch\n')).toEqual([{ name: 'scratch', tag: undefined, digest: undefined }])
    expect(parseBaseImages('FROM example/base:latest\n')).toEqual([
      { name: 'example/base', tag: 'latest', digest: undefined },
    ])
  })
})

describe('parseCopies', () => {
  test('reads each COPY across continuation lines, skipping flags', () => {
    expect(parseCopies(sample)).toEqual([
      { sources: ['a.conf', 'b.conf'], target: '/etc/' },
      { sources: ['tree/'], target: '/etc/tree/' },
    ])
  })

  test('refuses the JSON-array form of COPY instead of mis-parsing it', () => {
    expect(() => parseCopies('COPY ["a", "/a"]\n')).toThrow('JSON-array')
  })
})

describe('parseExposedPorts', () => {
  test('reads the exposed ports as written', () => {
    expect(parseExposedPorts(sample)).toEqual(['22', '8080/tcp'])
  })
})

// The repository Dockerfile, read through the same readers: nothing below
// writes a digest or a source path — each expected value is a fact about the
// image that lives outside the Dockerfile.
describe('the repository Dockerfile', () => {
  const dockerfile = readDockerfile()

  test('builds from linuxserver/webtop, pinned by digest, in a single stage', async () => {
    const [base, ...furtherStages] = parseBaseImages(await dockerfile)
    expect(furtherStages).toEqual([])
    expect(base?.name).toBe('linuxserver/webtop')
    expect(base?.tag).toBeTruthy()
    // The rolling tag Renovate can follow: a digest, never a bare tag.
    expect(base?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  test('exposes port 22, where the SSH server listens', async () => {
    const ports = parseExposedPorts(await dockerfile).map((port) => port.split('/')[0])
    expect(ports).toContain('22')
  })

  test('copies to /etc/docker/daemon.json a configuration that keeps the Embedded Docker data in a directory of its own under /config', async () => {
    // dockerd reads its configuration from that path by default.
    const copy = parseCopies(await dockerfile).find((instruction) => instruction.target === '/etc/docker/daemon.json')
    expect(copy?.sources).toHaveLength(1)
    // The file the suites read is the file the Dockerfile copies: the helper
    // path and the Dockerfile cannot drift apart.
    expect(copy?.sources.map((source) => resolve(buildContextDirectory, source))).toEqual([daemonJsonPath])

    const daemon = JSON.parse(await Bun.file(daemonJsonPath).text()) as Record<string, unknown>
    // Under /config — the volume that survives a Recreation — as a single
    // directory directly below it: not /config itself, and not a path nested
    // deeper, whose missing parents the daemon would create as root
    // (docs/adr/0002-embedded-docker-data-directory-under-config.md).
    expect(daemon['data-root']).toMatch(/^\/config\/[^/]+$/)
  })

  test('copies the SSH server policy to the path sshd reads by default', async () => {
    const copy = parseCopies(await dockerfile).find((instruction) => instruction.target === '/etc/ssh/sshd_config')
    expect(copy?.sources.map((source) => resolve(buildContextDirectory, source))).toEqual([sshdConfigPath])
  })

  test('copies the service tree to where s6-overlay reads it', async () => {
    const copy = parseCopies(await dockerfile).find((instruction) => instruction.target === '/etc/s6-overlay/')
    expect(copy?.sources.map((source) => resolve(buildContextDirectory, source))).toEqual([
      resolve(serviceTreeDirectory, '..'),
    ])
  })
})
