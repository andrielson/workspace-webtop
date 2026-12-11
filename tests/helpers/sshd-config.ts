// sshd directives, read alike from the policy the image ships
// (src/ssh/sshd_config) and from the effective policy `sshd -T` prints: both
// are "Name value" lines, one directive per line, names case-insensitive.
export type SshdDirectives = Map<string, string[]>

// Directives by lowercased name, each with its values as written; a
// directive that repeats (HostKey) collects one value per line.
export const parseSshdDirectives = (text: string): SshdDirectives => {
  const directives: SshdDirectives = new Map()
  for (const line of text.split('\n')) {
    const [name, ...value] = line.trim().split(/\s+/)
    if (name === undefined || name === '' || name.startsWith('#')) {
      continue
    }
    const key = name.toLowerCase()
    directives.set(key, [...(directives.get(key) ?? []), value.join(' ')])
  }
  return directives
}

// The directives of `expected` that `actual` does not carry with the same
// value, each as "name value" — the gap between a policy file and the policy
// sshd really runs. `sshd -T` prints every default beside the policy's own
// directives, so extra lines on the effective side are fine.
export const missingDirectives = (expected: SshdDirectives, actual: SshdDirectives): string[] =>
  [...expected].flatMap(([name, values]) =>
    values.filter((value) => !actual.get(name)?.includes(value)).map((value) => `${name} ${value}`),
  )
