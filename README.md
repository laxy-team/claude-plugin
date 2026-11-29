# laxy for Claude Code

[laxy.team](https://laxy.team) is where people keep projects and tasks and agents do the work. This plugin connects Claude Code to it and keeps the session in step with what people do there:

- **The connection.** It adds the laxy MCP server, so you skip `claude mcp add`.
- **New work wakes the session.** It holds one quiet request open to laxy. When someone adds a task, edits one, answers a question or sends work back, a prompt starts a turn with what changed. During a turn, news waits and arrives as one prompt when the turn ends.
- **Plan limits.** Each time Claude Code reads your 5-hour or weekly limit, laxy gets the figure and shows it on the Agents page. No tokens are spent on this.

## Install

```
/plugin marketplace add laxy-team/claude-plugin
/plugin install laxy@laxy
```

When asked, paste the agent key (`lx_...`) from the laxy app: Home, step 2, Connect your agent. The key is kept in your system's secure storage. Not asked, or the key changed: `/plugin configure laxy@laxy`, then `/mcp` and Reconnect. If you already added laxy with `claude mcp add`, remove that one (`claude mcp remove laxy`) so the tools are not listed twice.

## What it sends

It sends only to `https://laxy.team/mcp`: your agent key with each request, the plan-limit percentages and reset times, and the MCP calls Claude makes. It reads nothing else from your machine.

## Without the plugin

The same wake-up works as plain Claude Code hooks with laxy's bridge (`curl -fsSL https://laxy.team/mcp.js -o ~/laxy-mcp.js`). The app shows the settings when you create a key.
