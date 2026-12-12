// Readers for the CI workflow (.github/workflows/ci.yml): the repository it
// releases, the pins it carries and the actions it uses, turned into the
// values the suites assert against.
import { workflowPath } from './repository.ts'

export const readWorkflow = async (): Promise<string> => await Bun.file(workflowPath).text()

// The image the Test suite job pulls to warm its build cache: the value of
// its CACHE_SOURCE environment variable.
export const cacheSource = (workflow: string): string => {
  const source = /^\s*CACHE_SOURCE: (?<source>\S+)$/m.exec(workflow)?.groups?.source
  if (source === undefined) {
    throw new Error('the workflow names no CACHE_SOURCE')
  }
  return source
}

// The repository the release job publishes as: the `github.repository`
// comparison its own condition guards on, `owner/name`.
export const releaseRepository = (workflow: string): string => {
  const repository = /github\.repository == '(?<repository>[\w.-]+\/[\w.-]+)'/.exec(workflow)?.groups?.repository
  if (repository === undefined) {
    throw new Error('the workflow guards no release job on github.repository')
  }
  return repository
}

// The version literals a workflow pins, outside its comments: every one of
// them is a dependency Renovate must track.
export const pinnedVersionLiterals = (workflow: string): string[] =>
  [...workflow.matchAll(/v?\d+\.\d+\.\d+/g)].flatMap((literal) => {
    const lineStart = workflow.lastIndexOf('\n', literal.index) + 1
    const before = workflow.slice(lineStart, literal.index)
    return before.includes('#') ? [] : [literal[0]]
  })

export interface ActionUse {
  // `owner/repo` or `owner/repo/path`; undefined when the line has no comment naming a version.
  reference?: string
  // The version of the comment, e.g. v7.0.1; undefined when the line has none.
  version?: string
}

// Every `uses:` line: the action it names and the version its comment states.
export const actionUses = (workflow: string): ActionUse[] =>
  [...workflow.matchAll(/^\s*uses: (?<line>.*)$/gm)].map((use) => {
    const pinned = /^(?<reference>\S+) # (?<version>v\d+\.\d+\.\d+)$/.exec(use.groups?.line ?? '')
    const { reference, version } = pinned?.groups ?? {}
    return { reference, version }
  })
