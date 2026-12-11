// The Dockerfile is the single source of truth for what the image contains.
// These readers turn its image references, COPY instructions and exposed
// ports into the values the suites assert against, so none of them is ever
// written a second time in a test.
import { dockerfilePath } from './repository.ts'

export interface BaseImageReference {
  // Repository of the base image, e.g. linuxserver/webtop.
  name: string
  // Tag as written; undefined for a reference that carries none.
  tag?: string
  // Digest as written, e.g. sha256:…; undefined when the reference is not pinned.
  digest?: string
}

export interface CopyInstruction {
  // Paths in the build context, as written.
  sources: string[]
  // Path in the image, as written.
  target: string
}

// Logical lines of a Dockerfile: a backslash at the end of a physical line
// continues the instruction on the next one. Comment lines are dropped, since
// a comment may well mention an instruction.
const logicalLines = (dockerfile: string): string[] => {
  const lines: string[] = []
  let pending = ''
  for (const physical of dockerfile.split('\n')) {
    const trimmed = physical.trim()
    if (pending === '' && trimmed.startsWith('#')) {
      continue
    }
    const continued = trimmed.endsWith('\\')
    pending += continued ? `${trimmed.slice(0, -1).trimEnd()} ` : trimmed
    if (!continued) {
      lines.push(pending.trimEnd())
      pending = ''
    }
  }
  if (pending !== '') {
    lines.push(pending.trimEnd())
  }
  return lines
}

// What follows the instruction keyword on each logical line that starts with
// it, in either case of the keyword.
const bodiesOf = (dockerfile: string, instruction: string): string[] => {
  const start = new RegExp(`^${instruction}\\s+`, 'i')
  return logicalLines(dockerfile).flatMap((line) => (start.test(line) ? [line.replace(start, '')] : []))
}

const parseReference = (reference: string): BaseImageReference => {
  const at = reference.indexOf('@')
  const digest = at === -1 ? undefined : reference.slice(at + 1)
  const named = at === -1 ? reference : reference.slice(0, at)
  // A colon belongs to the tag only when no slash follows it; otherwise it
  // separates a registry host from its port.
  const colon = named.lastIndexOf(':')
  const tagged = colon > named.lastIndexOf('/')
  return tagged ? { name: named.slice(0, colon), tag: named.slice(colon + 1), digest } : { name: named, digest }
}

// Every `FROM`, in file order. Flags such as `--platform` are skipped and a
// stage name (`FROM … AS builder`) is ignored: only the reference is read.
export const parseBaseImages = (dockerfile: string): BaseImageReference[] =>
  bodiesOf(dockerfile, 'FROM').flatMap((body) => {
    const reference = body.split(/\s+/).find((word) => !word.startsWith('--') && word.toUpperCase() !== 'AS')
    return reference === undefined ? [] : [parseReference(reference)]
  })

// Every `COPY`, in file order, flags skipped.
export const parseCopies = (dockerfile: string): CopyInstruction[] =>
  bodiesOf(dockerfile, 'COPY').map((body) => {
    if (body.startsWith('[')) {
      throw new Error('COPY in the JSON-array form is not supported by this reader')
    }
    const words = body.split(/\s+/).filter((word) => !word.startsWith('--'))
    const target = words.at(-1)
    const sources = words.slice(0, -1)
    if (target === undefined || sources.length === 0) {
      throw new Error(`a COPY instruction needs a source and a target: ${body}`)
    }
    return { sources, target }
  })

// The ports of every `EXPOSE`, as written.
export const parseExposedPorts = (dockerfile: string): string[] =>
  bodiesOf(dockerfile, 'EXPOSE').flatMap((body) => body.split(/\s+/))

export const readDockerfile = async (): Promise<string> => await Bun.file(dockerfilePath).text()
