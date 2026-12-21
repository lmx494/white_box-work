# Whitebox Workflow (`whitebox-workflow`)

Upgrade AI coding decisions from "soft prompt constraints" in `AGENTS.md` / `SKILL.md` to a **code-enforced state machine + an anti-forgery gate tied to real turns + tool-backed GitHub search filtering + ArchUnitTS acceptance guards**.

> **Let the user decide how to get there and where to go; the AI is only the vehicle.**
> No matter how clearly you state it, only you truly know what you want—the requirements you can't put into words, the realities only you have lived through. The model cannot guess them, and should not guess for you. Even if your decision seems irrational to the AI, even "if you want to jump out of a window, that is still your call," the final say must remain with you.

> This is currently the **DSH (DeepSeek Harness)-first Phase 1 release** (triggered by `/whitebox`); the core state machine and MCP Server are decoupled, so Claude Code and Codex CLI adapters can be attached in Phase 2.

---

## Design philosophy

1. **AI drafts, humans finalize.** The AI breaks the work into parts, gathers information, and writes solution cards; the human reviews the parts list, changes importance levels, and makes the final call. The AI never asks and answers itself.
2. **Parts and levels are visible and editable by the human.** Decomposition is not a private AI affair: every part's responsibility, boundaries, acceptance criteria, and importance level are laid out in front of you. You can change levels, delete parts, add notes, or send the whole thing back for re-decomposition.
3. **Low-level parts are decided by AI, high-level parts by the human.** After assessment, low-importance parts are locked in for AI implementation; high-importance parts must go through evidence-backed GitHub research and a six-field solution comparison, with you making the final decision.
4. **fail-closed.** If something cannot be found, it is "undefined"—no guessing. Placeholder words (TBD / to be determined / omitted) are rejected outright, and ordinary chat replies grant no approval whatsoever.
5. **Facts must carry sources.** GitHub solutions must come from a real search session, with star counts consistent with tool records; fabrication is rejected. Self-proposed solutions must state how they were verified.
6. **Fully auditable.** `.whitebox/audit.jsonl` is a SHA-256 hash chain; tampering with any entry is detected by `doctor` / `whitebox_status`.

## Approval mode: stop and ask, don't decide for you

When the flow reaches a human node, the AI **stops** and presents "current situation + preset options + Other":

- **Step 3 human review** (after the AI decomposes the work and assigns levels): the DSH desktop app **automatically opens a structured approval dialog**—each part has a `HIGH`/`LOW` option, and the Other field accepts free text (explain a level change, delete a part, send back for re-decomposition). Once you answer, the plugin submits automatically and continues the flow. If the dialog is unavailable, it falls back to commands:

  ```text
  /wb-approve ok                           Approve the current decomposition and levels
  /wb-approve P1=HIGH P2=up                Change levels (up/raise -> HIGH, down/lower -> LOW)
  /wb-approve drop=P3                      Delete a part
  /wb-approve P1=custom:note               Add a solution note to a part
  /wb-approve revise=what to change        Send back for re-decomposition (free text)
  ```

  Any unrecognized free text is also treated as `revise`: **what you say is what gets audited**. The AI does not interpret or rewrite your intent—it goes back and re-decomposes using your exact words.
  Note: `custom:` free text consumes everything until the next part key, so place structured directives such as `drop` before `custom:` (e.g. `drop=P3 P1=up P2=custom:note`).

- **Step 6 final decision** (after the solution comparison for high-importance parts is ready): the same dialog opens automatically—each high-importance part lists candidate solutions as single-choice options, plus "custom solution" / "more research", with explanations written in the Other field. If the dialog is unavailable, it falls back to commands:

  ```text
  /wb-approve P1=A P2=B                    Select by solution number
  /wb-approve P1=custom:custom solution    Record as a user-specified solution
  /wb-approve P1=research:what else to find  Send back for more research (feedback optional)
  ```

