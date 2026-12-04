import { describe, expect, it } from 'vitest'
import { classifyAgentText } from './agent-text-inventory.ts'

const linked = new Set(['docs/architecture.md', 'docs/AGENTS.md', 'packages/README.md'])

describe('agent text classification', () => {
  it('treats root instructions as always injected and product-loadable', () => {
    expect(classifyAgentText('AGENTS.md', linked)).toMatchObject({
      primary: 'auto-injected',
      coding_agent: 'always',
      product_runtime: 'instruction-file',
    })
    expect(classifyAgentText('CLAUDE.md', linked).primary).toBe('auto-injected')
  })

  it('keeps archived notes out of both agent contexts', () => {
    expect(classifyAgentText('.agents/notes/archived/process/example.md', linked)).toMatchObject({
      primary: 'archived-notes',
      coding_agent: 'none',
      product_runtime: 'none',
    })
  })

  it('splits coding-agent skills from shipped product skills', () => {
    expect(classifyAgentText('.agents/skills/dsh-doc/SKILL.md', linked)).toMatchObject({
      coding_agent: 'catalog-description',
      product_runtime: 'project-skill',
    })
    expect(classifyAgentText('packages/skill/skill-office/assets/office/SKILL.md', linked)).toMatchObject({
      primary: 'product',
      coding_agent: 'none',
      product_runtime: 'shipped-skill',
    })
    expect(classifyAgentText('packages/preset/agent-preset/skills/agent-experience/SKILL.md', linked)).toMatchObject({
      product_runtime: 'preset-skill',
      coding_agent: 'none',
    })
  })

  it('marks nested instructions on demand and fixture copies as fixtures', () => {
    expect(classifyAgentText('packages/client/AGENTS.md', linked)).toMatchObject({
      primary: 'on-demand',
      product_runtime: 'instruction-file',
    })
    expect(classifyAgentText('snapshots/session/agent-instructions/workspace/AGENTS.md', linked).primary).toBe('test-fixture')
    expect(classifyAgentText('docs/architecture.md', linked).primary).toBe('linked-from-always-on')
  })
})
