# agy-powertools-mods-codebuddy

An independent CodeBuddy companion mod (v0.2.3): it bridges the user's **local** `codebuddy` CLI into Powertools' native Subagents panel and official MCP through the Companion Subagent Adapter Protocol v1 (`subagent-adapter.json` + `adapter.mjs`), and keeps an Aux-Pane Sidecar for local monthly credit tracking, CLI status, and settings.

## Features

- **Native subagent backend**: registered via `subagent-adapter.json` (schemaVersion 1) and served by `adapter.mjs`, exposed in Powertools' native Subagents panel and official MCP endpoints (`mod:codebuddy::default` / `mod:codebuddy::<model>`); supports streaming, session resume, and effort levels.
- **Four permission tiers**: `read-only` (read-only allowlist), `workspace-write` (workspace boundary guard, shell tools disabled), `workspace-exec` (`--permission-mode auto` security reviewer + workspace write-path boundary guard), and `full-access` (`bypassPermissions` while keeping CodeBuddy's HIGH/CRITICAL guard).
- **Zero duplicate UI / MCP**: the former standalone MCP (`mcp_config.json` / `codebuddy-mcp`) as well as duplicate worker cards and model/effort/permission/enable toggles already handled by Powertools have been removed.
- **Aux-Pane sidecar**: focused strictly on monthly local credit tracking, CLI/catalog status, monthly credit limit & reset day settings, and a manual GitHub Release update check.
- **Zero dependencies**: installer and runtime use only Node.js built-in modules.

## Enable in Powertools

After installation, turn on the explicit trust switch before Powertools loads `subagent-adapter.json` and runs `adapter.mjs`:

Settings -> Advanced -> Companion Mods -> Enable as subagent backend.

Once enabled, pick CodeBuddy CLI in the native Subagents panel, or call it through the official MCP tools `mod:codebuddy::default` (default model) / `mod:codebuddy::<model>` (specific model). While the switch is off, `adapter.mjs` is not executed and the local CLI is not invoked.

## Requirements

Node.js **>= 22.13**. On Windows this can come from `node` on PATH or from `%APPDATA%\Antigravity\bin\agy-node.cmd`.

## Install

The plugin is copied to `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/`, and only `plugins["agy-powertools-mods-codebuddy"] = { "enabled": true }` is written into `~/.gemini/config/config.json`. Installation copies runtime files including `subagent-adapter.json`, `adapter.mjs`, and the Sidecar.

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

The wrapper is ConstrainedLanguage-safe: it uses only basic cmdlets and checks `node` on PATH first, then `%APPDATA%\Antigravity\bin\agy-node.cmd`. If that `agy-node.cmd` path contains non-ASCII characters or is broken, the installer patches the **installed copy** of `sidecars/codebuddy/sidecar.json` to use the verified local Node executable. The source directory is never modified.

### macOS / Linux (POSIX sh)

```sh
sh ./install.sh
```

The wrappers use LF line endings and depend only on POSIX `sh`.

### Node directly

```sh
node scripts/install.mjs --home /path/to/home --json
```

Common flags: `--home PATH` (defaults to the current user's home), `--json` (machine-readable output), `--help`.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
# Also delete the plugin state directory:
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -PurgeData
```

```sh
sh ./uninstall.sh
sh ./uninstall.sh --purge-data
```

```sh
node scripts/uninstall.mjs --purge-data --json
```

Uninstall removes the plugin directory and its config entry. `plugin_data/agy-powertools-mods-codebuddy` is deleted **only** when `--purge-data` / `-PurgeData` is passed explicitly.

## Build a release

```sh
node scripts/build-release.mjs
```

This writes `dist/agy-powertools-mods-codebuddy-v<version>.bundle.gz`, its `.sha256`, and a `.zip` (via PowerShell `Compress-Archive` or `zip` when available), then prints a JSON summary. Required files (including `subagent-adapter.json` and `adapter.mjs`) and a zero-symlink bundle are validated first.

## Security and privacy disclosure

- **`adapter.mjs` runs only after explicit trust opt-in**: Powertools loads `subagent-adapter.json` and executes `adapter.mjs` only after the user enables "Enable as subagent backend"; while off, the local CLI is not invoked.
- **Manual-only update check**: clicking "Check updates" in the Aux-Pane performs a read-only GET request to `api.github.com/repos/alexzhong233/agy-powertools-mods-codebuddy/releases/latest`; no background polling occurs, and remote code is never downloaded or executed.
- **Read-only `~/.codebuddy`**: only `settings.json`, `local_storage/*.info` and `projects/*.jsonl` are read for model and credit information; that directory is never written.
- **Local `codebuddy` CLI only**: every subagent action goes through the CLI the user installed. This plugin makes no remote model calls and does not upload those files.
- **Zero Antigravity credential access**: no OAuth token or Antigravity credential is read, transmitted, or stored.
- **Zero app.asar / Powertools writes**: Antigravity and Powertools installation files are never modified.
- **Scoped state**: plugin state lives only in `plugin_data/agy-powertools-mods-codebuddy`; it survives uninstall unless explicitly purged.
- **Install write scope**: only `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/` and one entry in `~/.gemini/config/config.json`. Symlinked paths are rejected and the source directory is never mutated.
- **No dependencies, no hardcoded personal paths**: no user-specific absolute paths appear in the scripts.

## License

MIT. See [LICENSE](LICENSE).
