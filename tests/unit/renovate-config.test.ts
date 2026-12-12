// Unit suite for renovate.json: the guard that keeps its rules in step with
// what they must cover. The dependency dashboard is off, so a pin no rule
// extracts, a bump typed so that it never releases, an automerge the
// repository cannot perform and a cooldown that holds a branch forever would
// each fail silently in production.
import { describe, expect, test } from 'bun:test'

import { parseBaseImages, readDockerfile } from '../helpers/dockerfile.ts'
import {
  appliesTo,
  type ExtractedDependency,
  extractDependencies,
  type RenovateConfig,
  readRenovateConfig,
} from '../helpers/renovate-rules.ts'
import { actionUses, pinnedVersionLiterals, readWorkflow } from '../helpers/workflow.ts'

const workflowFile = '.github/workflows/ci.yml'

const config: RenovateConfig = await readRenovateConfig()
const workflow = await readWorkflow()
// The name the dockerfile manager gives the base of the Workspace image: what
// a package rule must match to type its updates.
const base = parseBaseImages(await readDockerfile())[0]

// What the regex managers aimed at one file extract from its content.
const rulesFor = (filePath: string, content: string): ExtractedDependency[] =>
  config.customManagers
    .filter((manager) => appliesTo(manager, filePath))
    .flatMap((manager) => extractDependencies(manager, content))

describe('Renovate follows the Webtop image', () => {
  const rules = config.packageRules.filter((rule) => rule.matchPackageNames?.includes(base?.name ?? ''))

  test('a new build of the Webtop image is typed fix, so it publishes a patch release: the default chore prefix would ship a changed image under no new version', () => {
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule.semanticCommitType).toBe('fix')
      expect(rule.matchUpdateTypes).toContain('digest')
    }
  })

  test('a Webtop image bump is never done by hand: it merges by itself once CI is green', () => {
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule.automerge).toBe(true)
    }
  })
})

describe('Renovate merges the way the repository does', () => {
  const automerging = config.packageRules.filter((rule) => rule.automerge === true)

  test("every automerge rule merges by squash, the repository's only merge method, and through Renovate itself", () => {
    expect(automerging.length).toBeGreaterThan(0)
    for (const rule of automerging) {
      expect(rule.automergeStrategy).toBe('squash')
      expect(rule.platformAutomerge).toBe(false)
    }
  })
})

// Bun regenerates the whole lockfile, so Renovate has no release timestamp to
// age a lock file maintenance update against. Under the cooldown it treats the
// update as too new: its stability check stays pending, and the automerge
// above waits for it forever. Renovate's own security:minimumReleaseAge
// presets exempt the update type the same way.
describe('Renovate keeps the cooldown from holding lock file maintenance', () => {
  test('lock file maintenance is exempt from the cooldown: with no release timestamp to age against, the cooldown would hold its branch forever', () => {
    const exempt = config.packageRules.filter(
      (rule) => rule.matchUpdateTypes?.includes('lockFileMaintenance') && rule.minimumReleaseAge === null,
    )
    expect(exempt.length).toBeGreaterThan(0)
  })
})

describe('Renovate tracks the tooling pinned in the workflow', () => {
  const extracted = rulesFor(workflowFile, workflow)

  test('every version literal outside a comment is extracted by a regex manager', () => {
    const literals = pinnedVersionLiterals(workflow)
    expect(literals.length).toBeGreaterThan(0)
    const untracked = literals.filter(
      (literal) => !extracted.some((dependency) => dependency.matchedText.includes(literal)),
    )
    expect(untracked).toEqual([])
  })

  // The CI's own tooling is merged by hand: the release tooling runs only on
  // main, so no pull request can exercise its bump. It stays out of the
  // grouped PRs, so nothing else waits on that review.
  test('a bump of that tooling is merged by hand and keeps a pull request of its own', () => {
    expect(extracted.length).toBeGreaterThan(0)
    for (const dependency of extracted) {
      const mergedByHand = config.packageRules.some(
        (rule) => rule.automerge === false && rule.matchDepNames?.includes(dependency.depName),
      )
      expect(mergedByHand, dependency.depName).toBe(true)

      const groups = config.packageRules.filter((rule) => rule.groupName !== undefined)
      expect(
        groups.some((rule) => rule.matchDepNames?.includes(dependency.depName)),
        `${dependency.depName} is grouped`,
      ).toBe(false)
      expect(
        groups.some((rule) => rule.matchDepNames?.includes(`!${dependency.depName}`)),
        `${dependency.depName} is not kept out of the groups`,
      ).toBe(true)
    }
  })

  // A moving tag would change what a workflow runs without a pull request
  // saying so; the comment is how Renovate knows which version a SHA is.
  test('every GitHub Action is pinned by commit SHA, with its version in a comment', () => {
    const uses = actionUses(workflow)
    expect(uses.length).toBeGreaterThan(0)
    for (const use of uses) {
      expect(use.reference, use.reference).toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)?@[0-9a-f]{40}$/)
      expect(use.version, use.reference).toMatch(/^v\d+\.\d+\.\d+$/)
    }
  })
})
