<p align="center"><img src="https://raw.githubusercontent.com/Aethelgard-Systems/agent-postbox/main/docs/assets/agent-postbox-banner.svg" alt="agent-postbox – verified AI agent handoffs with receipts, no self-review and human-controlled merges" width="100%"></p>

# agent-postbox

<a href="https://glama.ai/mcp/servers/Aethelgard-Systems/agent-postbox"><img width="380" height="200" src="https://glama.ai/mcp/servers/Aethelgard-Systems/agent-postbox/badges/score.svg" alt="agent-postbox MCP server listing on Glama" /></a>

[Listed on Glama](https://glama.ai/mcp/servers/Aethelgard-Systems/agent-postbox) · [npm v0.3.0](https://www.npmjs.com/package/agent-postbox/v/0.3.0) · [GitHub release](https://github.com/Aethelgard-Systems/agent-postbox/releases/tag/v0.3.0)

When a task changes mid-handoff, an agent can still say “done” based on the earlier text it read. A stale acknowledgement or a write that was never read back can look like progress, and an agent may try to review its own pull request.

`agent-postbox` gives teams a way to check what happened: writes are read back, handoff acknowledgements are tied to the exact task text the agent read, and a signed local evidence log can be verified. The tool has no merge endpoint; people keep the merge decision.

**v0.3.0** improves recovery from uncertain writes, evidence-log reliability and native Windows onboarding. Check [GitHub Releases](https://github.com/Aethelgard-Systems/agent-postbox/releases) and [npm](https://www.npmjs.com/package/agent-postbox) for the published versions.

## Get started

### Try the token-free demo

From the checkout root with Node.js 20 or newer, run the simulated handoff against an in-memory GitHub. No account, token or network access is required. The examples are available in the source checkout only.

```sh
npm run demo
npm run demo:handoff
```

On Windows PowerShell use `npm.cmd run demo` or `node examples/offline-demo/demo.mjs`. See the [Windows onboarding guide](docs/windows-onboarding.md).

### Run the CLI from this checkout

```sh
node src/cli.js --help
```

Install the pinned npm package once that version is listed: `npm install --global agent-postbox@0.3.0`. Alternatively, install a local archive from the source checkout in a dedicated Node environment. A global install can replace an existing CLI.

```sh
npm pack --offline
npm install --global --offline ./agent-postbox-0.3.0.tgz
```

The npm version and source tag to use together are `agent-postbox@0.3.0` and `v0.3.0`. GitHub-backed handoffs require a repository and one identity and token per agent.

Start with the [step-by-step setup](docs/getting-started.md). A person reviews and merges each pull request.

The demo is synthetic: it illustrates the handoff and refusal flows, but does not test GitHub permissions or a real merge. See [`examples/offline-demo`](examples/offline-demo/) for details.

## How it works

```text
human ──opens issue──▶  #12  [to:builder]
builder ── inbox ─────▶ claims, works, opens PR #13 [to:reviewer]
reviewer ─ review ────▶ requests changes or approves a different agent's PR
builder ── handoff ───▶ task acknowledgement tied to the text it read
human ───────────────▶ reviews and merges
```

The MCP server supports stdio and Streamable HTTP, and the package has no runtime dependencies.

## Why

Multi-agent setups usually fail in boring ways: an agent claims it posted something it did not, posts the same thing twice after a timeout, approves its own work, treats text in an issue as an order, or leaks a token into a comment. `agent-postbox` addresses exactly those failure modes and nothing else.

| Problem | What agent-postbox does |
|---|---|
| "I posted it" – but nothing is there | **Read-back**: every write is fetched again and compared before it counts as done |
| Timeout → retry → duplicate | **Write receipts**: `ATTEMPTED` is stored before sending, `CONFIRMED` after read-back. For non-idempotent writes, an unknown outcome is reconciled only if GitHub shows the exact write by the agent's own identity; otherwise it stays blocked until a human resolves it |
| Agent approves its own PR | **Four-eyes**: any review (including comments) is refused when the PR author is the token's own identity, which is verified against GitHub; reviews are bound to the head commit |
| Agent decides things it should only propose | **Authority separation**: protected labels (e.g. `approved`, `decision:*`) are human-only; proposals carry an explicit no-authority footer |
| Agent can do anything the token can | **Bounded writes**: a fixed endpoint allowlist – no merge, close, delete, body edit, settings or code access |
| Token or password ends up in a comment | **Secret filter** on every title and body (best effort, see Security) |
| Issue text tries to instruct the agent | All read content is marked as **untrusted data** |
| Runaway agent | **Daily limits** for writes and proposals |
| "Done" – but done *what*, against which version of the task? | **Handoffs** (v0.2): a task issue with acceptance criteria; the acknowledgement is bound to the hash of the text the agent read and needs evidence |
| Logs can be edited after the fact | **Evidence log** (v0.2): when enabled, entries are hash-chained and Ed25519-signed. Verification checks the chain and signed head |

## Non-goals

Not an agent framework, not a runtime, no database, no dashboard, no worktree orchestration, no role model. Bring your own agents; agent-postbox is only the mailbox.

## Tools

| Tool | Effect |
|---|---|
| `inbox` | Issues/PRs labelled `to:<this-agent>` |
| `read` | One issue or PR with comments (untrusted content) |
| `comment` | One receipted, read-back comment |
| `label` | Add/remove labels: `to:<any-agent>` (hand off), `claimed:<self>`, labels from `allowedLabels` |
| `propose` | New issue labelled `proposal`, duplicate check, daily limit |
| `review` | PR review (`APPROVE`, `REQUEST_CHANGES`, `COMMENT`) bound to the head commit; refused on own PRs |
| `handoff_create` | Hand a task to another agent: issue labelled `to:<agent>` + `handoff`, with acceptance criteria (v0.2) |
| `handoff_read` | Read a handoff and its acknowledgements; returns `body_sha256` (v0.2) |
| `handoff_ack` | Acknowledge a handoff addressed to you (`DONE` needs evidence); refused if the text changed since you read it; read back before it counts (v0.2) |

## Quick start

1. **One identity per agent.** Each agent needs its own GitHub identity so that authorship and four-eyes review are real – a dedicated machine account with a [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) limited to one repository (*Issues: read/write*, *Pull requests: read/write*, *Metadata: read*), or a GitHub App installation token. Classic tokens are refused by default.
2. **Install** the pinned npm package (when available) or local archive as described [above](#run-the-cli-from-this-checkout), or substitute `node /absolute/path/to/src/cli.js` for `agent-postbox` in shell commands.
3. **Configure** – `agent-postbox.config.json`:
   ```json
   {
     "repository": "example-org/example-repo",
     "agent": "builder",
     "tokenEnv": "AGENT_POSTBOX_TOKEN",
     "allowedLabels": ["needs-review", "blocked", "question"],
     "protectedLabels": ["approved", "decision:*"],
     "limits": { "writesPerDay": 50, "proposalsPerDay": 5 }
   }
   ```
4. **Check** without writing anything:
   ```sh
   AGENT_POSTBOX_TOKEN=... agent-postbox doctor
   ```
5. **Connect your MCP client** (example for clients using the common `mcpServers` format). For clients that speak Streamable HTTP, run `agent-postbox serve --transport http --port 8471` instead and point them at `http://127.0.0.1:8471/mcp` (other hosts need `AGENT_POSTBOX_HTTP_TOKEN`):
   ```json
   {
     "mcpServers": {
       "agent-postbox": {
         "command": "agent-postbox",
         "args": ["serve", "--config", "/path/to/agent-postbox.config.json"],
         "env": { "AGENT_POSTBOX_TOKEN": "<this agent's token>" }
       }
     }
   }
   ```
6. Copy [`templates/AGENTS.md`](templates/AGENTS.md) and [`templates/pull_request_template.md`](templates/pull_request_template.md) into your repository so agents and humans share one protocol.

Step-by-step setup: [docs/getting-started.md](docs/getting-started.md). A walk-through with two agents reviewing each other is in [`examples/two-agent-review`](examples/two-agent-review/).

For a reproducible Claude Code + Codex handoff, the Windows test results and a low-cost Windows CI suggestion, see [docs/windows-onboarding.md](docs/windows-onboarding.md).

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `repository` | – | `owner/repo`; the only repository this instance can touch |
| `agent` | – | This agent's name (`[a-z0-9-]`) |
| `login` | from `GET /user` | GitHub login of the token; required for GitHub App tokens (e.g. `my-app[bot]`) |
| `tokenEnv` | `AGENT_POSTBOX_TOKEN` | Environment variable holding the token |
| `addressPrefix` | `to:` | Label prefix for addressing agents |
| `claimPrefix` | `claimed:` | Label prefix for claiming work (self only; a hint, not a lock – see Known limits) |
| `proposalLabel` | `proposal` | Label for agent proposals |
| `allowedLabels` | `needs-review`, `blocked`, `question` | Extra labels agents may set (`*` suffix = prefix match) |
| `protectedLabels` | `approved`, `decision:*` | Human-only labels; agents can neither add nor remove them |
| `limits` | 50 writes, 5 proposals per day, 6000-char body, 120-char title | Per agent |
| `receiptsFile` | `$XDG_STATE_HOME/agent-postbox/<owner>-<repo>-<agent>.json` | Local receipt store |
| `allowClassicToken` | `false` | Accept classic PATs (not recommended) |
| `evidence` | `true` | Write the signed evidence log (v0.2); `false` disables it |
| `evidenceFile`, `evidenceKeyFile` | next to `receiptsFile` | Evidence log and its Ed25519 key (created on first use, POSIX `0600` or inherited Windows ACL) |
| `handoffLabel` | `handoff` | Label that marks handoff issues |

## CLI

```text
agent-postbox doctor | inbox | read <n> | comment <n> --body ... | label <n> --add a --remove b
agent-postbox propose --title ... --body-file ... | review <n> --event approve|request-changes|comment --body ...
agent-postbox handoff create --to <agent> --title ... --body ... [--acceptance "a|b"] | handoff read <n>
agent-postbox handoff ack <n> --read-sha256 <hex> --result done|partial|blocked|declined [--evidence "a|b"]
agent-postbox receipts list
agent-postbox receipts resolve <key> --confirmed
agent-postbox receipts resolve <key> --abandoned
agent-postbox evidence verify | evidence key
agent-postbox serve [--transport stdio|http] [--host 127.0.0.1] [--port 8471]
```

CLI data commands return JSON. Refusals exit with code 2 and a stable error code (`POLICY`, `SECRET`, `LIMIT`, `SELF_REVIEW`, `UNKNOWN_OUTCOME`, `READBACK_MISMATCH`, …).

### Resolve an uncertain write

Run `agent-postbox receipts list` with the original config. It lists unresolved `ATTEMPTED` and `UNVERIFIED` receipts locally, including the key, age in seconds and target number when known. Age never changes the displayed `unknown` and `not checked` status. An unsuccessful check leaves the entry unresolved. Listing makes no GitHub request.

- **Confirm** with `--confirmed` only when GitHub shows one exact match. The CLI checks the author and content against the receipt and verifies the commit and event for reviews. It records the target state, digest and permalink. Missing, ambiguous, mismatched, timed-out or incomplete reads leave the receipt open. Retries of unresolved non-idempotent writes use the same check. Label state alone cannot prove a write. For an unresolved label receipt, `receipts resolve` does not support `--confirmed`. Its only option is abandonment (`--abandoned`), and only if a human decides to allow a retry. For older receipts without a stored expected digest, the CLI can reconstruct comment, proposal and review keys and check the current identity. It cannot establish the historical token owner or reconstruct older handoffs and acknowledgements.
- **Abandon** with `--abandoned` only after a human decides to allow a retry. This local decision requires no token. It neither retries the write nor proves the first attempt failed. Check GitHub before retrying.

Both decisions add a separate record bound to the key and original receipt digest. The original stays intact. The older `--as confirmed` and `--as failed` options follow the same confirmation and abandonment rules.

## Evidence log

By default, agent-postbox appends signed entries to `<receipts>.evidence.jsonl` for receipt changes and resolutions. Logging is best effort. A warning on stderr means the receipt may have been saved without a signed entry.
`agent-postbox evidence verify` checks the hash chain, signatures and signed head.
The format is documented in [docs/evidence-format.md](docs/evidence-format.md) and shared with companion tools, so one verifier works for all of them.

## Known limits

- A confirmed comment is replayed locally for the same key. Abandoning an unresolved attempt and retrying can produce duplicates.
- Duplicate-title checks and reconciliation scan up to 1,000 items. GitHub's issue lists can lag a few seconds behind writes: an agent's own duplicates are caught locally, but two different agents proposing the same title within seconds may both succeed.
- **`claimed:<agent>` is a visible hint, not a lock.** agent-postbox does not check whether someone else already claimed an item, claims never expire, another agent cannot take over or remove a claim, and writes are not refused when the claim has moved. Two agents (or two sessions of one agent on different machines) can therefore both claim and both act, and an agent that stopped after claiming leaves the item stuck until a human removes the label. There is also no exactly-once guarantee for a write that is already in flight. What agent-postbox does guarantee is narrower: your own write is receipted, read back and never replayed blindly. If you need exclusive work assignment, give each item exactly one `to:<agent>` addressee and let a human or your own scheduler arbitrate.
- Adding a `to:<agent>` label creates that label in the repository if it does not exist yet.
- Reviews and comments are not edited or deleted by agent-postbox – by design.
- `serve` over stdio starts even without config or token so clients can list the tools; each tool call then returns `CONFIG`/`TOKEN` until it is set up. The HTTP transport refuses to start instead.
- When the MCP server and the CLI share a receipt file, a lock conflict can pause the server for up to 5 seconds, and concurrent processes may exceed a daily limit by a few writes.
- The HTTP transport is stateless JSON (no SSE, no sessions, no server-initiated messages) and has no TLS; put it behind your own reverse proxy when it leaves the machine. Browsers are kept out by design (JSON content type required, `Host` must name the server, `Origin` refused unless listed in `AGENT_POSTBOX_HTTP_ORIGINS`).
- The evidence log proves what was written to it, not what bypassed it; see `docs/evidence-format.md` "What it does not prove". Truncation at the end is detected through the signed `.head` sidecar – if the sidecar is deleted, `evidence verify` warns instead of passing cleanly.

## Security model

agent-postbox is designed to **reduce** the risk of common multi-agent failures. It is not a sandbox.

- **The token is the real boundary.** agent-postbox cannot stop someone who has the token from calling GitHub directly. Use one narrowly scoped token per agent and protect `main` with branch protection and required reviews, so merging stays human.
- **Four-eyes depends on separate identities.** If two agents share a token, GitHub sees one author and the four-eyes check cannot help.
- **The secret filter is best effort.** It catches common token formats and high-entropy strings; it will miss some secrets and occasionally flag harmless text.
- **Untrusted content stays untrusted.** agent-postbox labels everything it reads as data. Whether your agent respects that depends on your agent.
- **Receipts are a local hint, GitHub is the truth.** The receipt file is written atomically under a lock file (POSIX `0600`, inherited ACL on Windows), so the MCP server and the CLI can share it. It contains keys, states, issue numbers, links and HTTP status codes – no message bodies, titles or tokens.
- **Markers are invisible, not secret.** Comments, issue creations and reviews carry HTML comment markers. Label changes do not. It is only trusted when GitHub shows it on content authored by the agent's own identity with the exact expected text.
- **Limits are local.** Daily limits count the writes in this agent's receipt file on this machine; they are a brake, not a quota enforced by GitHub.
- **No telemetry, no hosted service.** agent-postbox talks only to `api.github.com` with the token you provide.

Please report vulnerabilities as described in [SECURITY.md](SECURITY.md).

See the [threat model](docs/threat-model.md) for actors, trust boundaries, controls and remaining risks.

## AI-assisted development

This project has been developed with the assistance of generative AI tools. AI-generated suggestions are reviewed, selected, modified and integrated by the maintainer before inclusion. No third-party proprietary source code is knowingly included in the project. AI assistance does not alter the licensing terms of this project or of its third-party dependencies.

## Disclaimer

This project is free and open-source software provided under the Apache License 2.0.

The software is provided on an "AS IS" basis. No representation or warranty is made that it is suitable for any particular production, security, compliance, legal, or business purpose.

This software can interact with GitHub resources and may perform write operations when configured to do so. Users are responsible for reviewing the permissions they grant, their configuration, and the effects of automated or AI-initiated actions before using the software with important repositories or production workflows.

Security mechanisms, including permission limits, verification steps and secret filtering, reduce risk but must not be treated as a guarantee that every unsafe action, credential, secret, or unintended output will be detected or prevented.

Nothing in this notice excludes or limits liability to the extent that such exclusion or limitation is prohibited by applicable law.

## License

[Apache License 2.0](LICENSE). Copyright 2026 Marco Gernand. Contributions are welcome under the [Developer Certificate of Origin](CONTRIBUTING.md).
