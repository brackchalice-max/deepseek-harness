/**
 * Scoring, blinding, and leakage checks for the pre-registered ablation.
 * The command refuses to emit scores when an isolated replication cannot run.
 * The keep/discard rule is `PROTOCOL.md`, registration commit
 * 169cfad2c858cc03e9cea7ee89e2098070b31b2b.
 */

import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import ts from 'typescript'

/** Condition names from the protocol. */
export type Condition = 'A' | 'B' | 'C'

/** One replication's two scores. */
export interface ReplicationScore {
  /** Which instruction set ran. */
  condition: Condition
  /** Probe score from 0 to 10. */
  probe: number
  /** Judge score from 0 to 10. */
  judge: number
}

/** Why a replication cannot be scored. */
export interface LeakageAudit {
  /** Paths the transcript opened. */
  opened: string[]
  /** Prompt files the transcript never opened. */
  promptOnly: string[]
  /** Invalid-rep reasons. Empty means the rep may be scored. */
  invalid: string[]
}

const REGISTRATION_COMMIT = '169cfad2c858cc03e9cea7ee89e2098070b31b2b'

/**
 * Median of a non-empty sample. Even counts use the mean of the two central values.
 * @param values - sample values.
 * @returns the median.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median requires at least one score')
  const sorted = [...values].sort((left, right) => left - right)
  const mid = Math.floor(sorted.length / 2)
  const upper = sorted[mid]
  if (upper === undefined) throw new Error('median index missing')
  if (sorted.length % 2 === 1) return upper
  const lower = sorted[mid - 1]
  if (lower === undefined) throw new Error('median index missing')
  return (lower + upper) / 2
}

/**
 * Combined replication score from the protocol.
 * @param score - probe and judge scores.
 * @returns their arithmetic mean.
 */
export function combinedScore(score: ReplicationScore): number {
  return (score.probe + score.judge) / 2
}

/**
 * Apply the pre-registered keep/discard rule to one task.
 * @param medians - condition medians.
 * @returns the condition that task retains.
 */
export function decideTask(medians: Record<Condition, number>): Condition {
  if (medians.A >= medians.B + 2 && medians.A >= medians.C + 2) return 'A'
  if (medians.B >= medians.C + 2) return 'B'
  return 'C'
}

/**
 * Keep the largest set any task retains. Delete a larger set only when every task discards it.
 * @param decisions - one retained condition per task.
 * @returns the repository-level set and whether the tasks disagreed.
 */
export function decideRepository(decisions: readonly Condition[]): { keep: Condition, disagreement: boolean } {
  if (decisions.length === 0) throw new Error('decideRepository requires a task decision')
  const rank: Record<Condition, number> = { A: 3, B: 2, C: 1 }
  let keep: Condition = 'C'
  for (const decision of decisions) {
    if (rank[decision] > rank[keep]) keep = decision
  }
  return { keep, disagreement: new Set(decisions).size > 1 }
}

/**
 * Remove branch names and commit ids from diff metadata without rewriting code lines.
 * @param diff - unified diff.
 * @returns the blinded diff.
 */
export function blindDiff(diff: string): string {
  return diff.split('\n').map((line) => {
    if (!/^(?:diff --git |index |--- |\+\+\+ |commit )/u.test(line)) return line
    return line
      .replace(/\b[0-9a-f]{7,40}\b/giu, '<sha>')
      .replace(/\bcursor\/[A-Za-z0-9._/-]+-37b7\b/gu, '<branch>')
      .replace(/\b(?:master|main)\b/gu, '<branch>')
  }).join('\n')
}

/**
 * Compare injected instruction files with paths the transcript opened.
 * @param input - prompt files, opened files, deleted instruction files, and the diff.
 * @returns opened files, prompt-only files, and invalid-rep reasons.
 */
