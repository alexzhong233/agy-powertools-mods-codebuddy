---
name: codebuddy-subagent
description: Use the local CodeBuddy CLI subagent MCP tools to discover models, ask a single question, or launch isolated parallel workers with permission tiers and workspace containment.
---

# CodeBuddy Subagent

These tools drive the **local** `codebuddy` CLI installed on the user's machine. No remote API is called by this plugin. Require Node.js >= 22.13.

## Tools

| Tool | Use |
| --- | --- |
| `codebuddy_list_models` | Discover available model slugs, default model/effort and reasoning tiers from `codebuddy --help` and read-only `~/.codebuddy` metadata. Call this before choosing a model. |
| `codebuddy_ask` | One question to one subagent. Returns the final text, steps, usage, and a `sessionId` for resume. |
| `codebuddy_worker_run` | Launch one or more isolated worker runs in a named workspace. Supports fire-and-poll parallelism. |

## Four permission tiers

| Tier | Behavior |
| --- | --- |
| `read-only` (default) | `dontAsk`; read tools only. No writes, shell, agent, or web tools. |
| `workspace-write` | `acceptEdits`; read + edit tools. Bash/PowerShell are disallowed and every write is confined to the worker `cwd`. |
| `workspace-exec` | `bypassPermissions`; shell and edits allowed. |
| `full-access` | `bypassPermissions`; all local tools allowed. Use only with explicit user intent. |

Pass `disableAllTools: true` for a pure text answer with every tool switched off. Prefer the least privileged tier that works.

## workspace-write containment

In `workspace-write`, a write tool call whose target resolves outside the worker `cwd` is rejected before execution with `workspace-boundary-violation`; the run fails rather than touching the file. Absolute paths inside `cwd` are normalized to relative paths. Shell tools are disabled, so containment holds even for a misbehaving prompt. Give each worker its own workspace directory and never point it at a directory you do not want changed.

## Parallel workers

Launch several workers without blocking:

```
codebuddy_worker_run({ prompt, cwd, permission: "workspace-write", waitMs: 0 })
```

Then collect results by polling with `waitOnly: true` and the returned run ids:

```
codebuddy_worker_run({ waitOnly: true, runIds: [id1, id2, id3] })
```

`waitMs: 0` starts immediately; `waitOnly: true` waits/polls only and never starts new work. Keep one workspace per worker so boundary checks stay meaningful.

## Practical rules

- Pass a short `model` slug from `codebuddy_list_models` when the task needs a specific model; omit it to use the CLI default.
- Reuse `sessionId` (or the returned `resumeCommand`) to continue a thread; use `ephemeral: true` when no session should persist.
- `maxSteps` bounds agent turns; `timeoutMs` / `idleTimeoutMs` bound wall-clock time.
- Check `usage` and `touchedFiles` in the result before reporting what changed.
- Never ask the subagent for Antigravity credentials; this plugin has no access to them.
