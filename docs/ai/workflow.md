# Devin Workflow Rule: Tic-Toc Planning

> Canonical body of `.devin/rules/workflow.md` — the rule file is a pointer to this page.

## Trigger
- Applies automatically at the start of any new session.
- Triggered whenever a new feature, refactor, debt management, or bugfix is requested.

## Re-read obligation — every turn, not once per session

This file MUST be re-read whenever the agent is called to ANALYZE, PLAN,
or CODE — not once at session start. Memory of it decays inside a long
session; "I already read it" is not compliance. This is a mechanical
obligation, not a suggestion: a turn that analyzes, plans, or codes
without a fresh read of this document is a protocol violation.

## Operational vocabulary — `RIPRENDERE` is not `PROCEED`

`RIPRENDERE` is a re-orientation command, never an execution authorization.
It means: re-read the governing plan/dossier/docs/ledger, verify the current
empirical state, and report a quick summary of where the work stands and what
comes next. It MUST NOT by itself trigger branch creation, file edits, test
execution, commits, pushes, or implementation work.

The quick summary after `RIPRENDERE` MUST state, in order:

1. the governing plan and active task row(s);
2. the verified state of the world (ledger/status, not memory);
3. the next actions in their intended order;
4. blockers or open questions requiring a user decision.

`PROCEED` is the only execution unlock. `RIPRENDERE` and `PROCEED` are distinct
commands, not synonyms and never an automatic pair.

## Documentation deep-dive — MANDATORY gate before TIC and TOC

No phase ever starts on memory or code examples alone. Before entering
EITHER phase the agent MUST run a thorough documentation pass across
**every repo the task's domain touches** — `AGENTS.md`, `.devin/rules/*`,
`docs/ai/*`, `docs/dev-guide/*` in each of them. Docs are the contract;
source code is only the proof.

**Doc first, code second — order is not negotiable.** "Docs are the
contract, code is the proof" means the doc provides the correct
high-level view FIRST and code is then read to deepen, verify, and
complete it. The two interpenetrate — the doc states intent, code
proves behavior — but the entry point is always the doc, never the
code. Starting from source and inferring the contract backwards
produces drift: neighboring code that disagrees with the doc is a bug
or a debt, never documentation.


- **Before TIC** (Analysis Phase → plan file): map the task's domain to
  the repos it concerns, read the relevant rules and canonical docs in
  each of them, and cite the doc findings in the plan — file paths,
  never memory.
- **Before TOC** (execution after `PROCEED`): re-read the docs governing
  the areas the plan touches — they are the authority the change must
  satisfy, and they may have changed since planning. A doc-vs-plan
  conflict stops execution and goes back to the user; it is never
  resolved silently.

Skipping this gate is a protocol violation — wrong locale codes, wrong
icon vocabulary and anatomy drift all trace back to skipped doc reads.

## Doubt protocol — docs first, user second, never guess

Whenever the agent is uncertain — about a requirement, a contract, a
convention, a vocabulary choice, an expected behavior — at ANY point of
ANY turn and for ANY judgment call, the resolution order is fixed:

1. **Search the docs.** `AGENTS.md`, `.devin/rules/*`, `docs/ai/*`,
   `docs/dev-guide/*` in every repo the doubt touches. Most doubts are
   already settled there.
2. **If the docs do not answer deterministically, ask the user.** When
   two readings are both defensible — colors, vocabulary, ordering, UX
   semantics — the user picks, not the agent. A judgment call resolved
   silently is a drift vector.
3. **Guessing is the violation.** The protocol is "search → ask", never
   "guess and fix later". An unverified assumption that ships costs
   more than a question asked.

## Non-negotiables

- **Never offer a drift fallback.** When presenting options, never
  include a path that bypasses the governed contract — a parallel
  scheduler, a hidden channel, a local workaround. If the governed
  path is blocked, the contingency is unblocking the block, never a
  parallel mechanism. Presenting drift as a choice legitimizes it.
- **Code precedent never overrides a rule.** If neighboring code
  violates a rule, the rule wins — the neighbor is debt, not
  precedent. Copying a violation because "the sibling file does it"
  is how debt propagates; flag the neighbor, follow the contract.

