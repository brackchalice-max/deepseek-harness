import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countEmptyCatches, findEmptyCatchViolations, scanEmptyCatches, verifyEmptyCatches } from './verify-empty-catch.ts'

const baselinePath = 'scripts/empty-catch.baseline.json'

function put(root: string, file: string, contents: string): void {
  mkdirSync(join(root, dirname(file)), { recursive: true })
  writeFileSync(join(root, file), contents)
}

function withTree(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'dsh-empty-catch-'))
  try {
    for (const area of ['packages', 'apps', 'scripts', 'website']) {
      mkdirSync(join(root, area), { recursive: true })
      writeFileSync(join(root, area, 'seed.ts'), 'export {}\n')
    }
    writeFileSync(join(root, baselinePath), '{}\n')
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const named = 'try { parsed = new URL(input) } catch (error) { /* URL syntax is rejected below. */ }\n'
const unnamed = 'try { parsed = new URL(input) } catch { /* URL syntax is rejected below. */ }\n'

describe('empty catch syntax', () => {
  it('accepts a named, explained, single-statement catch', () => {
    expect(findEmptyCatchViolations('src/registry.ts', named)).toEqual([])
  })

  it('accepts a line comment, a typed binding, and a following finally', () => {
    expect(findEmptyCatchViolations('src/registry.ts', [
      'try { parsed = new URL(input) }',
      'catch (error: unknown) {',
      '  // URL syntax is rejected below.',
      '} finally { finish() }',
    ].join('\n'))).toEqual([])
  })

  it('ignores a catch that handles the error and text that only looks like a catch', () => {
    expect(findEmptyCatchViolations('src/registry.ts', [
      'try { parsed = new URL(input) } catch (error) { report(error) }',
      'const sample = "catch { /* not code */ }"',
      '// try { parsed = new URL(input) } catch { /* not code */ }',
    ].join('\n'))).toEqual([])
  })

  it.each([
    ['no binding', unnamed, ['unnamed']],
    ['a destructured binding', 'try { parsed = new URL(input) } catch ({ code }) { /* named fields are not the error */ }\n', ['unnamed']],
    ['no explanation', 'try { parsed = new URL(input) } catch (error) {}\n', ['unexplained']],
    ['an empty comment', 'try { parsed = new URL(input) } catch (error) { /* */ }\n', ['unexplained']],
    ['two try statements', 'try { parsed = new URL(input); note() } catch (error) { /* URL syntax is rejected below. */ }\n', ['try-width']],
    ['an empty try', 'try {} catch (error) { /* nothing was attempted */ }\n', ['try-width']],
  ])('rejects %s', (_name, text, problems) => {
    expect(findEmptyCatchViolations('src/registry.ts', text).map(violation => violation.problem)).toEqual(problems)
  })

  it('reports every missed requirement and its line', () => {
    const violations = findEmptyCatchViolations('src/registry.ts', `const ready = true\n${unnamed.replace('new URL(input)', 'new URL(input); note()')}`)
    expect(violations.map(violation => violation.problem)).toEqual(['unnamed', 'try-width'])
    expect(violations.every(violation => violation.line === 2)).toBe(true)
  })

  it('rejects the same violation in TSX without treating markup as a catch', () => {
    const text = 'export const view = <Panel />\ntry { parsed = new URL(input) } catch { /* URL syntax is rejected below. */ }\n'
    expect(findEmptyCatchViolations('src/Panel.tsx', text).map(violation => violation.problem)).toEqual(['unnamed'])
  })
})

describe('empty catch baseline', () => {
  it('rejects a new violation and identifies the file', () => {
    withTree((root) => {
      put(root, 'packages/example/src/index.ts', unnamed)
      expect(() => verifyEmptyCatches(root)).toThrow('packages/example/src/index.ts:1 unnamed')
    })
  })

  it('accepts a recorded violation and prunes it once the catch complies', () => {
    withTree((root) => {
      put(root, 'packages/example/src/index.ts', unnamed)
      const recorded = countEmptyCatches(scanEmptyCatches(root))
      put(root, baselinePath, `${JSON.stringify(recorded, null, 2)}\n`)
      expect(verifyEmptyCatches(root)).toBe(1)
      put(root, 'packages/example/src/index.ts', named)
      expect(() => verifyEmptyCatches(root)).toThrow(/remove retired baseline entries/u)
      expect(verifyEmptyCatches(root, true)).toBe(0)
      expect(verifyEmptyCatches(root)).toBe(0)
    })
  })

  it.each([
    ['not an object', '[]'],
    ['absolute path', '{"/input.ts":{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":1}}'],
    ['vendor path', '{"vendor/input.ts":{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":1}}'],
    ['bad fingerprint', '{"packages/input.ts":{"nope":1}}'],
  ])('rejects a malformed baseline: %s', (_name, text) => {
    withTree((root) => {
      put(root, baselinePath, text)
      expect(() => verifyEmptyCatches(root)).toThrow(/baseline/u)
    })
  })

  it.each(['packages', 'apps', 'scripts', 'website'])('rejects discovery missing %s', (area) => {
    withTree((root) => {
      unlinkSync(join(root, `${area}/seed.ts`))
      expect(() => verifyEmptyCatches(root)).toThrow(`source discovery omitted ${area}/`)
    })
  })

  it('skips vendor, archived notes, and build output', () => {
    withTree((root) => {
      for (const file of ['vendor/input.ts', '.agents/notes/archived/input.ts', 'packages/group/pkg/lib/index.ts']) {
        put(root, file, unnamed)
      }
      expect(scanEmptyCatches(root)).toEqual([])
    })
  })

  it.skipIf(process.platform === 'win32')('rejects a source symlink', () => {
    withTree((root) => {
      put(root, 'packages/target.ts', named)
      symlinkSync(join(root, 'packages/target.ts'), join(root, 'packages/linked.ts'))
      expect(() => scanEmptyCatches(root)).toThrow('source symlink is unsupported: packages/linked.ts')
    })
  })
})
