/**
 * Require every maintained `CLAUDE.md` to be a same-directory symlink to
 * `AGENTS.md`. Root and `packages/` must have that symlink. Snapshot workspaces
 * and test fixtures may contain instruction files as data, so they are outside
 * this check.
 */

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const REQUIRED = ['CLAUDE.md', 'packages/CLAUDE.md'] as const
const EXPECTED_TARGET = 'AGENTS.md'

/** One `CLAUDE.md` that is missing, regular, or pointed at the wrong target. */
export interface InstructionSymlinkViolation {
  /** Repository-relative path. */
  file: string
  /** What is wrong with that path. */
  problem: 'missing' | 'not-a-symlink' | 'wrong-target'
  /** The symlink target when the path is a symlink. */
  target?: string
}

function isFixture(file: string): boolean {
  return file.startsWith('snapshots/')
    || file.includes('/tests/')
    || file.includes('/fixtures/')
}

/**
 * List tracked and untracked instruction candidates.
 * @param repoRoot - repository root passed to git.
 * @returns slash-separated paths.
 * @throws when discovery omits a root instruction file that every checkout has.
 */
export function instructionPaths(repoRoot: string): string[] {
  const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  const files = output.split('\0').filter(file => file !== '').map(file => file.replaceAll('\\', '/'))
  for (const required of ['AGENTS.md', 'packages/AGENTS.md']) {
    if (!files.includes(required)) {
      throw new Error(`verify-instruction-symlinks: tracked-file discovery omitted ${required}`)
    }
  }
  return files
}

/** One tracked path's index mode and blob hash. */
interface IndexEntry {
  /** Git file mode, `120000` for a symlink. */
  mode: string
  /** Blob object id. */
  hash: string
}

/**
 * Read the index modes the gate trusts on every platform.
 * Windows checkouts may materialize a symlink as a file whose bytes are the
 * link target; the index still records mode `120000`.
 * @param repoRoot - repository root.
 * @returns entries keyed by slash-separated path.
 */
export function instructionIndex(repoRoot: string): Map<string, IndexEntry> {
  const output = execFileSync('git', ['ls-files', '-s', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  const entries = new Map<string, IndexEntry>()
  for (const record of output.split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, hash] = record.slice(0, tab).split(' ')
    if (mode === undefined || hash === undefined) continue
    entries.set(record.slice(tab + 1).replaceAll('\\', '/'), { mode, hash })
  }
  return entries
}

function blobText(repoRoot: string, hash: string): string {
  return execFileSync('git', ['cat-file', '-p', hash], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  })
}

function worktreeViolation(repoRoot: string, file: string, index: IndexEntry | undefined): InstructionSymlinkViolation | undefined {
  const stat = lstatSync(resolve(repoRoot, file), { throwIfNoEntry: false })
  if (stat === undefined) return { file, problem: 'missing' }
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(resolve(repoRoot, file))
    return target === EXPECTED_TARGET ? undefined : { file, problem: 'wrong-target', target }
  }
  // A Windows checkout stores the symlink blob as a regular file.
  if (process.platform === 'win32' && stat.isFile() && index?.mode === '120000') {
    const text = readFileSync(resolve(repoRoot, file), 'utf8')
    if (text === EXPECTED_TARGET || text === `${EXPECTED_TARGET}\n`) return undefined
  }
  return { file, problem: 'not-a-symlink' }
}

/**
 * Check maintained `CLAUDE.md` symlinks in the index and the worktree.
 * @param repoRoot - repository root to inspect.
 * @param files - repository-relative paths, including paths that are absent on disk.
 * @returns violations in path order.
 */
export function findInstructionSymlinkViolations(repoRoot: string, files: readonly string[]): InstructionSymlinkViolation[] {
  const index = instructionIndex(repoRoot)
  const candidates = new Set(files.filter(file => (file === 'CLAUDE.md' || file.endsWith('/CLAUDE.md')) && !isFixture(file)))
  for (const required of REQUIRED) candidates.add(required)
  const violations: InstructionSymlinkViolation[] = []
  for (const file of [...candidates].sort()) {
    const entry = index.get(file)
    if (entry !== undefined && entry.mode !== '120000') {
      violations.push({ file, problem: 'not-a-symlink' })
      continue
    }
    if (entry !== undefined && entry.mode === '120000' && blobText(repoRoot, entry.hash) !== EXPECTED_TARGET) {
      violations.push({ file, problem: 'wrong-target', target: blobText(repoRoot, entry.hash) })
      continue
    }
    const worktree = worktreeViolation(repoRoot, file, entry)
    if (worktree !== undefined) violations.push(worktree)
  }
  return violations
}

/**
 * Scan a checkout.
 * @param repoRoot - repository root.
 * @returns symlink violations.
 */
export function scanInstructionSymlinks(repoRoot: string): InstructionSymlinkViolation[] {
  return findInstructionSymlinkViolations(repoRoot, instructionPaths(repoRoot))
}

function main(): void {
  const violations = scanInstructionSymlinks(root)
  if (violations.length === 0) {
    console.log('verify-instruction-symlinks: every maintained CLAUDE.md is a symlink to AGENTS.md.')
    return
  }
  console.error('verify-instruction-symlinks: edit AGENTS.md; CLAUDE.md must be a symlink to it:')
  for (const violation of violations) {
    const detail = violation.target === undefined ? violation.problem : `${violation.problem} (${violation.target})`
    console.error(`  ${violation.file}: ${detail}`)
  }
  process.exitCode = 1
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) main()
