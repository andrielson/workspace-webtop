// Unit suite for the polling helper (tests/helpers/poll-until.ts), run
// without Docker. The Docker suites rely on it for everything that has no
// completion signal of its own — `up --wait` gates on containers running,
// not on sshd or the Embedded Docker answering — so the deadline semantics
// are worth pinning: a probe that is not ready yet, the error the caller
// wrote once the deadline passes, and a probe that fails fast.
import { describe, expect, test } from 'bun:test'

import { pollUntil } from '../helpers/poll-until.ts'

describe('pollUntil', () => {
  test('returns the first value the probe yields, retrying while it is not ready', async () => {
    let attempts = 0
    const found = await pollUntil(
      async () => {
        attempts += 1
        return attempts < 3 ? undefined : 'ready'
      },
      1_000,
      5,
      async () => new Error('never used'),
    )
    expect(found).toBe('ready')
    expect(attempts).toBe(3)
  })

  test('throws the error the caller builds once the deadline passes', async () => {
    let attempts = 0
    const failure = await pollUntil(
      async () => {
        attempts += 1
        return undefined
      },
      40,
      5,
      async () => new Error('not ready within 40 ms'),
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('not ready within 40 ms')
    // Polled more than once inside the budget, and gave up around it rather
    // than at the first miss.
    expect(attempts).toBeGreaterThan(1)
    expect(attempts).toBeLessThan(20)
  })

  // A probe that wants to fail fast throws, and the throw propagates: the
  // deadline, not the first error, only decides for probes that return
  // undefined.
  test('propagates a probe that throws instead of retrying it', async () => {
    let attempts = 0
    const failure = await pollUntil(
      async () => {
        attempts += 1
        throw new Error('the container exited')
      },
      1_000,
      5,
      async () => new Error('never used'),
    ).catch((error: unknown) => error)
    expect((failure as Error).message).toBe('the container exited')
    expect(attempts).toBe(1)
  })

  test('waits the interval between two attempts', async () => {
    const started = Date.now()
    await pollUntil(
      async () => (Date.now() - started >= 60 ? 'ready' : undefined),
      1_000,
      20,
      async () => new Error('never used'),
    )
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(60)
    expect(elapsed).toBeLessThan(500)
  })
})
