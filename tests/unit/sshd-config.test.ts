// Unit suite for the sshd configuration reader (tests/helpers/sshd-config.ts).
// The same reader parses the policy the image ships (src/ssh/sshd_config) and
// the effective policy `sshd -T` prints, so the container suite can check one
// against the other without writing a directive a second time.
import { describe, expect, test } from 'bun:test'

import { readFileSync } from 'node:fs'

import { sshdConfigPath } from '../helpers/repository.ts'
import { missingDirectives, parseSshdDirectives } from '../helpers/sshd-config.ts'

const policy = [
  '# The SSH server policy of the Workspace image.',
  '',
  'Port 22',
  'AllowUsers abc',
  'HostKey /config/ssh_host_keys/ssh_host_ed25519_key',
  'hostkey /config/ssh_host_keys/ssh_host_ecdsa_key',
  'Subsystem  sftp internal-sftp',
  '',
].join('\n')

describe('parseSshdDirectives', () => {
  test('ignores comments and blank lines, and lowercases the directive name', () => {
    const directives = parseSshdDirectives(policy)
    expect(directives.get('port')).toEqual(['22'])
    expect(directives.get('allowusers')).toEqual(['abc'])
    expect([...directives.keys()]).toEqual(['port', 'allowusers', 'hostkey', 'subsystem'])
  })

  test('groups a repeated directive and keeps each value as written', () => {
    expect(parseSshdDirectives(policy).get('hostkey')).toEqual([
      '/config/ssh_host_keys/ssh_host_ed25519_key',
      '/config/ssh_host_keys/ssh_host_ecdsa_key',
    ])
  })

  test('keeps every word of a multi-word value, whatever the spacing', () => {
    expect(parseSshdDirectives(policy).get('subsystem')).toEqual(['sftp internal-sftp'])
  })
})

describe('missingDirectives', () => {
  const shipped = parseSshdDirectives(policy)

  // `sshd -T` prints every default beside the policy's own directives: extra
  // lines on the effective side are fine.
  test('lists nothing when the effective configuration carries every directive', () => {
    const effective = parseSshdDirectives(
      [
        'port 22',
        'allowusers abc',
        'hostkey /config/ssh_host_keys/ssh_host_ed25519_key',
        'hostkey /config/ssh_host_keys/ssh_host_ecdsa_key',
        'subsystem sftp internal-sftp',
        'permitrootlogin no',
      ].join('\n'),
    )
    expect(missingDirectives(shipped, effective)).toEqual([])
  })

  test('lists a directive whose value differs and each one that is absent, by name and value', () => {
    const effective = parseSshdDirectives(
      ['port 2222', 'allowusers abc', 'hostkey /config/ssh_host_keys/ssh_host_ed25519_key'].join('\n'),
    )
    expect(missingDirectives(shipped, effective)).toEqual([
      'port 22',
      'hostkey /config/ssh_host_keys/ssh_host_ecdsa_key',
      'subsystem sftp internal-sftp',
    ])
  })
})

// The policy the image ships, read with the same reader: the hardening is
// stated here once, as the image's decision records it.
describe('the repository policy', () => {
  const shipped = parseSshdDirectives(readFileSync(sshdConfigPath, 'utf8'))

  test.each([
    ['port', '22'],
    ['allowusers', 'abc'],
    ['permitrootlogin', 'no'],
    ['authenticationmethods', 'publickey'],
    ['passwordauthentication', 'no'],
    ['kbdinteractiveauthentication', 'no'],
    ['x11forwarding', 'no'],
    ['subsystem', 'sftp internal-sftp'],
  ])('carries %s %s', (name, value) => {
    expect(shipped.get(name)).toContain(value)
  })

  test('keeps every host key on the volume, so the server keeps its identity across a Recreation', () => {
    const hostKeys = shipped.get('hostkey') ?? []
    expect(hostKeys.length).toBeGreaterThan(0)
    for (const hostKey of hostKeys) {
      expect(hostKey).toMatch(/^\/config\/ssh_host_keys\/\S+$/)
    }
  })
})
