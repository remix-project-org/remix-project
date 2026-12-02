---
name: "remix-connect"
description: "Helps the user connect Claude to their Remix IDE and fixes connection problems (\"connect to Remix\", \"Remix tools missing\", \"no IDE connected\", sign-in errors). Use when Remix tools are unavailable or fail with a connection or auth error."
---

# Connecting Claude to Remix

Remix (the Solidity IDE in the browser) is driven through a relay at Remix's API. Claude talks to the relay, the relay talks to the user's open Remix tab. The user needs a Remix account with the Claude bridge on their plan.

## Diagnose first
1. If no Remix tools exist at all (not even `remix_status`), the Remix connection is not signed in. The fix depends on the app the user is in; give only the matching steps:
   - **Claude Desktop or claude.ai** (no `/mcp` there): Customize in the left sidebar → Connectors → Remix → Connect. A window opens to sign in to Remix (email, Google, GitHub or MetaMask) and approve Claude. Then start a new chat.
   - **Claude Code in a terminal**: run `/mcp`, pick the remix server. "needs authentication": choose Authenticate and sign in in the browser. "failed": the API is unreachable; try Reconnect in a minute.
2. Otherwise call `remix_status`. It says whether a Remix tab is connected and signed in, whether the plan includes "Your own Claude", which file is open, and the exact next step. Repeat that step in plain words: usually open https://app.staging.remix.live, sign in, open the AI assistant, pick "Your own Claude" in the model menu and switch it on.
3. Tool calls that answer "declined" were rejected in Remix's approval panel (the user turned on "approve every change"). Ask before retrying.
4. A call answering "paused" means the user pressed Pause in the Remix AI panel. Stop and wait until they resume.
5. A call that times out may be waiting for approval in the Remix tab. Ask the user to look there before you retry.

## Beginners
Explain in plain words: Remix is the editor, Claude is the assistant. Once connected Claude can read and write their contracts, compile, deploy to a test chain (Remix VM: free, no real money) and explain everything it does. Suggest a first step, for example `/remix:learn` or "write me a simple token contract".

## Live mode (advanced)
The `remix-live` plugin also lets the user chat from the Remix panel and have this Claude Code session answer. Remix shows the install command with the user's bridge token in it (AI assistant → model picker → Your own Claude → Claude Code tab). Then start Claude Code with:

    claude --dangerously-load-development-channels plugin:remix-live@remix

Only switch a user to live mode if they ask for it.
