# Windows onboarding: Claude Code + Codex

This path pairs Claude Code as `builder` with Codex as `reviewer`. It uses the local v0.3.0 release candidate and one shared GitHub test repository. The two agents need separate GitHub identities and separate fine-grained tokens, each limited to that repository with Issues and Pull requests read/write and Metadata read. Keep `main` protected; a person reviews and merges the pull request.

## Try the local checkout

Run these commands at the checkout root with Node.js 20 or newer. The archive excludes the examples.

```powershell
node src/cli.js --help
npm.cmd run demo:handoff
npm.cmd test
npm.cmd pack --offline --dry-run
```

The demo uses in-memory GitHub data. The following optional GitHub-backed walkthrough uses WSL 2 for both MCP clients. Install from the same local source in a dedicated WSL Node environment before using the commands below.

```sh
npm pack --offline
npm install --global --offline ./agent-postbox-0.3.0.tgz
agent-postbox --help
```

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

## Local verification of the v0.3.0 candidate

| Environment | Command | Result |
|---|---|---|
| Native Windows, Node.js 24.22.1 | `npm.cmd test` | 75 passed, 0 skipped |
| Linux under WSL, Node.js 22.23.4 | `npm test` | 75 passed, 0 skipped |

The suite exercises CLI startup, stdio MCP, offline handoffs and receipt resolution with synthetic GitHub data. It does not establish live GitHub permissions, MCP client registration or a real merge.

On POSIX the tests check mode `0600` for the private key, evidence log and receipt file. On Windows they use Windows PowerShell to compare each file’s access rules with a control file inheriting the same directory ACL. This checks inheritance only. Choose a private state directory and check its ACL before storing keys. Node’s Windows mode bits cannot establish owner-only access.

## Budget-conscious Windows CI option (proposal only)

A low-cost Windows CI lane could be one `windows-latest` job in a manually started `workflow_dispatch` workflow, pinning Node 24 and running `npm ci` and `npm test`. Keep the existing Linux CI as the normal required lane and avoid Windows minutes on every push or pull request. This is a documentation suggestion only; no workflow is enabled or added here.
