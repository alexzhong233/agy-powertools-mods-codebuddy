# agy-powertools-mods-codebuddy

独立的 CodeBuddy 伴生插件（v0.2.3）：通过 Companion Subagent Adapter Protocol v1（`subagent-adapter.json` + `adapter.mjs`）把本机 `codebuddy` CLI 接入 Powertools 原生子智能体面板与官方 MCP，并保留 Aux-Pane Sidecar 提供本地月度积分统计、CLI 状态与设置面板。

## 功能

- **原生子智能体后端**：以 `subagent-adapter.json`（schemaVersion 1）注册，由 `adapter.mjs` 承接 Powertools 原生子智能体面板与官方 MCP 端点（`mod:codebuddy::default` / `mod:codebuddy::<model>`）；支持流式输出、会话恢复与 effort 档位。
- **四档权限**：`read-only`（只读白名单）、`workspace-write`（工作区越界守护 + 禁用 Shell）、`workspace-exec`（`--permission-mode auto` 自动风控审核 + 工作区写路径越界守护）、`full-access`（`bypassPermissions`，保留 HIGH/CRITICAL 硬拦截）。
- **零重复 UI / MCP**：已移除独立 MCP（`mcp_config.json` / `codebuddy-mcp`）以及与 Powertools 重复的工作线程卡片和模型/强度/权限/启用开关设置，避免双处配置冲突。
- **Aux-Pane Sidecar**：仅保留月度本地积分统计、CLI 与模型目录检测、月度额度/重置日设置，以及手动检查 GitHub Release 更新按钮。
- **零依赖**：安装器与运行时仅使用 Node.js 内置模块。

## 在 Powertools 中启用

安装后需显式开启信任开关，Powertools 才会加载 `subagent-adapter.json` 并执行 `adapter.mjs`：

设置 -> 高级功能 -> 插件的插件 -> 开启「启用为子智能体后端」。

开启后，可在原生子智能体面板选择 CodeBuddy CLI，或通过官方 MCP 工具 `mod:codebuddy::default`（默认模型）/ `mod:codebuddy::<model>`（指定模型）调用。开关未开启时 `adapter.mjs` 不会执行，本机 CLI 也不会被调用。

## 环境要求

Node.js **>= 22.13**。Windows 上可来自 PATH 中的 `node`，或 `%APPDATA%\Antigravity\bin\agy-node.cmd`。

## 安装

插件安装到 `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/`，并在 `~/.gemini/config/config.json` 中仅写入 `plugins["agy-powertools-mods-codebuddy"] = { "enabled": true }`。安装会复制 `subagent-adapter.json`、`adapter.mjs` 与 Sidecar 等运行时文件。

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

输出 `dist/agy-powertools-mods-codebuddy-v<version>.bundle.gz`、对应的 `.sha256` 以及可用的 `.zip`（通过 PowerShell `Compress-Archive` 或 `zip`），并打印 JSON 摘要。构建前会校验必需文件存在（含 `subagent-adapter.json` 与 `adapter.mjs`）且包内无符号链接。

## 安全与隐私声明

- **显式信任后才执行 `adapter.mjs`**：只有用户在 Powertools 中开启「启用为子智能体后端」信任开关后，才会加载 `subagent-adapter.json` 并执行 `adapter.mjs`；未开启时不执行本机 CLI。
- **更新检查仅在手动点击时触发**：仅在 Aux-Pane 点击「检查更新」时向 `api.github.com/repos/alexzhong233/agy-powertools-mods-codebuddy/releases/latest` 发起只读 GET 请求；不会在后台轮询，也绝不自动下载或执行远端代码。
- **只读 `~/.codebuddy`**：仅读取 `settings.json`、`local_storage/*.info` 和 `projects/*.jsonl` 用于模型与积分统计，从不写入该目录。
- **只调用本机 `codebuddy` CLI**：所有子智能体能力都通过用户自己安装的本地 CLI 完成，本插件不内置远端模型调用，也不上传上述文件内容。
- **零 Antigravity 凭据访问**：不读取、不传输、不存储 OAuth token 或任何 Antigravity 凭据。
- **零 app.asar / Powertools 写入**：不修改 Antigravity 或 Powertools 的安装文件。
- **状态隔离**：自身状态仅存放于 `plugin_data/agy-powertools-mods-codebuddy`；卸载默认保留，显式 purge 才删除。
- **安装写入范围**：仅 `~/.gemini/config/plugins/agy-powertools-mods-codebuddy/` 与 `~/.gemini/config/config.json` 中的单个条目；拒绝符号链接路径，且不会改写源目录。
- **零依赖、零硬编码个人路径**：脚本不含任何用户专属绝对路径。

## 许可证

MIT。详见 [LICENSE](LICENSE)。