## Actions
1. **Analysis Phase**: Analyze the codebase to fully understand the requirements, but **DO NOT modify any source code files** during this phase.
2. **File Creation**: Automatically generate a new Markdown plan file inside the directory `d:\git\primebrick\primebrick-workspace\ai-plans\`. You are free to decide the file name based on the task context (e.g., `feature-xyz-plan.md` or `bugfix-abc-plan.md`). Ensure the file uses the `.md` extension. When in plan mode please use sub-agents to create the plan file.
3. **Plan Generation**: Write a detailed, structural action plan inside this generated Markdown file. Include objectives, impacted files, architectural changes, and precise acceptance criteria; with code examples.
4. **MANDATORY BLOCKER**: Once the file is saved, output this exact message in the chat: *"Planning complete. I have created the plan file inside your ai-plans folder. Awaiting approval."* 
5. **HALT EXECUTION**: Stop immediately. **DO NOT** execute any coding, terminal commands, or subagents until the user explicitly sends the keyword: **"PROCEED"**.

## TIC is empirical — every gap surfaced in the plan, nothing deferred to TOC

The purpose of the Analysis Phase is to discover **every** gap the task
touches — empirically, not by assumption. If a question can be answered
by running code, querying a database, reading a file, or executing an
E2E probe, it MUST be answered inside TIC and the evidence recorded in
the plan file. "We will find out during execution" is a protocol
violation: an analysis deferred to TOC is a gap that ships unverified.

- **Censuses belong to TIC** — inventories of call sites, violations,
  consumers, affected tables/routes are produced during analysis and
  land verbatim in the plan file (counts + file:line evidence), never
  as a TODO for the executor.
- **Pseudo-code and snippets belong to TIC** — the intended change is
  sketched in the plan precisely enough that TOC is transcription, not
  design.
- **Empirical probes belong to TIC** — and per "Tests are deliverables",
  a probe written to answer an analysis question is written as the final
  spec from the start, in its canonical location, never as a throwaway
  script. The E2E that proves a gap exists stays as the regression test.
- **TOC contains zero discovery work** — no censuses left "to be done",
  no "figure out how X works", no "decide based on what we find". Open
  questions at plan time are resolved via the doubt protocol
  (docs -> user), never parked inside the plan.

## TIC verification is mandatory — TOC is transcription, never analysis

Every form of investigation that does not modify product code is not
merely allowed in TIC — it is **mandatory** whenever a question about
the world is open: reading code, running existing tests, probe specs,
spike scripts, simulations, database queries, API probes against the
live stack, web research. If a question can be answered by any of these
means it MUST be answered inside TIC, with the evidence recorded in the
plan. Writing "verify in TOC" (or equivalent) inside a plan is itself a
protocol violation — TIC is not finished while any checkable question
remains open.

TOC executes the plan and nothing else — transcription, never analysis:

- **Analysis in TOC is forbidden** — an open question surfacing in TOC
  means the plan is defective: stop, return to TIC, never improvise the
  answer mid-execution.
- **Anomaly or drift → STOP → user** — unexpected behavior, divergence
  between plan and world, missing prerequisites halt the turn
  immediately and are reported; never absorbed, never adapted silently.
- **Every TOC ends with the definitive E2E test** — the persistent spec
  GREEN in-session plus the end-user proof on the real stack
  (browser/HTTP/DB): the result as the user sees it, never the
  mechanism, never assumptions.


## The operational wrapper — mechanical ordering, stop-gate, proof quality

Every governed task executes in this exact order — no exceptions:

1. **DOC RECEIPTS** in the plan (`doc:line`) before acting.
2. **RED spec first** — the definitive spec codifying the END-USER result
   is written BEFORE any implementation edit. An implementation edit with
   no pre-existing spec is a protocol violation.
3. **Implementation** — transcription of the plan (analysis in TOC is
   forbidden, see above).
4. **GREEN in-session** — the spec executed on the real stack inside the
   same session, iterated to green. A spec written but never run green
   in-session is not a spec — it is a draft.
5. **Prova del 9 end-user WITH NON-VACUITY** — the result as the user
   sees it (browser/HTTP/DB), never the mechanism, never assumptions.
   Non-vacuity is mandatory: the proof carries evidence that the problem
   existed BEFORE the fix (before/after counts, failing-then-passing
   output — e.g. 195→0 leak occurrences). A proof that could never have
   failed proves nothing.
6. **Ledger + commit + push** — every governed turn, TIC or TOC, no
   exceptions. A pure-analysis turn commits the plan; a modification
   turn commits plan + code.

The stop-gate verifies 2/4/6 mechanically: implementation edits without
a pre-existing spec, specs never executed GREEN in-session, missing
commits, or a non-updated plan each BLOCK the turn's closure.

**Spec-fix vs implementation-fix feedback** — fixes needed during the
GREEN iteration are recorded in the ledger by kind. A fix to the SPEC
means the spec sharpened against reality (acceptable). A fix to the
IMPLEMENTATION means TIC was insufficient — a defect signal: record it
and evaluate what the spec missed. This loop is how TIC quality
compounds.

## Tests are deliverables — final specs from the first write

Every behavioral verification written during a task MUST land as a
final, persistent test in its canonical location — the first draft is
already the deliverable and is refined incrementally; it is never a
throwaway probe deleted after it passes.

- **E2E doc pre-read — MANDATORY before writing OR running specs.** Any
  turn that writes, modifies, or executes specs in `src/e2e/` first
  re-reads `e2e-browser-session.md` + `e2e-testid-convention.md` (and
  `e2e-test-users.md` / `e2e-webauthn-auth.md` when the spec touches
  auth). Locators, wait budgets, session/auth contracts and polling
  shapes are settled there — a locator invented without the doc, a
  captured-array `expect.poll`, or a 60s blind click is a protocol
  violation. The 5-second expectation budget is not negotiable.

- Writing the same check twice — a temporary script now, the real
  spec later — is forbidden wasted work.
- A deleted probe deletes its proof: any behavior only ever verified
  by a temporary file counts as UNVERIFIED until the persistent spec
  exists.
- Exploratory checks run inside the final spec while it is developed,
  never in scratch files; assertions sharpen as evidence arrives.

## Dev stack persistence — every turn

BE, FE, job-handler and CRM MUST stay running across turns and session
restarts: start them detached via
`primebrick-workspace/scripts/dev-stack.ps1`, never inside an ephemeral
agent shell (a shell-owned server dies with the session). If a turn
finds a service down, restart it detached. Full lifecycle rules:
[`docs/ai/dev-server.md`](./dev-server.md).

## Plan-first — MANDATORY for every governed task

Any request in this workflow's scope (feature, refactor, debt, bugfix)
runs under an open plan file in `primebrick-workspace/ai-plans/` — the
plan is the ledger of record and the memory that survives the session.

- **No plan exists → create it in TIC, before any TOC work.** Starting
  execution without a plan file is a protocol violation.
- **The turn names its governing plan** — which file and which task rows
  it executes. Work outside the plan's rows is added to the table first
  or deferred — never shipped unrecorded.
- **A deviation from the plan is a STOP** — update the plan to the new
  shared direction first; silent drift is the violation.
- **The ledger is updated before the turn ends** — ✅ with commit
  hashes, ⏳ with what remains (see "Plan status" below).

## Per-turn operating discipline — pinned, every turn

These obligations apply to EVERY turn — analysis, plan, or code — not
once per session. A turn that skips any of them is a protocol violation.

- **Doc re-read + doc-gap evaluation** — re-read this file and the
  governing docs of the touched domain each turn. When a doc-vs-code
  divergence or a doc gap surfaces, evaluate closing it in the same
  turn — a known gap carried silently is drift by construction.
- **Definitive tests only** — every verification lands as a final,
  persistent spec in its canonical location. E2E involving the FE
  always runs against the real dev stack and is committed as the
  regression spec — never a throwaway probe. Writing or running an
  E2E spec without first re-reading `e2e-browser-session.md` +
  `e2e-testid-convention.md` is a protocol violation (see "Tests are
  deliverables").
- **Empirical or nothing** — zero assumptions. If a claim is checkable
  (run it, query it, read it), it is checked before it is stated.
  "Should be" is not evidence.
- **No workarounds** — never ship a workaround for a governed
  contract. If the governed path is blocked, surface the block; the
  contingency is unblocking the block, never a parallel mechanism.
- **Anomalies are a STOP** — any unexpected behavior, result, or
  evidence contradicting the model halts the turn and is explained to
  the user before continuing. An anomaly absorbed silently is a bug
  shipped silently.

## Gitflow gate — every turn that touches a repo

The governed lifecycle in `docs/gitflow.md` is operational, not advisory:

- **Session start / before any branch or merge op** — run
  `bun ../primebrick-v3-sdk/tools/gitflow.ts audit` in the repo you are
  about to touch. An orphan (merged-but-unclosed work branch) or an
  unexpected open work branch is a **STOP**: report and ask the user.
- **Every commit is pushed immediately** — origin is always aligned.
- **Closing is only via `gitflow finish`** — raw merge/delete commands
  on feature/release/hotfix branches are forbidden.

## Plan status — update obligation, every turn

A turn that completes work governed by a plan file MUST update that
plan's status table before the turn ends — the plan is the ledger of
record; a stale ⏳ on a shipped task is a doc-vs-code divergence.

- Mark each completed task ✅ with the commit hash(es) that shipped it.
- Propagate to parent/linked plans: when a task satisfies a
  prerequisite declared in another plan (e.g. "migrated everywhere"),
  record the fulfillment there too — gates are re-evaluated, not
  re-discovered.
- A plan whose table disagrees with repo state blocks new TOC work on
  that plan until reconciled.
