/**
 * Reject new empty catches that omit the error's name, the reason it is
 * ignored, or a single-statement try.
 *
 * An empty catch is a `catch` whose block contains no statements. Comments in
 * that block are the required explanation; they are not statements. Existing
 * violations are counted in `scripts/empty-catch.baseline.json` and may only
 * shrink. The TypeScript parser supplies the syntax, so text inside strings,
 * templates, and comments is not a catch.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { isArchivedAgentNotePath, uniqueRepoFiles } from './repo-files.ts'

const root = resolve(import.meta.dirname, '..')
const BASELINE_PATH = 'scripts/empty-catch.baseline.json'
const SOURCE_PATTERNS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'].map(extension => `**/*.${extension}`)
const AREAS = ['packages/', 'apps/', 'scripts/', 'website/'] as const

/** Which part of the empty-catch rule a site misses. */
export type EmptyCatchProblem = 'unnamed' | 'unexplained' | 'try-width'

/** One empty catch that does not satisfy the rule. */
export interface EmptyCatchViolation {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based line of the `catch` keyword. */
  line: number
  /** The missed requirement. */
  problem: EmptyCatchProblem
  /** SHA-256 of the problem plus the try statement's syntax tokens. */
  fingerprint: string
}

/** Legacy violation counts keyed by repository path and syntax fingerprint. */
export type EmptyCatchBaseline = Record<string, Record<string, number>>

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (file.endsWith('.mts') || file.endsWith('.cts')) return ts.ScriptKind.TS
  if (/\.(?:mjs|cjs|js)$/u.test(file)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function isSource(file: string): boolean {
  return /\.(?:[cm]?[jt]sx?)$/u.test(file)
    && !file.startsWith('vendor/')
    && !isArchivedAgentNotePath(file)
    && !file.split('/').includes('node_modules')
    && !file.split('/').includes('lib')
    && !file.split('/').includes('dist')
}

function skipDirectory(relativeDirectory: string): boolean {
  const name = relativeDirectory.slice(relativeDirectory.lastIndexOf('/') + 1)
  return name === 'node_modules' || name === 'lib' || name === 'dist' || name === '.git' || name === 'coverage'
    || relativeDirectory === 'vendor' || relativeDirectory.startsWith('vendor/')
    || relativeDirectory === '.agents/notes/archived' || relativeDirectory.startsWith('.agents/notes/archived/')
}

function syntaxTokens(node: ts.Node, source: ts.SourceFile): string[] {
  const tokens: string[] = []
  const visit = (child: ts.Node): void => {
    if (ts.isJSDoc(child)) return
    if (ts.isToken(child) || ts.isIdentifier(child) || ts.isStringLiteral(child) || ts.isNumericLiteral(child)) {
      tokens.push(child.getText(source))
      return
    }
    child.getChildren(source).forEach(visit)
  }
  visit(node)
  return tokens
}

function fingerprint(problem: EmptyCatchProblem, node: ts.TryStatement, source: ts.SourceFile): string {
  return createHash('sha256').update(JSON.stringify([problem, ...syntaxTokens(node, source)])).digest('hex')
}

function hasExplanation(source: ts.SourceFile, block: ts.Block): boolean {
  const body = source.text.slice(block.getStart(source), block.end)
  const comments = body.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu) ?? []
  return comments.some((comment) => {
    const prose = comment.startsWith('//') ? comment.slice(2) : comment.slice(2, -2)
    return prose.trim() !== ''
  })
}

/**
 * Find empty catches in one source file.
 * @param file - repository-relative path; its extension selects the parser.
 * @param text - source contents.
 * @returns one record per missed requirement, in source order.
 */
export function findEmptyCatchViolations(file: string, text: string): EmptyCatchViolation[] {
  const normalized = file.replaceAll('\\', '/')
  const source = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, false, scriptKind(normalized))
  const violations: EmptyCatchViolation[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isTryStatement(node) && node.catchClause !== undefined && node.catchClause.block.statements.length === 0) {
      const clause = node.catchClause
      const name = clause.variableDeclaration?.name
      const problems: EmptyCatchProblem[] = []
      if (name === undefined || !ts.isIdentifier(name)) problems.push('unnamed')
      if (!hasExplanation(source, clause.block)) problems.push('unexplained')
      if (node.tryBlock.statements.length !== 1) problems.push('try-width')
      const line = source.getLineAndCharacterOfPosition(clause.getStart(source)).line + 1
      for (const problem of problems) {
        violations.push({ file: normalized, line, problem, fingerprint: fingerprint(problem, node, source) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

/**
 * Scan authored source outside vendor, build output, and frozen Agent Notes.
 * @param repoRoot - repository root whose source tree is enumerated.
 * @returns every current empty-catch violation.
 * @throws when a required source area is missing or a source path is a symlink.
 */
export function scanEmptyCatches(repoRoot: string): EmptyCatchViolation[] {
  const repositoryRoot = resolve(repoRoot)
  const files = uniqueRepoFiles(repositoryRoot, SOURCE_PATTERNS, path => !isSource(path), skipDirectory)
    .map(file => relative(repositoryRoot, file.abs).replaceAll('\\', '/'))
    .filter(isSource)
    .sort()
  for (const area of AREAS) {
    if (!files.some(file => file.startsWith(area))) {
      throw new Error(`verify-empty-catch: source discovery omitted ${area}`)
    }
  }
  const violations: EmptyCatchViolation[] = []
  for (const file of files) {
    const absolute = resolve(repositoryRoot, file)
    const stat = lstatSync(absolute, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) throw new Error(`verify-empty-catch: source symlink is unsupported: ${file}`)
    if (stat?.isFile() !== true) continue
    violations.push(...findEmptyCatchViolations(file, readFileSync(absolute, 'utf8')))
  }
  return violations
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readBaseline(repoRoot: string): EmptyCatchBaseline {
  const value: unknown = JSON.parse(readFileSync(resolve(repoRoot, BASELINE_PATH), 'utf8'))
  if (!isRecord(value)) throw new Error('verify-empty-catch: baseline must be a file-to-counts object')
  const baseline: EmptyCatchBaseline = {}
  for (const [file, counts] of Object.entries(value)) {
    if (!isSource(file) || file.startsWith('/') || file.includes('\\') || file.split('/').includes('..')
      || !isRecord(counts) || Object.keys(counts).length === 0) {
      throw new Error(`verify-empty-catch: invalid baseline file: ${file}`)
    }
    const parsed: Record<string, number> = {}
    for (const [digest, count] of Object.entries(counts)) {
      if (!/^[a-f0-9]{64}$/u.test(digest) || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
        throw new Error(`verify-empty-catch: invalid baseline count: ${file}:${digest}`)
      }
      parsed[digest] = count
    }
    baseline[file] = parsed
  }
  return baseline
}

/**
 * Count violations by path and fingerprint.
 * @param violations - observed empty-catch violations.
 * @returns stable path and fingerprint counts.
 */
export function countEmptyCatches(violations: readonly EmptyCatchViolation[]): EmptyCatchBaseline {
  const counts: EmptyCatchBaseline = {}
  for (const violation of violations) {
    const fileCounts = counts[violation.file] ??= {}
    fileCounts[violation.fingerprint] = (fileCounts[violation.fingerprint] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right))
    .map(([file, fileCounts]) => [file, Object.fromEntries(Object.entries(fileCounts).sort(([left], [right]) => left.localeCompare(right)))]))
}

/**
 * Enforce the recorded empty-catch inventory.
 * @param repoRoot - repository root to scan.
 * @param prune - rewrite the baseline after a shrink and never while new violations exist.
 * @returns how many legacy violations remain.
 * @throws for a new violation, a malformed baseline, or a retired entry without pruning.
 */
export function verifyEmptyCatches(repoRoot: string, prune = false): number {
  const baseline = readBaseline(repoRoot)
  const violations = scanEmptyCatches(repoRoot)
  const current = countEmptyCatches(violations)
  const remaining = structuredClone(baseline)
  const added: EmptyCatchViolation[] = []
  for (const violation of violations) {
    const fileCounts = remaining[violation.file]
    const allowance = fileCounts?.[violation.fingerprint] ?? 0
    if (fileCounts !== undefined && allowance > 0) fileCounts[violation.fingerprint] = allowance - 1
    else added.push(violation)
  }
  if (added.length > 0) {
    throw new Error('verify-empty-catch: a new empty catch must bind the error, explain why it is ignored, and keep its try to one statement.\n'
      + added.map(violation => `  ${violation.file}:${String(violation.line)} ${violation.problem}`).join('\n'))
  }
  const stale = Object.entries(remaining).flatMap(([file, fileCounts]) => Object.entries(fileCounts)
    .filter(([, count]) => count > 0)
    .map(([digest]) => `  ${file} (${digest})`))
  if (stale.length > 0) {
    if (!prune) {
      throw new Error(`verify-empty-catch: remove retired baseline entries with pnpm run verify-empty-catch --prune.\n${stale.join('\n')}`)
    }
    writeFileSync(resolve(repoRoot, BASELINE_PATH), `${JSON.stringify(current, null, 2)}\n`)
  }
  return violations.length
}

function main(): void {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length === 1 && args[0] !== '--prune')) {
    throw new Error('Usage: pnpm run verify-empty-catch [--prune]')
  }
  const count = verifyEmptyCatches(root, args[0] === '--prune')
  console.log(`verify-empty-catch: no new empty-catch violations; ${String(count)} legacy violations remain.`)
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
