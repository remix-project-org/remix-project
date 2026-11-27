---
name: "remix-connect"
description: "Helps the user connect Claude to their Remix IDE and fixes connection problems (\"connect to Remix\", \"Remix tools missing\", \"no IDE connected\", sign-in errors). Use when Remix tools are unavailable or fail with a connection or auth error."
---

# Connecting Claude to Remix

Remix (the Solidity IDE in the browser) is driven through a relay at Remix's API. Claude talks to the relay, the relay talks to the user's open Remix tab. The user needs a Remix account with the Claude bridge on their plan.

## Diagnose first
1. Call `remix_status` if it exists. "No Remix IDE tab connected" means the relay works but the browser side is missing: ask the user to open https://remix.ethereum.org, sign in, open the AI assistant and turn on Claude in the Claude card.
2. If no Remix tools exist at all, the MCP server is not connected. Tell the user to run `/mcp` and check the "remix" server:
   - "needs authentication": select it and choose Authenticate. A browser window opens to sign in to Remix and approve Claude.
   - "failed": the API host is unreachable or the plan lacks the Claude bridge. The Remix tab's Claude card shows the plan status.
3. Tool calls that answer "denied by the user" were rejected in Remix's approval dialog. Ask before retrying.

## Beginners
Explain in plain words: Remix is the editor, Claude is the assistant. Once connected Claude can read and write their contracts, compile, deploy to a test chain (Remix VM: free, no real money) and explain everything it does. Suggest a first step, for example `/remix:learn` or "write me a simple token contract".

## Live mode (advanced)
The `remix-live` plugin also lets the user chat from the Remix panel and have this Claude Code session answer. Remix shows the install command with the user's bridge token in it (AI assistant → model picker → Your own Claude → Claude Code tab). Then start Claude Code with:

    claude --dangerously-load-development-channels plugin:remix-live@remix

Only switch a user to live mode if they ask for it.
