# Windows onboarding: Claude Code + Codex

This path pairs Claude Code as `builder` with Codex as `reviewer`. It uses the CLI pinned to `0.2.1` and one shared GitHub test repository. The two agents need separate GitHub identities and separate fine-grained tokens, each limited to that repository with Issues and Pull requests read/write and Metadata read. Keep `main` protected; a person reviews and merges the pull request.

**For a real GitHub-backed run, use WSL 2 for the CLI and both MCP clients.** The `v0.2.1` CLI entry point uses a file URL pathname as a Windows filesystem path; native Windows Node fails to start the CLI (`ENOENT`, path contains `Z:\Z:`). This work is documentation-only and does not change `src/`. Native Windows Node can run the offline demo and the focused tests below, but that does not make the real CLI usable there.

## Choose the install path

For a real GitHub-backed setup, open a WSL shell with Node.js 20 or newer and install the pinned npm release there:

```sh
npm install --global agent-postbox@0.2.1
agent-postbox --help
```

For a token-free, network-free simulation, native Windows Node is fine after making a separate source checkout. The published `agent-postbox@0.2.1` npm archive does not contain `examples/` (confirmed with `npm pack agent-postbox@0.2.1 --dry-run --json`):

```powershell
git clone --branch v0.2.1 --depth 1 https://github.com/Aethelgard-Systems/agent-postbox.git agent-postbox-demo
Set-Location agent-postbox-demo
npm.cmd run demo:handoff
```

The demo is synthetic and in-memory. It does not validate GitHub permissions, real MCP client setup, or a real merge. It can also be run directly with `node examples/offline-demo/handoff-demo.mjs` after checkout.

## Configure the two agents

In a test repository, create `builder.json` and `reviewer.json` with the same repository and different agent/token environment names:

```json
{ "repository": "YOUR_ORG/YOUR_TEST_REPO", "agent": "builder", "tokenEnv": "BUILDER_TOKEN" }
```

```json
{ "repository": "YOUR_ORG/YOUR_TEST_REPO", "agent": "reviewer", "tokenEnv": "REVIEWER_TOKEN" }
```

From the WSL shell, check each identity before registering MCP servers. The angle-bracket values are placeholders; replace them locally and never commit or paste real tokens into task text, issue comments, or this guide.

```sh
export BUILDER_TOKEN='<BUILDER_TOKEN>'
export REVIEWER_TOKEN='<REVIEWER_TOKEN>'
builder_config="$(realpath builder.json)"
reviewer_config="$(realpath reviewer.json)"
agent-postbox doctor --config "$builder_config"
agent-postbox doctor --config "$reviewer_config"
```

Run the WSL versions of Claude Code and Codex, then register the builder server with Claude Code and the reviewer server with Codex. These commands use the CLIs' stdio MCP registration options and absolute config paths:

```sh
claude mcp add --scope local postbox-builder --env BUILDER_TOKEN='<BUILDER_TOKEN>' -- agent-postbox serve --config "$builder_config"
codex mcp add postbox-reviewer --env REVIEWER_TOKEN='<REVIEWER_TOKEN>' -- agent-postbox serve --config "$reviewer_config"
```

The example tokens are placeholders only. Both clients store MCP configuration locally, so inspect their local configuration and keep any file containing a real token out of Git. The command shapes are based on `claude mcp add --help` and `codex mcp add --help`; client versions can change their options.

## One handoff, read-back, evidence verification

1. A human creates an issue in the test repository addressed to `builder` with `to:builder` and includes the task and acceptance criteria.
2. Claude Code calls `handoff_create` for Codex. Include acceptance criteria:

   ```json
   {
     "to": "reviewer",
     "title": "Implement the small change",
     "task": "Make the agreed change in the test repository.",
     "acceptance": ["Change is present", "Focused check passes"]
   }
   ```

   The write is read back before it is reported confirmed. Keep the returned issue number.
3. Codex calls `handoff_read` for that issue and notes `body_sha256`. After doing the work and opening a pull request with its own Git tooling, Codex acknowledges the exact handoff it read:

   Replace the example issue number, PR number, and hash with the returned values:

   ```json
   {
     "number": 123,
     "read_sha256": "BODY_SHA256",
     "result": "DONE",
     "evidence": ["PR #456", "Focused check command and result"]
   }
   ```

   `DONE` requires evidence. If the handoff text changed after the read, the acknowledgement is refused; Codex must read it again and use the new hash. The acknowledgement is also read back.
4. Claude Code reads the handoff and PR and checks the evidence. With that agent's token environment variable set, run `agent-postbox evidence verify --config "$builder_config"` to verify its signed evidence log; Codex can verify its own log with `--config "$reviewer_config"`. Evidence verification is a CLI command, not one of the MCP tools. Each agent's evidence file is local to that agent's configured state path; verification is not a GitHub-wide audit.
5. Claude Code does not review a pull request authored by the same GitHub identity as its token. The other identity may review it. Agents have no merge endpoint: a human makes the merge decision and merges the pull request.

The handoff and evidence operations above match the CLI help and implementation. MCP clients expose `handoff_create`, `handoff_read`, and `handoff_ack`; the CLI provides `evidence verify`.

## Windows verification observed for this checkout

Windows Node.js `v24.22.1` and npm `11.19.1` were available. The WSL checkout was reached through a temporary `cmd.exe pushd` drive mapping; no system setting or permission was changed.

| Probe | Result |
|---|---|
| `node --test test/demo.test.js test/handoff.test.js` | Pass: 5 tests, 0 failures |
| `node --test test/compat.test.js` | 2 pass, 1 fail: the CLI help test cannot launch `src/cli.js` because its Windows file URL pathname is passed as a filesystem path |
| `node --test test/evidence.test.js` | 3 pass, 1 fail: test expects Unix private-file mode `0600`; Windows reports a different mode |
| `npm.cmd test` | Started under Windows Node; the two failures above appeared and the run then stopped making progress, so it was interrupted. Full Windows suite is not verified green. |

The `compat` failure reflects a real native-Windows CLI startup bug in this release. The evidence mode failure is a Windows-specific test expectation. The successful focused probe only verifies the synthetic demo and handoff tests; it does not verify native Windows CLI usage. Reproduce it from the repository root with the command in the first row.

## Budget-conscious Windows CI option (proposal only)

After the native Windows CLI path and the Unix file-mode test are fixed, a low-cost Windows CI lane could be one `windows-latest` job in a manually started `workflow_dispatch` workflow, pinning Node 24 and running `npm ci` and `npm test`. Keep the existing Linux CI as the normal required lane and avoid Windows minutes on every push or pull request. This is a documentation suggestion only; no workflow is enabled or added here.