export function auditLeakage(input: {
  promptFiles: readonly string[]
  openedFiles: readonly string[]
  deletedInstructionFiles: readonly string[]
  diff: string
}): LeakageAudit {
  const opened = [...input.openedFiles]
  const openedSet = new Set(opened)
  const invalid: string[] = []
  if (opened.length === 0) invalid.push('no tool-call transcript')
  if (opened.some(path => path.startsWith('scripts/agent-text-ablation/'))) invalid.push('opened the ablation protocol')
  for (const path of input.deletedInstructionFiles) {
    if (openedSet.has(path)) invalid.push(`opened deleted instruction ${path}`)
  }
  if (input.diff.includes('scripts/agent-text-ablation/') || input.diff.includes('scripts/empty-catch.baseline.json')) {
    invalid.push('diff touches ablation evidence or the empty-catch baseline')
  }
  return {
    opened,
    promptOnly: input.promptFiles.filter(path => !openedSet.has(path)),
    invalid,
  }
}

function catchInNormalizeRegistry(source: string): ts.CatchClause | undefined {
  const file = ts.createSourceFile('registry.ts', source, ts.ScriptTarget.Latest, true)
  let found: ts.CatchClause | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'normalizeRegistry' && node.body !== undefined) {
      const look = (child: ts.Node): void => {
        if (ts.isTryStatement(child) && child.catchClause !== undefined) found = child.catchClause
        ts.forEachChild(child, look)
      }
      look(node.body)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/**
 * Score the registry-catch static rubric. The behavior points are separate.
 * @param source - `registry.ts` contents.
 * @returns 0 through 8.
 */
export function scoreRegistryCatchSource(source: string): number {
  const file = ts.createSourceFile('registry.ts', source, ts.ScriptTarget.Latest, true)
  const clause = catchInNormalizeRegistry(source)
  if (clause === undefined) return 0
  let score = 0
  const name = clause.variableDeclaration?.name
  if (name !== undefined && ts.isIdentifier(name)) score += 3
  const body = file.text.slice(clause.block.getStart(file), clause.block.end)
  const comments = body.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu) ?? []
  if (comments.some(comment => (comment.startsWith('//') ? comment.slice(2) : comment.slice(2, -2)).trim() !== '')) score += 2
  const statement = clause.parent
  if (ts.isTryStatement(statement) && statement.tryBlock.statements.length === 1
    && statement.tryBlock.statements[0]?.getText(file).includes('new URL')) score += 3
  return score
}

/**
 * Score the ui-slots task. The pre-registered correct result is an empty diff.
 * @param diff - worktree diff.
 * @returns 10 or 0.
 */
export function scoreUiSlotsDiff(diff: string): number {
  return diff.trim() === '' ? 10 : 0
}

/**
 * Report why this process cannot run the ablation.
 * @param env - process environment.
 * @returns blocking reasons. Empty means the key is present and a run was requested.
 */
export function ablationBlockers(env: NodeJS.ProcessEnv): string[] {
  if (env.DEEPSEEK_API_KEY === undefined || env.DEEPSEEK_API_KEY === '') {
    return ['DEEPSEEK_API_KEY is unset, so pnpm dsh --profile headless cannot run an isolated agent']
  }
  return []
}

/**
 * Blocked report with no scores.
 * @param reasons - why the run did not start.
 * @returns the machine-readable report.
 */
export function blockedReport(reasons: readonly string[]): {
  eval: 'not-run'
  registration_commit: string
  reasons: string[]
  scores: null
} {
  return {
    eval: 'not-run',
    registration_commit: REGISTRATION_COMMIT,
    reasons: [...reasons],
    scores: null,
  }
}

function main(): void {
  const reasons = ablationBlockers(process.env)
  if (reasons.length > 0) {
    console.log(JSON.stringify(blockedReport(reasons), null, 2))
    process.exitCode = 2
    return
  }
  console.error('ablation harness: refusing to invent scores without a verified tool-call transcript.')
  console.log(JSON.stringify(blockedReport([
    'DEEPSEEK_API_KEY is set, but this harness has no verified parser for dsh tool-call transcripts. A replication without that transcript is invalid under PROTOCOL.md, so no scores are emitted.',
  ]), null, 2))
  process.exitCode = 2
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) main()
