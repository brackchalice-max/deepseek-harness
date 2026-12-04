import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findInstructionSymlinkViolations, instructionPaths, scanInstructionSymlinks } from './verify-instruction-symlinks.ts'

function save(root: string, file: string, contents: string): void {
  mkdirSync(join(root, dirname(file)), { recursive: true })
  writeFileSync(join(root, file), contents)
}

function git(root: string, args: readonly string[]): void {
  execFileSync('git', args, { cwd: root, stdio: 'pipe' })
}

function withCheckout(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'dsh-instruction-symlinks-'))
  try {
    git(root, ['init', '--quiet'])
    save(root, 'AGENTS.md', '# rules\n')
    save(root, 'packages/AGENTS.md', '# packages\n')
    symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'))
    symlinkSync('AGENTS.md', join(root, 'packages/CLAUDE.md'))
    git(root, ['add', '.'])
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('instruction symlinks', () => {
  it('accepts same-directory symlinks at root and packages', () => {
    withCheckout((root) => {
      expect(scanInstructionSymlinks(root)).toEqual([])
    })
  })

  it('rejects a regular CLAUDE.md and a symlink to another file', () => {
    withCheckout((root) => {
      rmSync(join(root, 'CLAUDE.md'))
      save(root, 'CLAUDE.md', '# a divergent copy\n')
      save(root, 'vendor/README.md', '# vendor\n')
      symlinkSync('README.md', join(root, 'vendor/CLAUDE.md'))
      git(root, ['add', '.'])
      expect(scanInstructionSymlinks(root)).toEqual([
        { file: 'CLAUDE.md', problem: 'not-a-symlink' },
        { file: 'vendor/CLAUDE.md', problem: 'wrong-target', target: 'README.md' },
      ])
    })
  })

  it('rejects a missing required symlink', () => {
    withCheckout((root) => {
      rmSync(join(root, 'packages/CLAUDE.md'))
      expect(findInstructionSymlinkViolations(root, instructionPaths(root))).toEqual([
        { file: 'packages/CLAUDE.md', problem: 'missing' },
      ])
    })
  })

  it('ignores snapshot and test-fixture instruction files', () => {
    withCheckout((root) => {
      save(root, 'snapshots/session/demo/workspace/CLAUDE.md', '# fixture\n')
      save(root, 'packages/example/tests/fixtures/workspace/CLAUDE.md', '# fixture\n')
      git(root, ['add', '.'])
      expect(scanInstructionSymlinks(root)).toEqual([])
    })
  })

  it('rejects discovery that omits a root instruction file', () => {
    withCheckout((root) => {
      rmSync(join(root, 'AGENTS.md'))
      git(root, ['add', '-A'])
      expect(() => instructionPaths(root)).toThrow('tracked-file discovery omitted AGENTS.md')
    })
  })
})
