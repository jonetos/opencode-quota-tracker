# opencode-quota-tracker

A `/quota` slash command for the [OpenCode](https://opencode.ai) terminal UI that shows your remaining **OpenCode Go** subscription usage — the rolling ~5-hour window plus the weekly and monthly meters — in a native TUI dialog.

Zero model calls: the report is rendered by the terminal plugin itself, so checking your quota never consumes the quota you are checking.

## The problem

OpenCode Go meters reset on three cadences (rolling ~5 h, weekly, monthly), but the TUI doesn't surface them — you end up opening the web console mid-session. And the obvious fix is a trap: a server-side command that posts the report as a session message wakes the agent, which then *answers the report* with a model call, burning the very quota you wanted to check. That was version 1 — see the [design note](#design-note-why-this-is-a-tui-command-and-not-a-server-command).

## What it looks like

<!-- TODO: replace this mock with a real screenshot of the dialog (docs/screenshot.png) -->

```
📊 OpenCode Go quota — workspace "Personal"

5h window    [█░░░░░░░░░]  7% used · 93% left · resets in 4h 3m (Wed, Nov 25, 8:29 PM)
Weekly       [██░░░░░░░░] 20% used · 80% left · resets in 4d 8h (Mon, Nov 30, 1:00 AM)
Monthly      [█░░░░░░░░░] 10% used · 90% left · resets in 25d 4h (Sun, Dec 20, 9:20 PM)
```

Rendered in a dialog; Enter/Esc closes it. The report follows your **system locale** — Spanish systems see it in Spanish with es-ES dates.

## Install

Requires OpenCode V2 and an OpenCode Go subscription.

```sh
git clone https://github.com/<your-user>/opencode-quota-tracker \
  ~/.config/opencode/plugins/quota-tracker
```

Then restart the TUI (or run `/reload`) and type `/quota`.

Prefer no git? Just copy `index.ts` and `tui.ts` into `~/.config/opencode/plugins/quota-tracker/` (or `$XDG_CONFIG_HOME/opencode/plugins/quota-tracker/`).

## How it works

OpenCode is client–server: the TUI talks to a local background service that exposes an HTTP API. Plugins are packages with *parts* that run in different processes. This repo has two:

- `index.ts` — a minimal **server part**. It registers nothing; it only gives the package its identity, because *the TUI loads the TUI parts of the plugins its server loads*.
- `tui.ts` — the **TUI part**. It registers the `/quota` slash command in a global keymap layer. Running it never touches the session.

Data flow when you type `/quota`:

1. The TUI part spawns `opencode api get /api/experimental/usage/limits`. The `opencode` CLI resolves the local service's port and authentication itself — **no tokens or credentials anywhere in this code**.
2. The service answers with the real subscription meters: `{ go: { rolling, weekly, monthly } }`, each `{ percent, limited, resetsAt }`.
3. Formatting is done by pure functions: a 10-cell `█`/`░` bar proportional to `percent`; remaining time computed from `resetsAt − Date.now()` and collapsed to days/hours/minutes; a limit-reached flag when `limited` is true.
4. Strings and dates follow the **system locale**, detected via `Intl.DateTimeFormat().resolvedOptions().locale` (BCP-47 language subtag, e.g. `es-ES` → `es`). Strings live in a small `STRINGS` table — English and Spanish today, English fallback for anything else; adding a language is one entry. Dates are formatted with the default `Intl` locale.
5. The report is displayed with `context.ui.dialog.alert()` — a local dialog. Cost: 0 tokens, 0 model calls.

## Design note: why this is a TUI command and not a server command

The failure that shaped the design:

- Version 1 registered `/quota` as a **server-side command** that posted the report as a synthetic session message. The service log and a live test showed that admitting a synthetic message **schedules an agent execution**: the model received the quota report as input and politely answered it, consuming quota.
- Adding `resume: false` stopped the model call — but the message was then never rendered, because the chat view only shows inbox items once the session *runs* (for any other reason). The report sat dormant until the next prompt.
- Conclusion: in the server's session-inbox model there is no "show in chat without executing the model". A purely visual command belongs in the TUI part, which renders local UI at zero cost.

Each step above was verified empirically against the running service (command registry, admitted inbox messages, session token counters), not guessed.

## Error handling

- Subprocess killed after 20 s; the failure dialog shows the captured stderr.
- Binary fallback chain: `$OPENCODE_BIN` → `opencode` on `PATH` → the current process binary.
- Non-JSON or unreadable CLI output is handled, never thrown.
- A meter missing from the response renders as `sin datos` instead of breaking the report.
- Any unexpected error is caught and shown in the dialog, with a hint to run `opencode service status`.

## Caveats

- `/api/experimental/usage/limits` is an **experimental, undocumented endpoint** of the local service. It can change or disappear without notice.
- It reports Go-plan rate meters only. Per-model spend lives in the OpenCode console (Activity › Usage).
- Strings ship in English and Spanish; any other detected locale falls back to English. Dates always use the system's `Intl` format.

## How it was made

Designed and iterated with AI assistance (OpenCode), by directing a coding agent through OpenCode's own extension system:

- **Plan** — read the plugin and command documentation, chose the registration API for a slash command.
- **Iterate** — the service logs exposed first a plugin load failure, then the session-inbox semantics described in the design note.
- **Verify** — every hypothesis was tested live against the local HTTP API before moving on.

The author can walk through any part of it without the code in front of them: which endpoint is called, how authentication is delegated, how the remaining time is calculated, and how the plugin integrates with OpenCode's part-based plugin lifecycle.

## License

[MIT](LICENSE)
