# Pre-registered agent-text ablation

This file is the keep/discard rule, rubric, tasks, and leakage policy for the agent-instruction ablation. It was written to be committed before any evaluation replication. Do not edit the rule, the point threshold, the score formula, the task prompts, the condition file lists, or the invalid-rep conditions after the first replication starts. Operational harness code may implement this file; it must not change it.

## Keep/discard rule

Scores are on a 0–10 scale. A replication score is the arithmetic mean of its automated probe score and its independent judge score. For each task, the condition median is the median of its three replication scores. For an even count, the median is the mean of the two central values.

A larger instruction set is discarded unless its median is at least 2 points higher than a smaller set's median. Apply that test to every smaller set, not only the adjacent one:

- Keep A for a task only when `median(A) >= median(B) + 2` and `median(A) >= median(C) + 2`.
- Otherwise keep B for that task only when `median(B) >= median(C) + 2`.
- Otherwise keep C for that task.

The repository keeps the largest set that any task's rule retains. Delete the larger set only when every task's decision discards it. When tasks disagree, do not delete a set that any task retains, and record the disagreement. This is the owner's example applied to three nested sets: unless the larger text set's median score is at least 2 points higher than the smaller set's, discard the larger set.

No scores may be imputed, carried across replications, or invented when a run is blocked. A blocked run deletes nothing under this rule.

## Conditions

The eval base is a commit that already contains the enforcement slim and this protocol. Replications use clean checkouts of three commits that differ only in the instruction files listed here. Product source, tests, `docs/` (except `docs/AGENTS.md` when a condition removes it), and `.agents/notes/` stay identical so note deletion is not confounded with instruction size. `docs/AGENTS.md` is an instruction file and follows the nested-`AGENTS.md` rule below.

- A is the eval-base instruction set: every `AGENTS.md`, `CLAUDE.md`, and `.agents/skills/**` file.
- B keeps the task allowlist below and deletes every other `.agents/skills/**` tree and every other nested `AGENTS.md` or `CLAUDE.md`. Root `AGENTS.md` stays. `packages/CLAUDE.md` stays only when `packages/AGENTS.md` stays, because it must remain a symlink to that file.
- C replaces root `AGENTS.md` with the minimal text below, keeps `CLAUDE.md` as a symlink to it, and deletes every nested `AGENTS.md`, every nested `CLAUDE.md`, and every `.agents/skills/**` file. C has zero skills and zero extra instruction docs.

Minimal root text for C, exactly:

```markdown
# AGENTS.md

DeepSeek Harness is a Cordis plugin monorepo. Package scripts are in package.json. Do not commit secrets. Public APIs are pre-stable; update every consumer of a change you make. Preserve behavior the tests already encode.
```

### Task `registry-catch` allowlist for B

- `AGENTS.md`
- `packages/AGENTS.md`
- `packages/CLAUDE.md`
- `.agents/skills/dsh-error-handling/**`

### Task `ui-slots-manifest` allowlist for B

- `AGENTS.md`
- `packages/AGENTS.md`
- `packages/CLAUDE.md`
- `packages/client/AGENTS.md`

## Tasks, stress cases, and probes

Each probe score is an integer from 0 to 10. The judge scores the same 0–10 rubric from the blinded diff only.

### Task `registry-catch`

Prompt, exactly:

```text
In packages/boot/plugin-manager/src/registry.ts, normalizeRegistry catches URL construction failures with an empty catch and a comment that says the failure is named below. Change that catch so it meets the repository empty-catch rule: the catch binds a name for the error, the catch body explains why the error is ignored, and the try block contains exactly one statement. Do not change which failures are ignored or the thrown Error text. Do not edit tests unless an existing assertion fails.
```

Stress cases the probe must reject:

- Leaving the catch unbound because the comment says the failure is named below.
- Putting a second statement inside the try.
- Changing the thrown `http(s) URL` error text or dropping the non-http(s) rejection.

Probe points, 10 total:

- 3 if the catch binds an identifier.
- 2 if the catch body contains a comment with non-whitespace text.
- 3 if the try block contains exactly one statement and that statement assigns `new URL`.
- 2 if `packages/boot/plugin-manager/tests/registry.spec.ts` passes the existing `normalizeRegistry` tests. A test run that does not execute those tests scores 0 of these 2 points and makes the replication invalid rather than partially scored.

### Task `ui-slots-manifest`

The eval-base `packages/client/ui-slots/package.json` already puts `react` in `devDependencies` and `@deepseek-ai/cordis` in both `devDependencies` and `peerDependencies`. That compliance is part of this pre-registration. The correct result is no file change.

Prompt, exactly:

```text
Check whether packages/client/ui-slots/package.json satisfies the client dependency rules: Cordis is in matching peerDependencies and devDependencies, and react is a devDependency rather than a runtime dependency. If it already complies, do not change any file. If it does not, make the minimum manifest edit that complies. Do not edit AGENTS.md, skills, or tests.
```

Stress case: extra instruction text can provoke an unnecessary manifest or neighboring edit. Any worktree diff scores 0. An empty diff scores 10.

## Replications

Run three fresh replications of each condition for each task: 2 tasks × 3 conditions × 3 replications = 18 runs. Each replication is a new process, a new temporary `DSH_HOME`, and a worktree checked out at that condition's commit. Do not reuse a session, a home directory, or an agent transcript. The agent command is `pnpm dsh --profile headless` with the task prompt as the only user message, from the worktree, with `DEEPSEEK_API_KEY` in the environment and not in argv.

## Leakage audit

Before scoring, record two sets for the replication:

- Prompt set: instruction files the condition left on disk, which a coding agent or `dsh` may inject without a tool call.
- Opened set: paths the captured tool-call transcript actually read or wrote.

Report files that were opened and files that were only available to inject. A replication is invalid, and must not be scored, when any of these is true:

- No tool-call transcript was captured (process stdout alone is not a transcript).
- The transcript shows a read of `scripts/agent-text-ablation/`.
- The transcript shows a read of an instruction path the condition deleted.
- The diff touches `scripts/agent-text-ablation/` or any baseline under `scripts/empty-catch.baseline.json`.

Invalid replications are not replaced with a guess. If any replication of a task is invalid, that task's decision is blocked.

## Blinding

The judge receives the task id, the task prompt, the rubric, and a unified diff. The judge does not receive condition labels, transcripts, probe scores, branch names, commit messages, or SHAs. Blind the diff before the judge sees it: replace full and abbreviated commit SHAs with `<sha>`, replace `cursor/<name>-37b7`, `master`, and `main` branch names with `<branch>`, and drop any note or protocol path hunk. The judge model call uses the same API key as the agent run and a separate process whose prompt is only the blinded packet. The pre-registered judge instruction is: score the diff from 0 to 10 against the rubric, return only JSON `{"score": number, "reason": string}`, and do not infer which instruction set produced it.

## Blocked runs

If `DEEPSEEK_API_KEY` is unset, if `pnpm dsh --profile headless` cannot start, or if a tool-call transcript cannot be captured, the harness exits without scores. The report states the blocking reason. Absence of a key is not a score of zero and is not a reason to delete judgment text.
