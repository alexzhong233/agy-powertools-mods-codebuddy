# agy-powertools-mods-codebuddy

独立的 CodeBuddy 子智能体伴生插件：将本机 `codebuddy` CLI 作为 MCP 工具接入 Antigravity 2.0，并提供本地月度积分统计与右侧辅助面板（Aux-Pane）。

## 功能

- **本地子智能体 MCP**：`codebuddy_list_models`（支持 `forceCatalog`/`conversationId`/`includeCredits`）、`codebuddy_ask`、`codebuddy_worker_run`，支持并行 worker（`waitMs: 0` 启动 + `waitOnly: true` 轮询）。
- **四档权限**：`read-only`、`workspace-write`、`workspace-exec`、`full-access`；`workspace-write` 带工作区越界守护，且禁用 Shell 工具。
- **本地积分统计**：只读解析 `~/.codebuddy` 的本地记录，按自然月展示用量与重置日。
- **Aux-Pane 面板**：独立的 Sidecar 工作区，不改动 Antigravity 本体。
- **零依赖**：安装器与运行时仅使用 Node.js 内置模块。

## 环境要求

Node.js **>= 22.13**。Windows 上可来自 PATH 中的 `node`，或 `%APPDATA%\Antigravity\bin\agy-node.cmd`。

## 安装

插件安装到 `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/`，并在 `~/.gemini/config/config.json` 中仅写入 `plugins["agy-powertools-mods-codebuddy"] = { "enabled": true }`。

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

脚本兼容 ConstrainedLanguage：只使用基础 cmdlet，会依次检查 PATH 和 `%APPDATA%\Antigravity\bin\agy-node.cmd` 的 Node 版本。若 `agy-node.cmd` 路径含非 ASCII 字符或不可用，安装器会把**已安装副本**的 `sidecars/codebuddy/sidecar.json` 的 `command` 改为当前验证过的 Node 可执行文件；源目录永不改动。

### macOS / Linux (POSIX sh)

```sh
sh ./install.sh
```

脚本使用 LF 行尾，仅依赖 POSIX `sh`。

### 直接用 Node

```sh
node scripts/install.mjs --home /path/to/home --json
```

通用参数：`--home PATH`（默认当前用户 home）、`--json`（机器可读输出）、`--help`。

## 卸载

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
# 同时删除插件状态目录：
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -PurgeData
```

```sh
sh ./uninstall.sh
sh ./uninstall.sh --purge-data
```

```sh
node scripts/uninstall.mjs --purge-data --json
```

卸载会移除插件目录并删除 config.json 中对应的 `plugins` 条目。**只有**显式传入 `--purge-data`／`-PurgeData` 时才会删除 `plugin_data/agy-powertools-mods-codebuddy`。

## 构建发布包

```sh
node scripts/build-release.mjs
```

输出 `dist/agy-powertools-mods-codebuddy-v<version>.bundle.gz`、对应的 `.sha256` 以及可用的 `.zip`（通过 PowerShell `Compress-Archive` 或 `zip`），并打印 JSON 摘要。构建前会校验必需文件存在且包内无符号链接。

## 安全与隐私声明

- **只读 `~/.codebuddy`**：仅读取 `settings.json`、`local_storage/*.info` 和 `projects/*.jsonl` 用于模型与积分统计，从不写入该目录。
- **只调用本机 `codebuddy` CLI**：所有子智能体能力都通过用户自己安装的本地 CLI 完成，本插件不内置远端模型调用，也不上传上述文件内容。
- **零 Antigravity 凭据访问**：不读取、不传输、不存储 OAuth token 或任何 Antigravity 凭据。
- **零 app.asar / Powertools 写入**：不修改 Antigravity 或 Powertools 的安装文件。
- **状态隔离**：自身状态仅存放于 `plugin_data/agy-powertools-mods-codebuddy`；卸载默认保留，显式 purge 才删除。
- **安装写入范围**：仅 `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/` 与 `~/.gemini/config/config.json` 中的单个条目；拒绝符号链接路径，且不会改写源目录。
- **无依赖、无硬编码个人路径**：脚本不含任何用户专属绝对路径。

## 许可证

MIT。详见 [LICENSE](LICENSE)。
