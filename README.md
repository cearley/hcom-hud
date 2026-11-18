# hcom-hud

See your [hcom](https://github.com/aannoo/hcom) agent at a glance, right above the Claude Code prompt.

```
◉ novi · active (tool:Bash) · ✉ 2 · #cool
```

- **Band:** your handle, status (colored), what it's doing, unread messages and tag.
- **`/hcom`:** a pane with every hcom agent, you first.

It stays out of the way: nothing is drawn or run outside hcom-launched interactive sessions.

## Install

At the Claude Code prompt:

```
/plugin install hcom-hud --marketplace cearley/hcom-hud
```

Answer `y` to add the marketplace, then pick a scope (user is first). Or from a shell:

```bash
claude plugin install hcom-hud --marketplace cearley/hcom-hud
```

Then launch agents as usual with `hcom claude`.

## How it works

Every 3 s, and just after each prompt, tool call and turn, it reads `hcom list --json`. If hcom stops answering, the band dims to `?` and retries after a minute.

## Develop

```bash
claude --plugin-dir .        # run from a checkout
claude plugin validate .
claude plugin test .
```

MIT licensed.
