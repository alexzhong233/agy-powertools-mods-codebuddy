# agy-powertools-mods-codebuddy

An independent companion plugin that exposes the user's **local** `codebuddy` CLI to Antigravity 2.0 as MCP tools, with a local monthly credit tracker and an Aux-Pane workspace.

## Features

- **Local subagent MCP**: `codebuddy_list_models` (supports `forceCatalog`/`conversationId`/`includeCredits`), `codebuddy_ask`, `codebuddy_worker_run`, including parallel workers (`waitMs: 0` to start, `waitOnly: true` to poll).
- **Four permission tiers**: `read-only`, `workspace-write`, `workspace-exec`, `full-access`. `workspace-write` enforces a workspace boundary guard and disables shell tools.
- **Local credit tracking**: reads `~/.codebuddy` records in read-only mode and reports usage and reset day per calendar month.
- **Aux-Pane sidecar**: an independent workspace panel; Antigravity itself is untouched.
- **Zero dependencies**: installer and runtime use only Node.js built-in modules.

## Requirements

Node.js **>= 22.13**. On Windows this can come from `node` on PATH or from `%APPDATA%\Antigravity\bin\agy-node.cmd`.

## Install

The plugin is copied to `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/`, and only `plugins["agy-powertools-mods-codebuddy"] = { "enabled": true }` is written into `~/.gemini/config/config.json`.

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

This writes `dist/agy-powertools-mods-codebuddy-v<version>.bundle.gz`, its `.sha256`, and a `.zip` (via PowerShell `Compress-Archive` or `zip` when available), then prints a JSON summary. Required files and a zero-symlink bundle are validated first.

## Security and privacy disclosure

- **Read-only `~/.codebuddy`**: only `settings.json`, `local_storage/*.info` and `projects/*.jsonl` are read for model and credit information; that directory is never written.
- **Local `codebuddy` CLI only**: every subagent action goes through the CLI the user installed. This plugin makes no remote model calls and does not upload those files.
- **Zero Antigravity credential access**: no OAuth token or Antigravity credential is read, transmitted, or stored.
- **Zero app.asar / Powertools writes**: Antigravity and Powertools installation files are never modified.
- **Scoped state**: plugin state lives only in `plugin_data/agy-powertools-mods-codebuddy`; it survives uninstall unless explicitly purged.
- **Install write scope**: only `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/` and one entry in `~/.gemini/config/config.json`. Symlinked paths are rejected and the source directory is never mutated.
- **No dependencies, no hardcoded personal paths**: no user-specific absolute paths appear in the scripts.

## License

MIT. See [LICENSE](LICENSE).
