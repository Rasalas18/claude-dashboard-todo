# claude-dashboard-todo

A Claude Code mod that opens a dashboard pane beside the chat: what the session is using, plus a todo list for the project folder you started Claude Code in.

- **Header**: project folder, git branch with changed-file count, model, reasoning effort, session time, turns and cost.
- **Usage**: context window fill with a little "weather" (☀ clear → ↯ compact soon), the 5-hour and 7-day rate limits with time to reset and a pace marker (`┼` = where you would be at an even pace; you get "under pace", "on pace", "ahead of pace" or "⚠ out in …"), and whether the prompt cache is still warm.
- **Todo**: one list per project folder, kept across sessions and `/clear`. Items are numbered as `/todo done` and `/todo rm` expect, and a long list scrolls inside its card while the rest of the dashboard stays put. Each item shows its first two lines; `▸` opens a long one in full (the Usage card steps aside meanwhile) and `▾` closes it. Click an item to mark it done, `+` to add one, the trash icon to clear done items, `?` for the commands.

Done is final: nothing reopens an item. If work comes back, add a new one.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install todo --marketplace Rasalas18/claude-dashboard-todo
```

Answer `y` to add the marketplace, then pick a scope (user = every session, every folder).

From a shell:

```
claude plugin install todo --marketplace Rasalas18/claude-dashboard-todo
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `Rasalas18/claude-dashboard-todo`, then Add plugin.

## Use

| You want to | Type |
| --- | --- |
| Open the dashboard | `/todo` |
| Add an item | `/todo buy milk` |
| Mark item 2 done | `/todo done 2` (or `/todo done buy milk`) |
| Remove item 2 | `/todo rm 2` |
| Remove items 2 and 3 | `/todo rm 2 3` (`done` takes several too) |
| Remove all done items | `/todo clear` |

The dashboard opens by itself at start-up when the terminal is about 144 columns wide or more; otherwise use `/todo`.

Claude gets a `todo` tool too (list, add, done, rm), so you can say "add fixing the login to my todos". Every call shows up in the chat.

## Notes

- The trash icon is a [Nerd Font](https://www.nerdfonts.com/) glyph; without one installed it shows as a box.
- Lists are stored by Claude Code in the mod's own store under `~/.claude/plugins/store/`, keyed by folder path. Nothing leaves your machine.
- The dashboard reads the same figures as the status line: it makes no model requests. The tool's description adds about 150–200 tokens to each request.
