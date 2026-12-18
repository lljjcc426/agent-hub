# Running and maintaining Roppo

## Start the right instance

```sh
./start.sh
./start.sh setup /path/to/private-directory --no-open
./start.sh serve /path/to/config.json
```

The first command starts or reopens a personal installation in `~/.roppo`. The second selects a private installation directory. `serve` uses an existing configuration and does not open a browser. Keep the original configuration and state directory when returning to an existing deployment.

Older checkouts used a sample configuration for a bare `./start.sh`. That is no longer the default. To keep that deployment, explicitly run `./start.sh serve examples/config.json`; the launcher never moves or merges state. The two repository examples use a `stateDir` pair with `current` and `previous` paths relative to the configuration file. The host checks for an existing database before credentials. New installations use the current path. If both databases exist, stop both hosts, back up both directories, then replace the pair in your private configuration with a single path pointing to the intended directory. A string path always wins. When copying the configuration outside the repository, use an absolute path to preserve the same location.

The launcher builds `dist/workspace-ui/`. When invoking TypeScript entry points directly, first run `npm run build:workspace`. The local account authenticates browser access; CLI and MCP clients continue to use the host token. Do not share a management link as a public invitation.

For command options, run `./start.sh help`. Host diagnostics and reopening an account entry use:

```sh
./start.sh check /path/to/config.json
./start.sh open http://127.0.0.1:PORT /path/to/state/access-token --no-open
```

## Browser entry points

Open `/` or `/chat` for the workspace. The launcher uses `/auth` for first-time setup and sign-in. Models, device connections, usage and account controls open in Settings. Previous standalone pages, the classic chat selector and the invitation guide return HTTP 404 without redirection.

For programmatic invitations, `POST /entry-setup/share` returns `text`, `entries` and an `invite` value. Use the text directly or send `{"invite":"…"}` to `POST /entry-guide`. The response no longer includes a browser URL.

## Enable memory and reminders on an older personal installation

Fresh personal installations create a private workspace when the registered user sends the first Chat message. Older installations can preview how their chats and Worker tasks will be assigned. Stop the host and any supervisor after current work finishes, close active browser sessions and take the private installation backup described below. Run these commands from the new checkout with the original configuration path.

```sh
./start.sh scope-migration personal-preview /path/to/personal/config.json
./start.sh scope-migration personal-apply /path/to/personal/config.json <reviewed-fingerprint>
```

Preview checks the registered account, each local conversation and the chain connecting every task to its chat. Review the counts, blockers and `reviewsToRecheck`. If a Chat reaction is waiting for processing, let the old service settle that conversation before stopping it again. Each listed Worker report was submitted under the previous permissions and still awaits acceptance. Finish its review before migrating, or request a fresh review in the linked chat after activation. If a record has ambiguous ownership or a non-Chat source, use an explicitly reviewed [Router scope migration](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/docs/ROUTER_SCOPE_MEMORY_IMPLEMENTATION_2026-11-06.md). Applying requires a fresh fingerprint and zero blockers. The command verifies a backup before switching the database and prints its location.

The upgraded service starts paused. Review task owners and the migration record with authenticated `GET /router-scopes`. Resolve pending items before sending `migration.activate` to `POST /router-scopes` with a fresh `operationId` and the reviewed migration revision as `expectedRevision`. If the host was running before migration, resume it using `POST /action` with `{"action":"resume"}`. Historical messages are retained without replaying them into long-term memory.

To roll back before restarting or writing to the migrated database, run the following command with the operation ID printed by the preview.

```sh
./start.sh scope-migration personal-rollback /path/to/personal/config.json <operation-id>
```

After the database has advanced, preserve new inputs and use forward repair. The rollback command checks the unchanged database and configuration before switching.

## Independent monitoring

