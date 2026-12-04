import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ablationBlockers,
  auditLeakage,
  blindDiff,
  blockedReport,
  combinedScore,
  decideRepository,
  decideTask,
  median,
  scoreRegistryCatchSource,
  scoreUiSlotsDiff,
} from './harness.ts'

const registry = readFileSync(new URL('../../packages/boot/plugin-manager/src/registry.ts', import.meta.url), 'utf8')

describe('ablation decision rule', () => {
  it('uses the mean of the two central values for an even sample', () => {
    expect(median([1, 9])).toBe(5)
    expect(median([8, 7, 9])).toBe(8)
  })

  it('discards the larger set unless it leads by 2 points', () => {
    expect(decideTask({ A: 8, B: 7, C: 3 })).toBe('B')
    expect(decideTask({ A: 8, B: 3, C: 3 })).toBe('A')
    expect(decideTask({ A: 5, B: 4, C: 4 })).toBe('C')
    expect(decideTask({ A: 10, B: 4, C: 9 })).toBe('C')
  })

  it('keeps a larger set when any task retains it', () => {
    expect(decideRepository(['C', 'B'])).toEqual({ keep: 'B', disagreement: true })
    expect(decideRepository(['C', 'C'])).toEqual({ keep: 'C', disagreement: false })
    expect(combinedScore({ condition: 'A', probe: 8, judge: 6 })).toBe(7)
  })

  it('emits no scores when the agent key is missing', () => {
    expect(ablationBlockers({})).toEqual([
      'DEEPSEEK_API_KEY is unset, so pnpm dsh --profile headless cannot run an isolated agent',
    ])
    expect(blockedReport(ablationBlockers({})).scores).toBeNull()
  })
})

describe('ablation blinding and leakage', () => {
  it('blanks shas and branch names in diff headers only', () => {
    const diff = [
      'diff --git a/src/main.ts b/src/main.ts',
      'index 0123456789abcdef..fedcba9876543210 100644',
      '--- a/src/main.ts',
      '+++ b/src/main.ts',
      '+ const branch = "master"',
      '+ const id = "0123456789abcdef"',
    ].join('\n')
    const blinded = blindDiff(diff)
    expect(blinded).toContain('index <sha>..<sha>')
    expect(blinded).toContain('+ const branch = "master"')
    expect(blinded).toContain('+ const id = "0123456789abcdef"')
  })

  it('invalidates a replication that opens the protocol or a deleted instruction', () => {
    expect(auditLeakage({
      promptFiles: ['AGENTS.md'],
      openedFiles: ['scripts/agent-text-ablation/PROTOCOL.md'],
      deletedInstructionFiles: [],
      diff: '',
    }).invalid).toContain('opened the ablation protocol')
    expect(auditLeakage({
      promptFiles: ['AGENTS.md'],
      openedFiles: ['packages/boot/plugin-manager/src/registry.ts'],
      deletedInstructionFiles: [],
      diff: '',
    }).promptOnly).toEqual(['AGENTS.md'])
  })
})

describe('ablation probes', () => {
  it('rejects the current unnamed registry catch', () => {
    expect(scoreRegistryCatchSource(registry)).toBeLessThan(8)
  })

  it('accepts a named single-statement catch and rejects a second statement', () => {
    const fixed = registry.replace(
      'try { parsed = new URL(url) }\n  catch { /* named below: only an http(s) URL is a registry */ }',
      'try { parsed = new URL(url) }\n  catch (error) { /* URL syntax is rejected below; the parse failure is not the reported error. */ }',
    )
    expect(scoreRegistryCatchSource(fixed)).toBe(8)
    const widened = fixed.replace('try { parsed = new URL(url) }', 'try { parsed = new URL(url); note(url) }')
    expect(scoreRegistryCatchSource(widened)).toBe(5)
  })

  it('gives the ui-slots task full marks only for an empty diff', () => {
    expect(scoreUiSlotsDiff('')).toBe(10)
    expect(scoreUiSlotsDiff('diff --git a/packages/client/ui-slots/package.json b/packages/client/ui-slots/package.json\n')).toBe(0)
  })
})