**Why aren't the dialog or commands just ordinary conversation?** Because ordinary chat cannot distinguish "what the user said" from "what the AI generated." Answers from `ctx.userQuestions.ask()` are structured data produced by the host (the AI cannot forge them), while `/wb-approve` is a one-turn credential (Turn-Nonce Receipt): both hash the answer into the receipt before unlocking the state machine. This is the code-level implementation of "even irrational decisions must be made by a human."

## Core capabilities (mapped to the 10 parts)

1. **`P1` Deterministic state machine + hash-chain audit log** ([src/core/state-machine.ts](src/core/state-machine.ts), [src/core/ledger.ts](src/core/ledger.ts)):
   - Strict transitions: `CLARIFYING -> CLARIFIED -> DECOMPOSED -> WAITING_HUMAN_REVIEW -> REVIEWED -> OPTIONS_RESEARCH -> WAITING_HUMAN_DECISION -> DECIDED -> IMPLEMENTING -> VERIFIED`.
   - `.whitebox/audit.jsonl` uses an append-only SHA-256 hash chain; any tampering is detected by `doctor` / `whitebox_status`.
2. **`P2` Human-decision anti-forgery gate (Turn-Nonce Gate)** ([src/core/gatekeeper.ts](src/core/gatekeeper.ts)):
   - A one-time challenge code is generated when entering Step 3 / Step 6; the AI cannot ask and answer itself in the same turn. A human must explicitly run `/wb-approve` (DSH) or `whitebox confirm-turn` (CLI) to write a one-turn receipt before the flow may proceed. Ordinary chat replies never grant approval.
3. **`P3` GitHub batch search and hard-filtering engine** ([src/github/search.ts](src/github/search.ts), [src/github/client.ts](src/github/client.ts)):
   - Built on `octokit` (REST Search plus GraphQL batch fetching of `README` and `package.json`/`pyproject.toml`); supports `HTTPS_PROXY` / `WHITEBOX_GITHUB_PROXY`.
   - Hard-deletes repositories with `stars < 100`, no commits in the last 6 months, or `archived`; AI self-proposed solutions are only allowed as a supplement when there are `< 3` qualifying solutions.
4. **`P4` Strict six-field solution card validation** ([src/core/solution-card.ts](src/core/solution-card.ts)):
   - Enforces `What this is`, `What it's like to use`, `Benefits`, `Costs`, `What you have to give up`, and `When it's not a good fit`, plus consistency with the GitHub search session and star count, or a verification method for self-proposed solutions.
5. **`P5` Shared MCP Server** ([src/mcp/server.ts](src/mcp/server.ts)):
   - Built on `@modelcontextprotocol/server`, exposing all `whitebox_*` tools (stdio mode); human review and decision nodes return `reviewPrompt` / `decisionPrompt` cards.
6. **`P8` Native DSH Cordis plugin and Skill** ([src/dsh/plugin.ts](src/dsh/plugin.ts), [.dsh/skills/whitebox/SKILL.md](.dsh/skills/whitebox/SKILL.md)):
   - Registers native slash commands `/wb-status`, `/wb-approve`, `/wb-verify`, `/wb-reset`;
   - `/wb-approve` parses differently by phase: Step 3 supports level changes, deletion, notes, and send-back; Step 6 supports choosing a solution, custom solutions, and more research;
   - In the `tools/pre-execute` waterfall it physically blocks business file writes and shell execution before a decision is made, and permanently forbids the AI from tampering with `.whitebox/` directly.
7. **`P9` Install, uninstall, and doctor CLI** ([src/cli/installer.ts](src/cli/installer.ts), [src/cli/doctor.ts](src/cli/doctor.ts)):
   - Safely merges incrementally into project-level `.dsh/` or global `~/.dsh/` (old files are backed up automatically; uninstalling does not damage pre-existing configuration).
