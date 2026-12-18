# Roppo

[English](README.md) · [简体中文](README.zh-CN.md) · [Documentation](docs/README.md)

Roppo is a local-first workspace for one assistant or a team. Ask an assistant to change a project, or load a team template for parallel research, implementation and review. Follow the work, inspect file changes and decide what to integrate in the same conversation.

![Assistant list, conversation and workbench in Roppo](docs/images/workspace.png)

## Quick start

From a source checkout, use Node.js 22.19 or newer, npm, Git, curl 7.71+ and tar. Run `npm ci` online to install both host and workspace UI dependencies. The local interface can then start without another npm download. If the optional LaTeX download is interrupted, chat can still start. Run `npm run setup:latex` to resume and verify typesetting. To reuse verified downloads, set `ROPPO_TECTONIC_CACHE` to a copy of `.local/tectonic` from the same platform.

```sh
npm ci
./start.sh
```

1. Open the local link printed by the launcher and create your account. Personal installations default to `~/.roppo`.
2. Open the sidebar settings, add a [model connection](docs/guides/models.md) and test it. Keep credentials local. Provider charges may apply.
3. Create an assistant and send a message, or open a project and ask it to identify the test commands before editing anything.
4. For parallel work, load a [team template](docs/guides/teams.md) in an empty conversation. See [workspace isolation and handoff](docs/guides/agents.md).

## Explore

- [Terminal](docs/guides/cli.md) · [Docker and Linux](docs/operations/deploy.md) · [Backups and recovery](docs/operations/maintenance.md)
- [Connectors](docs/guides/connectors.md) · [Browser and desktop](docs/guides/browser.md) · [Memory](docs/guides/memory.md)
- [Standalone Harness](packages/harness/README.md) · [Development and testing](CONTRIBUTING.md) · [Support](SUPPORT.md)

In **Settings → Connectors → [Kaggle](docs/guides/connectors.md#kaggle)**, search public datasets without signing in. For account access, use browser sign-in or a Kaggle API token.

The default host is for one local user. Worktrees isolate file versions. Command access depends on the execution environment. Keep approval prompts enabled when you want to review external actions.

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE), [third-party attribution](THIRD_PARTY.md) and [security reporting](SECURITY.md).
