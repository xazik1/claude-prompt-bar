# prompt-bar

A Claude Code mod that adds one bar above the prompt box:

- **5h / 7d rings**: how much of your 5-hour and 7-day usage limits you have used, with the time to reset. Read from Claude Code's own rate-limit figures (the same the status line gets); no model call.
- **Prompt cache**: `warm` with the minutes left until the cache expires, or `cold`. Read from Claude Code's own prompt-cache expiry; no model call.
- **Master prompt** (click it; in the terminal you can also focus the bar with ctrl+x tab, then press `m`; or type `/master-prompt`, optionally followed by your draft): rewrites the draft in your prompt box into a stronger, more ambitious prompt and puts it back in the box for you to read before sending. This is the only thing that calls the model (default `opus`, configurable as the plugin option `model`).

Where Claude Code cannot read the prompt box (the Desktop app keeps its own), pressing Master prompt arms it instead: type your draft and press Enter, and it is rewritten rather than sent. If the box will not take the rewrite, it shows in the bar with Send, Copy and Drop.

If a rewrite fails, the reason (an API error, a dialog in the way, an empty draft) is shown next to the button.

Works in the terminal (rings drawn as ○◔◑◕● glyphs) and in the Desktop app (rings drawn as SVG).

## Install

At the prompt of a terminal session:

```
/plugin install prompt-bar --marketplace xazik1/claude-prompt-bar
```

From a shell:

```bash
claude plugin install prompt-bar --marketplace xazik1/claude-prompt-bar
```

On an older Claude Code that answers `unknown option '--marketplace'`, use two steps:

```bash
claude plugin marketplace add xazik1/claude-prompt-bar
claude plugin install prompt-bar@prompt-bar
```

Answer `y` to add the marketplace and pick the **user** scope. The bar then shows in every new Claude Code session, in the terminal and in the Desktop app's Code tab (local sessions).

In the Desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `xazik1/claude-prompt-bar`, then Add plugin.

To change the model Master prompt uses, open `/plugin`, pick prompt-bar, and set **Master prompt model**.
