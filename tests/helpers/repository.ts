import { join } from 'node:path'

// Repository layout shared by the suites: every path is resolved from this
// file, so a suite behaves the same from any working directory.
export const repositoryRoot = join(import.meta.dir, '..', '..')

// The Workspace image: its Dockerfile, its build context and the files it
// copies in.
export const dockerfilePath = join(repositoryRoot, 'src', 'Dockerfile')
export const buildContextDirectory = join(repositoryRoot, 'src')
export const daemonJsonPath = join(repositoryRoot, 'src', 'docker', 'daemon.json')
export const sshdConfigPath = join(repositoryRoot, 'src', 'ssh', 'sshd_config')
export const serviceTreeDirectory = join(repositoryRoot, 'src', 's6-overlay', 's6-rc.d')
export const hostKeysScriptPath = join(serviceTreeDirectory, 'init-ssh-host-keys', 'run.sh')

// The test stack: the Compose fixture and the record of its per-worktree
// identity (tests/helpers/compose-project.ts).
export const composeFilePath = join(repositoryRoot, 'tests', 'fixtures', 'docker-compose.yml')
export const composeEnvPath = join(repositoryRoot, 'tests', '.env')

// The release tooling: the workflow that gates and publishes, the script that
// builds and pushes the release image, and the configurations commitlint and
// Renovate read.
export const workflowPath = join(repositoryRoot, '.github', 'workflows', 'ci.yml')
export const releaseImagePath = join(repositoryRoot, 'scripts', 'release-image.sh')
export const renovateConfigPath = join(repositoryRoot, 'renovate.json')
