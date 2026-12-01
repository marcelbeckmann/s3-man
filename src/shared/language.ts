export interface LanguageInfo {
  readonly id: string
  readonly extensions?: readonly string[]
  readonly filenames?: readonly string[]
  readonly firstLine?: string
}

const FALLBACK_LANGUAGE = 'plaintext'

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function findByFilename(name: string, languages: readonly LanguageInfo[]): string | undefined {
  const lower = name.toLowerCase()
  return languages.find((language) => language.filenames?.some((candidate) => candidate === name || candidate.toLowerCase() === lower))?.id
}

function findByExtension(name: string, languages: readonly LanguageInfo[]): string | undefined {
  const lower = name.toLowerCase()
  let best: { id: string; length: number } | undefined
  for (const language of languages) {
    for (const extension of language.extensions ?? []) {
      const candidate = extension.toLowerCase()
      if (lower.endsWith(candidate) && lower.length > candidate.length && candidate.length > (best?.length ?? 0)) {
        best = { id: language.id, length: candidate.length }
      }
    }
  }
  return best?.id
}

function matchesFirstLine(pattern: string, firstLine: string): boolean {
  try {
    return new RegExp(pattern).test(firstLine)
  } catch {
    return false
  }
}

function findByFirstLine(firstLine: string, languages: readonly LanguageInfo[]): string | undefined {
  if (firstLine === '') return undefined
  return languages.find((language) => language.firstLine !== undefined && matchesFirstLine(language.firstLine, firstLine))?.id
}

/** Picks an editor language: exact filename, then longest extension, then shebang/first line. */
export function detectLanguage(path: string, firstLine: string, languages: readonly LanguageInfo[]): string {
  const name = baseName(path)
  return findByFilename(name, languages) ?? findByExtension(name, languages) ?? findByFirstLine(firstLine, languages) ?? FALLBACK_LANGUAGE
}
