// Docker availability for the Docker-dependent suites (the container suite):
// those files `skipIf` the gate below, so a Docker-less `bun test` stays green
// and honest — a skip is visible in the output, not a silent pass.
//
// The probe is `docker info` rather than a bare /var/run/docker.sock stat: it
// proves the CLI exists *and* a daemon actually answers (a socket file with a
// dead daemon would otherwise turn the suite into failures), and it honors
// DOCKER_HOST, so rootless and remote-daemon setups probe correctly too.
let cached: boolean | undefined

// One `docker info` probe per test process. A missing binary, a non-zero exit
// and a daemon that does not answer within ten seconds all count as
// unavailable.
export const isDockerAvailable = (): boolean => {
  if (cached === undefined) {
    try {
      const probe = Bun.spawnSync({
        cmd: ['docker', 'info'],
        stdout: 'ignore',
        stderr: 'ignore',
        timeout: 10_000,
      })
      cached = probe.exitCode === 0
    } catch {
      // A missing `docker` binary (or a wedged CLI) is just "unavailable".
      cached = false
    }
  }
  return cached
}

// What a Docker-dependent suite does, given the probe's answer: `false` to
// run, `true` to skip. Without Docker on a developer machine the suite skips,
// with the visible notice the skip markers themselves cannot carry. Under CI
// the same condition throws instead: a wedged daemon must never leave a
// required check green with everything skipped.
export const dockerSuiteSkipped = (available: boolean, ci: boolean): boolean => {
  if (available) {
    return false
  }
  if (ci) {
    throw new Error('docker: unavailable in CI, where the Docker-dependent suites must run')
  }
  console.warn('docker: unavailable — the container suite will skip (Docker is optional for `bun test`)')
  return true
}
