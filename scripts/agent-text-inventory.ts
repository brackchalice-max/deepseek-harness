/**
 * Classify agent-facing documents by how they enter a coding agent or a
 * product session. The categories are the audit's injection classes.
 */

import { lstatSync, readdirSync, readFileSync, writeFileSync, type Dirent } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')

/** Injection class used for the audit summary. A file has one primary class. */
export type AgentTextClass =
  | 'auto-injected'
  | 'linked-from-always-on'
  | 'on-demand'
  | 'product'
  | 'test-fixture'
  | 'archived-notes'
  | 'design-notes'
  | 'human-docs'
  | 'vendor-upstream'

/** One inventoried file. */
export interface AgentTextRecord {
  /** Repository-relative slash path. */
  path: string
  /** Size in bytes. */
  bytes: number
  /** Primary injection class. Summary totals use this and do not double-count. */
  primary: AgentTextClass
  /** Additional classes that also apply. */
  also: AgentTextClass[]
  /** How a coding agent in this checkout sees the file. */
  coding_agent: 'always' | 'catalog-description' | 'on-demand' | 'none'
  /** How the product runtime sees the file when this checkout is the workspace. */
  product_runtime: 'instruction-file' | 'project-skill' | 'shipped-skill' | 'preset-skill' | 'fixture' | 'none'
  /** Why the classes were chosen. */
  detail: string
}

const SKIP_DIRECTORIES = new Set(['node_modules', '.git', 'lib', 'dist', 'coverage', '.vitepress'])

function walk(directory: string, files: string[]): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) walk(path, files)
    else if (entry.isFile() || entry.isSymbolicLink()) files.push(path)
  }
}

function isDocument(path: string): boolean {
  return path.endsWith('.md') || path.endsWith('.mdc') || path.endsWith('.yml') || path.endsWith('.yaml')
    || path.endsWith('/AGENTS.md') || path === 'AGENTS.md'
    || path.endsWith('/CLAUDE.md') || path === 'CLAUDE.md'
    || path.endsWith('/SKILL.md')
}

