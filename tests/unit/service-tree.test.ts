// Unit suite for the service tree helpers (tests/helpers/service-tree.ts):
// the file listing the container suite mirrors against the image, and the
// check of the s6 service contract the repository documents (AGENTS.md,
// Workspace image), driven here on hand-built trees — a valid one, then one
// broken file at a time — before the image suite applies it to the real tree.
import { afterAll, describe, expect, test } from 'bun:test'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expectedImageMode, listFiles, readServiceTree, serviceTreeViolations } from '../helpers/service-tree.ts'

describe('listFiles', () => {
  const dirs: string[] = []

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  test('lists every file below the root, at any depth, as sorted POSIX paths relative to it', () => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-webtop-service-tree-'))
    dirs.push(root)
    // The marker files s6 looks for are empty: an empty file is still a file.
    mkdirSync(join(root, 'svc-web', 'dependencies.d'), { recursive: true })
    mkdirSync(join(root, 'user', 'contents.d'), { recursive: true })
    writeFileSync(join(root, 'user', 'contents.d', 'svc-web'), '')
    writeFileSync(join(root, 'svc-web', 'dependencies.d', 'init-services'), '')
    writeFileSync(join(root, 'svc-web', 'type'), 'longrun\n')

    expect(listFiles(root)).toEqual(['svc-web/dependencies.d/init-services', 'svc-web/type', 'user/contents.d/svc-web'])
  })
})

// A valid tree: one oneshot and one longrun, laid out as AGENTS.md describes.
// The names differ from the repository's own services on purpose: nothing in
// the check may know them.
const validTree = (): Map<string, string> =>
  new Map([
    ['init-keys/type', 'oneshot\n'],
    ['init-keys/up', '/etc/s6-overlay/s6-rc.d/init-keys/run.sh\n'],
    ['init-keys/run.sh', '#!/usr/bin/with-contenv bash\necho keys\n'],
    ['init-keys/dependencies.d/init-services', ''],
    ['svc-web/type', 'longrun\n'],
    ['svc-web/run', '#!/usr/bin/with-contenv bash\n# A comment.\nexec /etc/s6-overlay/s6-rc.d/svc-web/run.sh "$@"\n'],
    ['svc-web/run.sh', '#!/usr/bin/with-contenv bash\nexec sleep infinity\n'],
    ['svc-web/dependencies.d/init-services', ''],
    ['svc-web/dependencies.d/init-keys', ''],
    ['user/contents.d/init-keys', ''],
    ['user/contents.d/svc-web', ''],
  ])

// The valid tree with one file replaced, or removed when content is undefined.
const broken = (path: string, content: string | undefined): Map<string, string> => {
  const tree = validTree()
  if (content === undefined) {
    tree.delete(path)
  } else {
    tree.set(path, content)
  }
  return tree
}

describe('serviceTreeViolations', () => {
  test('lists nothing for a tree that follows the contract', () => {
    expect(serviceTreeViolations(validTree())).toEqual([])
  })

  test.each([
    ['no type file', broken('svc-web/type', undefined), 'svc-web: the type file is missing'],
    ['an unknown type', broken('svc-web/type', 'daemon\n'), 'svc-web: type is "daemon", not longrun or oneshot'],
    ['no run.sh', broken('svc-web/run.sh', undefined), 'svc-web: run.sh is missing'],
    [
      'a longrun without a run file',
      broken('svc-web/run', undefined),
      'svc-web: a longrun needs a run file, the entry point name s6 requires',
    ],
    [
      'a run file with another shebang',
      broken('svc-web/run', '#!/bin/bash\nexec /etc/s6-overlay/s6-rc.d/svc-web/run.sh "$@"\n'),
      'svc-web: run must start with the shebang #!/usr/bin/with-contenv bash',
    ],
    [
      'a run file that execs run.sh by a relative path',
      broken('svc-web/run', '#!/usr/bin/with-contenv bash\nexec ./run.sh "$@"\n'),
      'svc-web: run must end with exec /etc/s6-overlay/s6-rc.d/svc-web/run.sh "$@"',
    ],
    [
      'a oneshot that carries a run file',
      broken('init-keys/run', '#!/usr/bin/with-contenv bash\necho keys\n'),
      'init-keys: a oneshot has no run file',
    ],
    [
      'an up file that names run.sh by a relative path',
      broken('init-keys/up', './run.sh\n'),
      'init-keys: up must name /etc/s6-overlay/s6-rc.d/init-keys/run.sh',
    ],
    [
      'no dependency on init-services',
      broken('init-keys/dependencies.d/init-services', undefined),
      'init-keys: dependencies.d/init-services is missing',
    ],
    [
      'no file in user/contents.d',
      broken('user/contents.d/svc-web', undefined),
      'svc-web: user/contents.d/svc-web is missing, so s6 never starts the service',
    ],
    [
      'a file in user/contents.d that names no service',
      broken('user/contents.d/svc-gone', ''),
      'user/contents.d/svc-gone: no service of that name exists',
    ],
  ])('reports %s and nothing else', (_name, tree, violation) => {
    expect(serviceTreeViolations(tree)).toEqual([violation])
  })

  test('reports every violation of a tree that breaks the contract more than once', () => {
    const tree = broken('svc-web/run', '#!/bin/sh\nexec sleep infinity\n')
    tree.delete('user/contents.d/init-keys')
    expect(serviceTreeViolations(tree)).toEqual([
      'init-keys: user/contents.d/init-keys is missing, so s6 never starts the service',
      'svc-web: run must start with the shebang #!/usr/bin/with-contenv bash',
    ])
  })
})

// The mode the Dockerfile gives each file of the tree in the image: the three
// entry points are executable, everything else is a plain file.
describe('expectedImageMode', () => {
  test.each([
    ['init-ssh-host-keys/run.sh', '755'],
    ['svc-ssh/run', '755'],
    ['svc-ssh/run.sh', '755'],
    ['init-ssh-host-keys/type', '644'],
    ['init-ssh-host-keys/up', '644'],
    ['svc-ssh/dependencies.d/init-services', '644'],
    ['user/contents.d/svc-ssh', '644'],
  ] as const)('gives %s the mode %s', (path, mode) => {
    expect(expectedImageMode(path)).toBe(mode)
  })
})

// The repository's own tree, through the same check.
describe('the repository service tree', () => {
  const tree = readServiceTree()
  const services = [...new Set([...tree.keys()].map((path) => path.split('/')[0]))]
    .filter((name) => name !== 'user')
    .sort()

  test('follows the s6 service contract', () => {
    expect(serviceTreeViolations(tree)).toEqual([])
  })

  // The two services of the SSH server, and the order between them: the
  // server waits for its host keys before it starts.
  test('registers the host-key oneshot and the server longrun, the latter depending on the former', () => {
    expect(services).toEqual(['init-ssh-host-keys', 'svc-ssh'])
    expect(tree.has('svc-ssh/dependencies.d/init-ssh-host-keys')).toBe(true)
  })
})
