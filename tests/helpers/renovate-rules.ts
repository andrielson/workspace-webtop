// A reading of the Renovate configuration (renovate.json): which files its
// regex custom managers apply to, what they extract from a file's content,
// and what its package rules decide. The dependency dashboard is off, so a
// pin no rule extracts, a bump typed so that it never releases, an automerge
// the repository cannot perform and a cooldown that holds a branch forever
// each fail silently in production; the unit suite proves the opposite
// against these readings.
import { renovateConfigPath } from './repository.ts'

export interface RegexManager {
  description: string
  managerFilePatterns: string[]
  matchStrings: string[]
  // Renovate falls back to a `depName` capture group of the matchString.
  depNameTemplate?: string
  // Renovate falls back to a `datasource` capture group of the matchString.
  datasourceTemplate?: string
}

export interface ExtractedDependency {
  description: string
  depName: string
  datasource: string
  currentValue: string
  // The text the matchString matched.
  matchedText: string
}

export interface PackageRule {
  description: string
  // `matchDepNames` entries: a name, or `!<name>` to exclude one.
  matchDepNames?: string[]
  matchPackageNames?: string[]
  matchUpdateTypes?: string[]
  groupName?: string
  automerge?: boolean
  platformAutomerge?: boolean
  automergeStrategy?: string
  semanticCommitType?: string
  // `null` lifts, for the updates a rule matches, the cooldown set elsewhere.
  minimumReleaseAge?: string | null
}

export interface RenovateConfig {
  customManagers: RegexManager[]
  packageRules: PackageRule[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const isRegexManager = (value: unknown): value is RegexManager =>
  isRecord(value) &&
  value.customType === 'regex' &&
  typeof value.description === 'string' &&
  isStringArray(value.managerFilePatterns) &&
  isStringArray(value.matchStrings) &&
  (value.depNameTemplate === undefined || typeof value.depNameTemplate === 'string') &&
  (value.datasourceTemplate === undefined || typeof value.datasourceTemplate === 'string')

const isPackageRule = (value: unknown): value is PackageRule =>
  isRecord(value) &&
  typeof value.description === 'string' &&
  ['matchDepNames', 'matchPackageNames', 'matchUpdateTypes'].every(
    (key) => value[key] === undefined || isStringArray(value[key]),
  ) &&
  ['groupName', 'automergeStrategy', 'semanticCommitType'].every(
    (key) => value[key] === undefined || typeof value[key] === 'string',
  ) &&
  ['automerge', 'platformAutomerge'].every((key) => value[key] === undefined || typeof value[key] === 'boolean') &&
  (value.minimumReleaseAge === undefined ||
    typeof value.minimumReleaseAge === 'string' ||
    value.minimumReleaseAge === null)

export const readRenovateConfig = async (): Promise<RenovateConfig> => {
  const config: unknown = JSON.parse(await Bun.file(renovateConfigPath).text())
  if (!isRecord(config) || !Array.isArray(config.packageRules)) {
    throw new Error('renovate.json carries no packageRules list')
  }
  // An absent customManagers key reads as no manager at all.
  const customManagers: unknown[] = Array.isArray(config.customManagers) ? config.customManagers : []
  return {
    customManagers: customManagers.map((manager) => {
      if (!isRegexManager(manager)) throw new Error(`not a regex custom manager: ${JSON.stringify(manager)}`)
      return manager
    }),
    packageRules: config.packageRules.map((rule) => {
      if (!isPackageRule(rule)) throw new Error(`not a package rule: ${JSON.stringify(rule)}`)
      return rule
    }),
  }
}

// Renovate writes a file pattern as a regex between slashes, `/^\.github\/…/`.
const filePatternBody = (pattern: string): string =>
  pattern.length > 1 && pattern.startsWith('/') && pattern.endsWith('/') ? pattern.slice(1, -1) : pattern

export const appliesTo = (manager: RegexManager, filePath: string): boolean =>
  manager.managerFilePatterns.some((pattern) => new RegExp(filePatternBody(pattern)).test(filePath))

const templatePattern = /\{\{\{(?<name>\w+)\}\}\}/g

// Renovate templates: `{{{name}}}` inserts a named capture group of the match.
const resolveTemplate = (template: string, groups: Record<string, string | undefined>): string =>
  [...template.matchAll(templatePattern)].reduce(
    (resolved, match) => resolved.replace(match[0], groups[match.groups?.name ?? ''] ?? ''),
    template,
  )

// The dependencies a manager extracts from `content`: one per match of each
// of its matchStrings, with the templates resolved.
export const extractDependencies = (manager: RegexManager, content: string): ExtractedDependency[] => {
  const dependencies: ExtractedDependency[] = []
  for (const [index, pattern] of manager.matchStrings.entries()) {
    for (const match of content.matchAll(new RegExp(pattern, 'g'))) {
      const groups = { ...match.groups }
      const currentValue = groups.currentValue
      if (currentValue === undefined) {
        throw new Error(`matchString ${index} of "${manager.description}" captured no currentValue`)
      }
      dependencies.push({
        description: manager.description,
        depName: resolveTemplate(manager.depNameTemplate ?? groups.depName ?? '', groups),
        datasource: resolveTemplate(manager.datasourceTemplate ?? groups.datasource ?? '', groups),
        currentValue,
        matchedText: match[0],
      })
    }
  }
  return dependencies
}