function linksFrom(text: string): Set<string> {
  const links = new Set<string>()
  for (const match of text.matchAll(/\(([^)\s]+)\)/gu)) {
    const target = match[1]?.split('#')[0]
    if (target !== undefined && !target.includes('://') && !target.startsWith('#')) links.add(target.replace(/^\.\//u, ''))
  }
  return links
}

/**
 * Classify one repository-relative path.
 * @param path - slash-separated path.
 * @param linked - paths linked from root `AGENTS.md`.
 * @returns the inventory record without its byte size.
 */
export function classifyAgentText(path: string, linked: ReadonlySet<string>): Omit<AgentTextRecord, 'bytes'> {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const instruction = base === 'AGENTS.md' || base === 'CLAUDE.md'
  const skill = base === 'SKILL.md'
  const also = new Set<AgentTextClass>()
  if (linked.has(path)) also.add('linked-from-always-on')

  const record = (primary: AgentTextClass, coding_agent: AgentTextRecord['coding_agent'], product_runtime: AgentTextRecord['product_runtime'], detail: string): Omit<AgentTextRecord, 'bytes'> => {
    also.delete(primary)
    return { path, primary, also: [...also], coding_agent, product_runtime, detail }
  }

  if (path.startsWith('snapshots/') || path.includes('/tests/fixtures/') || path.includes('/tests/profiles/')) {
    return record('test-fixture', 'none', instruction || skill ? 'fixture' : 'none', 'Snapshot and test-fixture text is product-test data. Coding-agent rule discovery does not treat it as this repository\'s instructions.')
  }
  if (path.startsWith('vendor/') && !instruction) {
    return record('vendor-upstream', 'none', 'none', 'Vendored upstream documentation. vendor/AGENTS.md is the maintained instruction file; other vendor text is not a DSH agent rule.')
  }
  if (skill && (path.startsWith('packages/skill/') || path.startsWith('packages/sandbox/'))) {
    return record('product', 'none', 'shipped-skill', 'Shipped with a product package and loaded by that package\'s skill provider, not by the coding-agent skill catalog.')
  }
  if (skill && path.startsWith('packages/preset/')) {
    return record('product', 'none', 'preset-skill', 'Loaded when the product preset that owns the skill is composed. The coding-agent catalog for this checkout lists .agents/skills, not this tree.')
  }
  if (path.startsWith('.agents/notes/archived/')) {
    return record('archived-notes', 'none', 'none', 'Frozen historical notes. Root instructions say they are not current authority. Nothing in skill discovery or instruction loading injects the archive.')
  }
  if (path.startsWith('.agents/notes/')) {
    return record(instruction ? 'on-demand' : 'design-notes', instruction ? 'on-demand' : 'none', instruction ? 'instruction-file' : 'none', 'Design notes are opened from links. Their AGENTS.md files load only when that directory is on an instruction chain or a coding agent is working there.')
  }
  if (path === 'AGENTS.md' || path === 'CLAUDE.md') {
    return record('auto-injected', 'always', 'instruction-file', 'Root AGENTS.md is injected into the coding-agent session. CLAUDE.md is a symlink to it. dsh-agent-instructions also loads both names on the project chain.')
  }
  if (path.startsWith('.agents/skills/') && skill) {
    return record('on-demand', 'catalog-description', 'project-skill', 'The coding-agent catalog injects name and description. The body is read on use. dsh skill-filesystem discovers <project>/.agents/skills/<name>/SKILL.md when a product session runs in this checkout.')
  }
  if (path.startsWith('.agents/skills/')) {
    return record('on-demand', 'on-demand', 'none', 'Skill reference material. Discovery is one level deep, so these files are read only when a skill or agent opens them.')
  }
  if (instruction) {
    return record('on-demand', 'on-demand', 'instruction-file', 'Nested AGENTS.md/CLAUDE.md is not in the root coding-agent prompt. Cursor attaches it when work touches that directory. The product loader adds it after the working directory reaches it.')
  }
  if (path.startsWith('docs/') || path.startsWith('.github/') || path.startsWith('website/')) {
    return record(linked.has(path) ? 'linked-from-always-on' : 'human-docs', 'on-demand', 'none', linked.has(path)
      ? 'Linked from root AGENTS.md, which tells the agent to open it for that subject. It is not copied into the root prompt.'
      : 'Human and agent documentation opened by link or search, not injected as a standing rule.')
  }
  return record('human-docs', 'on-demand', 'none', 'Repository document outside the standing instruction chain.')
}

/**
 * Build the inventory.
 * @param repoRoot - repository root.
 * @returns summary counts and one record per document.
 */
export function buildAgentTextInventory(repoRoot: string): { summary: Record<string, { files: number, bytes: number }>, files: AgentTextRecord[] } {
  const absolute: string[] = []
  walk(repoRoot, absolute)
  const rootText = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8')
  const linked = linksFrom(rootText)
  const files: AgentTextRecord[] = []
  for (const absolutePath of absolute) {
    const path = relative(repoRoot, absolutePath).replaceAll('\\', '/')
    if (!isDocument(path)) continue
    const bytes = lstatSync(absolutePath).size
    files.push({ ...classifyAgentText(path, linked), bytes })
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  const summary: Record<string, { files: number, bytes: number }> = {}
  for (const file of files) {
    const row = summary[file.primary] ??= { files: 0, bytes: 0 }
    row.files += 1
    row.bytes += file.bytes
  }
  return { summary, files }
}

function main(): void {
  const inventory = buildAgentTextInventory(root)
  const target = resolve(root, 'scripts/agent-text-ablation/inventory.json')
  writeFileSync(target, `${JSON.stringify({
    registration_commit: '169cfad2c858cc03e9cea7ee89e2098070b31b2b',
    summary: inventory.summary,
    files: inventory.files,
  }, null, 2)}\n`)
  console.log(`agent-text-inventory: ${String(inventory.files.length)} files`)
  for (const [name, row] of Object.entries(inventory.summary).sort(([left], [right]) => left.localeCompare(right))) {
    console.log(`${name}\t${String(row.files)}\t${String(row.bytes)}`)
  }
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) main()
