// Unit suite for the commitlint configuration (commitlint.config.js): the
// pull request title gate the Hygiene job applies. Squash merges make the
// title the commit, and the commit is what semantic-release analyses, so a
// non-conventional title silently releases nothing. The locally installed CLI
// runs under Bun, as it does in CI: no network and no git history, since
// --edit reads the message from a file.
import { describe, expect, test } from 'bun:test'
import { $ } from 'bun'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { repositoryRoot } from '../helpers/repository.ts'

// The executable the Hygiene job reaches through `bunx commitlint`.
const commitlint = join(repositoryRoot, 'node_modules', '.bin', 'commitlint')

// What the gate says about one pull request title.
const lintTitle = async (title: string): Promise<{ exitCode: number; outputText: string }> => {
  const messageDirectory = mkdtempSync(join(tmpdir(), 'workspace-webtop-commitlint-'))
  const messageFile = join(messageDirectory, 'title')
  writeFileSync(messageFile, `${title}\n`)
  const result = await $`${commitlint} --edit ${messageFile}`.cwd(repositoryRoot).quiet().nothrow()
  rmSync(messageDirectory, { force: true, recursive: true })
  return {
    exitCode: result.exitCode,
    outputText: `${result.stdout.toString()}${result.stderr.toString()}`,
  }
}

describe('commitlint pull request title gate', () => {
  test('a conventional title passes', async () => {
    const result = await lintTitle('ci: wire semantic-release')
    expect(result.exitCode).toBe(0)
  })

  test('a conventional title with a scope and a breaking bang passes', async () => {
    const result = await lintTitle('fix(ssh)!: change the authentication surface')
    expect(result.exitCode).toBe(0)
  })

  test('a plain-English title fails: it would silently release nothing', async () => {
    const result = await lintTitle('Wire semantic-release and friends')
    expect(result.exitCode).not.toBe(0)
    expect(result.outputText).toContain('type-empty')
    expect(result.outputText).toContain('subject-empty')
  })

  test('a wrong commit type fails', async () => {
    const result = await lintTitle('feature: wire semantic-release')
    expect(result.exitCode).not.toBe(0)
    expect(result.outputText).toContain('type-enum')
  })
})
