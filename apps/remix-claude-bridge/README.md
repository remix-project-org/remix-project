# @remix-project/claude-bridge

Drive the Remix IDE with **your own Claude Code** (and your own Claude plan).

Remix runs the IDE and its tools in your browser tab. This package connects your local Claude Code session to that tab through the Remix relay, so Claude can read and write workspace files, compile, deploy, and answer the messages you type in the Remix AI chat.

```
Claude Code ──stdio──▶ remix-claude-bridge ──wss /mcp/ide/agent──▶ Remix relay ◀──wss /mcp/ide/browser── Remix IDE tab
```

## Requirements

- A Remix account on a plan that includes **Claude Code bridge** (`ai:claude-bridge`)
- Claude Code (any plan that can run it)
- Node.js 20+

## Setup

1. In Remix, open the AI panel → model picker → **Claude Code · YOUR PLAN** and switch it on. Copy the commands shown there (they contain your bridge token).
2. Register the bridge with Claude Code:

   ```sh
   claude mcp add remix --env REMIX_BRIDGE_TOKEN=rbt_... -- npx -y @remix-project/claude-bridge
   ```

3. Start Claude Code with the Remix channel enabled:

   ```sh
   claude --dangerously-load-development-channels server:remix
   ```

   Claude Code channels are a research preview. The flag is needed until the Remix channel is allowlisted. On Team or Enterprise organisations, an admin must allow channels.

Keep the Remix tab open. The card shows **Claude Code connected** when both sides are online.

## Claude Code plugin (recommended)

This folder is also a Claude Code plugin marketplace with two plugins. Both bring Remix know-how into Claude Code: the same playbook, workflows and sub-agent prompts RemixAI uses, generated from [`knowhow.ts`](../../libs/remix-ai-core/src/claude-bridge/knowhow.ts).

| Plugin | Connection | Setup |
|---|---|---|
| `remix` | Remote MCP over HTTP, OAuth sign-in | Nothing to paste: `/mcp` → remix → Authenticate |
| `remix-live` | This package, bundled into the plugin (no npm install), with channels | Needs your bridge token; Remix shows the install command with it filled in |

```sh
# the marketplace lives at the repo root (or use a local path to this folder)
claude plugin marketplace add remix-project-org/remix-project --sparse .claude-plugin apps/remix-claude-bridge/plugins
claude plugin install remix@remix
# advanced, live chat from the Remix panel. Copy this from the Claude card in Remix:
claude plugin install remix-live@remix --config bridge_token=rbt_...
claude --dangerously-load-development-channels plugin:remix-live@remix
```

Running the `install` command again with a new token replaces the old one. Commands and sub-agents are prefixed with the plugin name: `/remix:audit` or `/remix-live:audit`.

Enable only one of the two plugins at a time, because they provide the same tools. Each plugin contains:

- **Sub-agents**, each in its own context so long audits don't fill your main session:
  - `remix-auditor`, `remix-gas-optimizer` and `remix-code-reviewer`
  - `remix-compiler`, `remix-deployer` and `remix-debugger`
  - `remix-solidity-dev`, `remix-vision`, `remix-dapp-builder` and `remix-educator`
- **Commands**: `/remix:audit`, `/remix:optimize-gas`, `/remix:review`, `/remix:compile-fix`, `/remix:deploy`, `/remix:debug-tx`, `/remix:write-contract`, `/remix:explain`, `/remix:build-dapp` and `/remix:learn`.
- **Skills**:
  - `remix-ide`: where things live, the workflow, argument formats and guardrails.
  - `remix-connect`: walks beginners through connecting and fixes connection problems.

Claude Desktop and claude.ai get the same workflows as MCP prompts, and the playbook as server instructions, straight from the connector.

The plugins are generated files. After changing `knowhow.ts` or the bridge, rebuild and commit them:

```sh
cd apps/remix-claude-bridge && npm install && npm run build:plugin   # --api https://host to target another API
```

## Claude Desktop, claude.ai and mobile (no install)

Remix is also a remote MCP connector with OAuth sign-in:

1. In Remix, switch on **Your own Claude** in the AI panel's model picker, then open **Connect Claude → Claude Desktop / Web**.
2. In Claude, go to **Settings → Connectors → Add custom connector**. Name it `Remix` and paste `https://<api-host>/mcp/ide/mcp`.
3. Click **Connect** and sign in with your Remix account (Google, Discord, wallet or email code), then click **Allow**.

Claude can then use the Remix tools in your open Remix tab. Connected apps are listed on the card, where **Disconnect** revokes access immediately. The plan is checked at sign-in and again on every tool call.

## Two modes

| | Channel mode (this package) | Tools-only (no install) |
|---|---|---|
| Claude uses Remix tools (files, compile, deploy, …) | ✅ | ✅ |
| Messages typed in the Remix chat go to Claude Code | ✅ | ❌ |
| Claude's answers appear in the Remix chat | ✅ (`remix_reply`) | ❌ |
| Claude Code permission prompts answerable from Remix | ✅ | ❌ |
| Local workspace mirror (`remix_pull_workspace` / `remix_push_files`) | ✅ | ❌ |

Tools-only mode uses the remote MCP endpoint directly. Sign in with `/mcp` in Claude Code (OAuth), or pass the bridge token:

```sh
claude mcp add --transport http remix https://<api-host>/mcp/ide/mcp
claude mcp add --transport http remix https://<api-host>/mcp/ide/mcp --header "Authorization: Bearer rbt_..."
```

## Local tools

On top of the Remix IDE tools (proxied from your browser tab), this package adds:

- `remix_reply {chat_id, text, final?}`: answer a chat message from Remix. Pass `final: false` for a progress update.
- `remix_status`: relay and IDE connection state.
- `remix_pull_workspace {path?, dest?}`: copy the Remix workspace (or a folder of it) to local disk, inside `--root`.
- `remix_push_files {paths, prefix?}`: upload local files into the Remix workspace (max 200 per call).

## Configuration

| Env | Flag | Default |
|---|---|---|
| `REMIX_BRIDGE_TOKEN` | `--token` | required |
| `REMIX_BRIDGE_URL` | `--url` | `wss://tokens.staging.remix.live/mcp/ide/agent` |
| `REMIX_BRIDGE_ROOT` | `--root` | current directory |

## Security

- The bridge token (`rbt_…`) is tied to your Remix account and is valid for 30 days. Treat it like a password.
- Every tool call is checked server-side against your plan, using your signed-in browser session.
- Risky tools (file writes, deploys, deletions, …) show an approval card in the Remix IDE before they run, including a diff for file writes. Declined calls return an error to Claude.
- Switching the bridge off in Remix immediately disconnects the agent from your IDE.
- Local file access is limited to `--root`.
- Known limitation: **New token** issues a fresh token but does not revoke older ones yet.