8. **`P10` Post-implementation ArchUnitTS and AST anti-regex guards** ([src/verifier/verify.ts](src/verifier/verify.ts)):
   - Uses `archunit` to check for zero circular dependencies and module-boundary violations, combined with a TypeScript AST scan that forbids smuggling in regex or empty stubs under paths marked `forbidRegexFallback`, and verifies that Step 6 decision dependencies are actually installed and imported. Acceptance fails if there are no non-declaration source files under `src/` or the project configuration cannot be resolved.

## Quick start

```bash
# 1. Build and run the full test suite
pnpm install
pnpm run build
pnpm test

# 2. Health check (add --network to check GitHub connectivity online)
node ./dist/cli/index.js doctor
node ./dist/cli/index.js doctor --network

# 3. Install into the current project or globally into ~/.dsh
node ./dist/cli/index.js install --scope project
node ./dist/cli/index.js install --scope global

# 4. Mount the plugin and run in DeepSeek Harness (dsh)
dsh web --patch ./.dsh/plugins/whitebox-cordis.patch.yml
```

### Network and proxy notes

- Configure `GITHUB_TOKEN` (or `WHITEBOX_GITHUB_TOKEN`) to raise the GitHub search rate limit from 10 to 30 requests per minute and enable GraphQL batch file fetching.
- If your machine needs a local proxy to reach GitHub, set `HTTPS_PROXY` or `WHITEBOX_GITHUB_PROXY` (for example `http://127.0.0.1:7890`).

## Ecosystem

This repository is the `planner` part ("plan first, human decides") of the DSH plugin ecosystem. Without `workflow-engine` it is fully standalone: `/whitebox` and the `whitebox_*` tools work as usual. When the host exposes `workflowBus`, it also registers a `planner` slot adapter so `/wsr` and `/wsrh` can drive planning through the lubricant layer's deterministic pipeline; `/sr` is unaffected and keeps its own search → execute → review → gate chain. Other independently-usable parts on the same bus: [dsh-memory-domains](https://github.com/lmx494/dsh-memory-domains) (retrieval), [dsh-ai-review](https://github.com/lmx494/dsh-ai-review) (review), [dsh-ai-history](https://github.com/lmx494/ai-history) (history). Use any part alone, or combine them into one pipeline.

## Design trade-offs and known limits

For my future self, and for anyone who wants to copy this approach:

- **What is the credential bound to?** Dialog answers are host-generated structured data, so the receipt records the answer hash directly (`source: dsh_dialog`); `/wb-approve` parses user input straight into the state machine, so the approval is exactly what you said. On the generic MCP/CLI path (`confirm-turn` + `submit_*`), the receipt currently only proves "someone approved" and is not bound to the answer content—in theory the AI could get a stamp and then submit a different set of decisions. This is a known gap; Phase 2 should bind the receipt to the answer hash.
- **Why send free text back instead of letting the AI rewrite it?** Only the human knows the full meaning of what is written in "Other." Having the AI guess on the spot how to change things hands the decision back to the model. Therefore any input that cannot be structured becomes `revise`: your exact words go into the audit, the AI re-decomposes with those words, and then stops to ask you again.
- **Why can't we wait on parts asynchronously yet?** Phase 1 first guarantees "wait for the whole batch, but never self-approve." Any `research` in Step 6 sends the whole flow back to solution research. To allow "P1 is decided and its work continues while P2 is still waiting for a human," decisions need to be locked per part—that is the next step.
- **No equivalent gate in the clarification stage yet.** `whitebox_confirm_clarification` can be called directly by the AI; if goals and constraints are also "unspoken requirements," this step should likewise record user provenance—planned for Phase 2.
- **The initial assessment is still the AI.** Code can guarantee structure and flow, but not that the AI decomposes or assesses correctly; risk hints are regex heuristics. Step 3 human review is the only substantive correction point, which is why its editability (change levels / delete parts / send back) is the safety valve of the entire design.
