# @remix-project/claude-bridge

Drive the Remix IDE with **your own Claude Code** (and your own Claude plan).

This package connects your local Claude Code session to your open Remix tab, so Claude can work in your workspace and answer the messages you type in the Remix AI chat.

## Requirements

- A Remix account on a plan that includes **Claude Code bridge** (`ai:claude-bridge`)
- Claude Code (any plan that can run it)
- Node.js 20+

## Setup

1. In Remix, open the AI panel → model picker → **Claude Code · YOUR PLAN** and switch it on. Copy the commands shown there (they contain your bridge token).
2. Register it with Claude Code. Your token is like a password: don't share it.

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

Claude can then use the Remix tools in your open Remix tab. Connected apps are listed on the card, where you can disconnect them.

## Configuration

| Env | Flag | Default |
|---|---|---|
| `REMIX_BRIDGE_TOKEN` | `--token` | required |
| `REMIX_BRIDGE_URL` | `--url` | set by the Remix card |
| `REMIX_BRIDGE_ROOT` | `--root` | current directory |
