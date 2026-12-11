import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

import { serviceTreeDirectory } from './repository.ts'

// Every file below `root`, at any depth, as POSIX paths relative to it, sorted.
export const listFiles = (root: string): string[] =>
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((entry) => statSync(join(root, entry)).isFile())
    .map((entry) => entry.split(sep).join('/'))
    .sort()

// The s6 service tree as the check below reads it: each file's path relative
// to s6-rc.d, mapped to its content.
export type ServiceTree = ReadonlyMap<string, string>

export const readServiceTree = (root: string = serviceTreeDirectory): Map<string, string> =>
  new Map(listFiles(root).map((path) => [path, readFileSync(join(root, path), 'utf8')]))

// The entry point of a longrun: the name s6 requires.
const runShebang = '#!/usr/bin/with-contenv bash'
const serviceTreeRoot = '/etc/s6-overlay/s6-rc.d'

// What is wrong with a service tree measured against the contract the
// repository documents (AGENTS.md, Workspace image): one line per violation,
// naming the service. s6 copies only `run` into its compiled database, so
// every path a service names for itself must be absolute; a oneshot has no
// `run` at all, its `up` file names its script; and a service starts at boot
// only with a file of its name in user/contents.d/.
export const serviceTreeViolations = (tree: ServiceTree): string[] => {
  const violations: string[] = []
  const services = [...new Set([...tree.keys()].map((path) => path.split('/')[0]))]
    .filter((name) => name !== 'user')
    .sort()

  for (const service of services) {
    const type = tree.get(`${service}/type`)?.trim()
    const run = tree.get(`${service}/run`)
    const up = tree.get(`${service}/up`)
    const script = `${serviceTreeRoot}/${service}/run.sh`

    if (type === undefined) {
      violations.push(`${service}: the type file is missing`)
    } else if (type !== 'longrun' && type !== 'oneshot') {
      violations.push(`${service}: type is "${type}", not longrun or oneshot`)
    }
    if (!tree.has(`${service}/run.sh`)) {
      violations.push(`${service}: run.sh is missing`)
    }
    if (type === 'longrun') {
      if (run === undefined) {
        violations.push(`${service}: a longrun needs a run file, the entry point name s6 requires`)
      } else if (!run.startsWith(`${runShebang}\n`)) {
        violations.push(`${service}: run must start with the shebang ${runShebang}`)
      } else if (!run.trimEnd().endsWith(`exec ${script} "$@"`)) {
        violations.push(`${service}: run must end with exec ${script} "$@"`)
      }
    }
    if (type === 'oneshot') {
      if (run !== undefined) {
        violations.push(`${service}: a oneshot has no run file`)
      }
      if (up?.trim() !== script) {
        violations.push(`${service}: up must name ${script}`)
      }
    }
    if (!tree.has(`${service}/dependencies.d/init-services`)) {
      violations.push(`${service}: dependencies.d/init-services is missing`)
    }
    if (!tree.has(`user/contents.d/${service}`)) {
      violations.push(`${service}: user/contents.d/${service} is missing, so s6 never starts the service`)
    }
  }

  // A file in user/contents.d/ that names no service would silently start
  // nothing.
  for (const path of tree.keys()) {
    const registered = /^user\/contents\.d\/([^/]+)$/.exec(path)?.[1]
    if (registered !== undefined && !services.includes(registered)) {
      violations.push(`user/contents.d/${registered}: no service of that name exists`)
    }
  }

  return violations
}

// The mode the Dockerfile gives a file of the tree in the image: the entry
// points it lists in its `chmod 0755` (each run and run.sh) are executable,
// everything else is a plain 0644 file.
export const expectedImageMode = (path: string): '755' | '644' => {
  const name = path.split('/').at(-1)
  return name === 'run' || name === 'run.sh' ? '755' : '644'
}
