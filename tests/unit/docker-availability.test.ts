// Unit suite for the Docker gate of the Docker-dependent suites
// (tests/helpers/docker-availability.ts): the decision between running,
// skipping with a visible notice and refusing to skip under CI, given the
// probe's answer. The probe itself is not exercised here — the unit suite
// needs no Docker; every `bun test` run without it shows the skip path.
import { describe, expect, spyOn, test } from 'bun:test'

import { dockerSuiteSkipped } from '../helpers/docker-availability.ts'

describe('the Docker gate', () => {
  test('runs the suite when Docker answers, under CI or not', () => {
    expect(dockerSuiteSkipped(true, false)).toBe(false)
    expect(dockerSuiteSkipped(true, true)).toBe(false)
  })

  test('skips the suite with a visible notice when Docker is unavailable', () => {
    // Silenced here only: the notice is asserted, not printed — Docker may
    // well be available on the machine running the unit suite.
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(dockerSuiteSkipped(false, false)).toBe(true)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toContain('docker: unavailable')
    } finally {
      warn.mockRestore()
    }
  })

  // The property CI relies on: a wedged daemon fails the job instead of
  // leaving a required check green with everything skipped.
  test('refuses to skip under CI', () => {
    expect(() => dockerSuiteSkipped(false, true)).toThrow('unavailable in CI')
  })
})