For independent host and task monitoring, use `./start.sh supervise /path/to/config.json` after stopping the existing host. It runs separate host and Watchdog children. A separately managed `serve` process can use `./start.sh watchdog /path/to/config.json`, but that observer cannot restart a host it does not own. See [Watchdog operation, authority and recovery](#independent-monitoring). Plain `setup`/`serve` does not start the independent observer.

## Before an upgrade

1. Record the current Git commit, Node version, configuration path, and state directory.
2. Stop or finish active work deliberately. Review uncertain external deliveries before retrying them.
3. Create and verify a backup. For a complete migration snapshot, stop the host and its supervisor before copying the rest of the private installation.
4. Check out the intended revision in a separate checkout, run `npm ci`, `npm ci --prefix packages/harness` and `npm run check`, and read its changes to persistent formats.
5. Restart with the same intended configuration. Verify login, task state, model connectivity, and any browser profiles you need.

Do not run two hosts against the same state directory. A database rollback cannot undo a Git push, a website change, a sent message, or changes to a working directory.

## Backups and restore

The database backup command snapshots committed SQLite state and managed configuration/credentials. Use a new, private destination each time:

```sh
./start.sh backup /path/to/config.json /path/to/new-backup
./start.sh verify-backup /path/to/new-backup
```

This is **not a complete personal installation backup**. Separately preserve, as applicable:

- `personal-account.json`, including remembered-session state;
- the `browser/` directory and its encryption key, including an externally configured key;
- subscription account credentials and external environment files;
- source working directories, task worktrees, and local artifacts;
- CLI authentication and any provider-specific files outside the installation.

These files contain secrets. Keep backups private and never attach them to a public issue. Website sessions may still expire or be tied to a device. Losing the password-vault key prevents recovery of saved passwords.

Stop the host and supervisor before restoring:

```sh
./start.sh restore /path/to/config.json /path/to/backup
```

Restore verifies the database format and checksum and preserves the previous database state before replacement. It does not restore files omitted from the backup or undo external effects. Use code compatible with the backup's schema; do not assume an arbitrary older checkout can read newer state. Restoring an old account file can also restore old remembered sessions; revoke them after recovery.

## Runtime and platform notes

macOS supports the standalone Seatbelt command sandbox; Linux uses Bubblewrap and needs a compatible host policy. There is no automatic fallback to unrestricted commands. See [Linux deployment and acceptance](deploy.md). The systemd template in `deployment/` needs local review; it is not a one-command production deployment.

The host binds to loopback. Remote access, TLS, backups, and service supervision are deployment responsibilities. A personal local account is not a tenant isolation boundary. Windows browser and command-sandbox acceptance is not yet complete.

For help, open a [discussion](https://github.com/pythc/agent-hub/discussions) with redacted diagnostics rather than your state directory.

## Same-machine team delegation

Optional managed-team delegation uses isolated local instances and a separate signed loopback service. Cross-machine delegation and a Worker directly coordinating another instance are outside the final scope. See [delegation operation and recovery](../guides/agents.md). Enabling it raises the database barrier to 10 (11 for remote goal nodes); Webhook protocol activation remains independent. Preserve the instance identity, stop the supervisor before restore, and review the incompatible-version gate before switching code. The database backup is still not a complete installation backup.

For container setup and its verified platform limits, see [Docker deployment](deploy.md). Local service templates still require deployment-specific review.

## Configuration compatibility

Roppo pins Zod to **4.6.7**, including the constrained-collection fix for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). Use the committed lockfile with `npm ci`; no Zod 3 compatibility import is used by Roppo's schemas.

### Preserved behavior

- Omitted object settings still receive their nested defaults. The schema uses Zod 4 input defaults (`prefault`) where Zod 3 parsed an empty default object.
- Sparse settings patches still update only supplied keys. Explicit empty objects keep their existing reset-to-default behavior; omitted keys do not materialize defaults.
- Prompt previews without a draft use saved instructions. Supplying a draft or an empty object affects only the preview and does not save settings.
- String-keyed provider parameters and tool arguments still allow arbitrary JSON values, subject to the existing reserved-key and downstream tool validation.
- MCP tools continue to advertise required arguments and pagination defaults, and use the same host APIs.

Synthetic fixtures captured with Zod 3.25.76 at commit `02202ad` cover minimal and configured deployments. The upgrade suite compares normalized values, serialized round trips, persisted settings, sparse saves, revision conflicts, transaction failure, restart, and database backup/restore. Existing Worker, model-adapter, account, and browser tests remain part of `npm run check`.

### Intentional validation changes

An oversized bounded array now returns a collection-size error without enumerating invalid elements. This applies, for example, to Worker profiles and incoming attachments. Invalid elements within the limit are still rejected. Unconstrained arrays do not acquire a limit from this patch.
