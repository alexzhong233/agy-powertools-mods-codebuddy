import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCodebuddyService } from '../lib/codebuddy-service.mjs';
import { PERMISSIONS, PLUGIN_ID, resolveDataDir } from '../lib/settings.mjs';

export const SERVER_INFO = Object.freeze({
  name: PLUGIN_ID,
  version: '0.1.0'
});

const DEFAULT_WAIT_MS = 120_000;
const MIN_WAIT_MS = 50;
const MAX_WAIT_MS = 150_000;
const WAIT_POLL_MS = 100;
const PROTOCOL_VERSION = '2024-11-05';
const ACTIVE_STATUSES = new Set([
  'running',
  'starting',
  'queued',
  'pending',
  'thinking',
  'working',
  'busy'
]);

function isActiveStatus(status) {
  return ACTIVE_STATUSES.has(String(status || '').toLowerCase());
}

const COMMON_PROPERTIES = {
  model: { type: 'string', description: 'CodeBuddy model slug. Omit for the configured default.' },
  effort: { type: 'string', description: 'Reasoning effort: minimal, low, medium, high, xhigh, or max.' },
  permission: {
    type: 'string',
    enum: [...PERMISSIONS],
    description: 'Requested permission tier, capped by the plugin settings ceiling.'
  },
  cwd: { type: 'string', description: 'Workspace directory for the run.' },
  conversationId: { type: 'string', description: 'Logical conversation id used to group sessions.' },
  sessionId: { type: 'string', description: 'Existing plugin session id to resume.' },
  systemPrompt: { type: 'string', description: 'Extra system prompt appended to the CodeBuddy CLI.' },
  maxSteps: { type: 'integer', minimum: 1, description: 'Maximum agent turns.' },
  disableAllTools: { type: 'boolean', description: 'Disable every CodeBuddy tool for a pure text answer.' },
  ephemeral: { type: 'boolean', description: 'Do not persist prompt, steps, or answer text.' },
  timeoutMs: { type: 'integer', minimum: 1, description: 'Hard timeout for the CLI process.' },
  idleTimeoutMs: { type: 'integer', minimum: 1, description: 'Abort after this much CLI inactivity.' },
  proxyUrl: { type: 'string', description: 'Proxy URL override for the CLI child process.' },
  proxyBypass: { type: 'string', description: 'NO_PROXY bypass list for the CLI child process.' }
};

function toolDefinitions() {
  return [
    {
      name: 'codebuddy_list_models',
      description: 'List detected local CodeBuddy CLI availability, model catalog, default model/effort, active/recent worker sessions, and optional local credit usage.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          forceCatalog: {
            type: 'boolean',
            description: 'Optional flag to bypass the cache and force-refresh local CodeBuddy CLI detection and model catalog.'
          },
          force: {
            type: 'boolean',
            description: 'Alias for forceCatalog to bypass the model cache and re-detect.'
          },
          conversationId: {
            type: 'string',
            description: 'Optional Antigravity conversation ID to filter activeWorkers and recentWorkers.'
          },
          includeCredits: {
            type: 'boolean',
            description: 'Optional flag to include local monthly CodeBuddy credit usage telemetry.'
          }
        }
      }
    },
    {
      name: 'codebuddy_ask',
      description: 'Run a one-shot CodeBuddy prompt and wait for the final answer.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: 'Prompt to send to CodeBuddy.' },
          ...COMMON_PROPERTIES
        },
        required: ['prompt']
      }
    },
    {
      name: 'codebuddy_worker_run',
      description: 'Start a background CodeBuddy worker, or wait on an existing worker session.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: 'Prompt to send to CodeBuddy.' },
          ...COMMON_PROPERTIES,
          waitMs: {
            type: 'integer',
            minimum: 0,
            maximum: MAX_WAIT_MS,
            default: DEFAULT_WAIT_MS,
            description: 'How long to wait for completion (default 120000, clamped 50..150000). Use 0 to return immediately.'
          },
          async: { type: 'boolean', description: 'Return immediately with stillRunning=true.' },
          waitOnly: {
            type: 'boolean',
            description: 'Do not start a new run; only wait on the session named by sessionId/runIds.'
          },
          runId: { type: 'string', description: 'Single worker run id to wait on.' },
          runIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Worker run ids to wait on when waitOnly is true.'
          }
        }
      }
    }
  ];
}

const toolList = toolDefinitions();
for (const tool of toolList) {
  Object.defineProperty(toolList, tool.name, {
    value: tool,
    enumerable: false,
    configurable: false,
    writable: false
  });
}
export const TOOLS = Object.freeze(toolList);

function codedError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resultResponse(id, result) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, result };
}

function errorResponse(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error };
}

function toolResult(payload, isError = false) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null, null, 2);
  const result = { content: [{ type: 'text', text }] };
  if (isPlainObject(payload)) result.structuredContent = payload;
  if (isError) result.isError = true;
  return result;
}

function clampWaitMs(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_WAIT_MS;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_WAIT_MS;
  return Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, Math.floor(n)));
}


function delay(ms) {
  return new Promise(resolvePromise => {
    setTimeout(resolvePromise, ms);
  });
}

function toWorkerPayload(session, extra = {}) {
  const value = session || {};
  const running = isActiveStatus(value.status);
  return {
    id: value.id || value.sessionId || '',
    sessionId: value.id || value.sessionId || '',
    runId: value.id || value.sessionId || '',
    conversationId: value.conversationId || '',
    status: value.status || 'unknown',
    stillRunning: running,
    codebuddySessionId: value.codebuddySessionId || '',
    text: value.text || '',
    steps: Array.isArray(value.steps) ? value.steps : [],
    usage: value.usage || null,
    model: value.resolvedModel || value.model || '',
    permission: value.permission || '',
    resumeCommand: value.resumeCommand || '',
    touchedFiles: Array.isArray(value.touchedFiles) ? value.touchedFiles : [],
    totalAdded: Number(value.totalAdded) || 0,
    totalRemoved: Number(value.totalRemoved) || 0,
    error: value.error || '',
    errorCode: value.errorCode || '',
    createdAt: value.createdAt || '',
    finishedAt: value.finishedAt || '',
    ...extra
  };
}

function readSession(service, id) {
  if (service?.sessions && typeof service.sessions.getSession === 'function') {
    return service.sessions.getSession(id);
  }
  if (typeof service?.getSession === 'function') return service.getSession(id);
  return null;
}

async function waitForSession(service, id, waitMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const session = readSession(service, id);
    if (!session) {
      throw codedError('session-not-found', `Session not found: ${id}`, { sessionId: id });
    }
    if (!isActiveStatus(session.status)) return session;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return session;
    await delay(Math.min(WAIT_POLL_MS, remaining));
  }
}

function resolveRunIds(input) {
  const ids = [];
  const push = value => {
    if (typeof value !== 'string') return;
    const id = value.trim();
    if (id && !ids.includes(id)) ids.push(id);
  };
  if (Array.isArray(input.runIds)) {
    for (const value of input.runIds) push(value);
  }
  push(input.runId);
  push(input.sessionId);
  return ids;
}

function runSnapshot(service, id) {
  const session = readSession(service, id);
  if (!session) {
    return {
      sessionId: id,
      runId: id,
      status: 'missing',
      stillRunning: false,
      error: `Session not found: ${id}`
    };
  }
  return toWorkerPayload(session);
}

async function waitForRuns(service, ids, waitMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const runs = ids.map(id => runSnapshot(service, id));
    if (!runs.some(run => run.stillRunning)) return runs;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return runs;
    await delay(Math.min(WAIT_POLL_MS, remaining));
  }
}

/**
 * Build a JSON-RPC 2.0 MCP server for CodeBuddy. The returned value is
 * callable (message -> Promise<response|null>) and also exposes handleMessage,
 * handleLine, tools and service.
 */
export function createCodebuddyMcpServer({
  service,
  dataDir,
  home,
  env = process.env,
  bridge
} = {}) {
  const svc = service || createCodebuddyService({
    dataDir: dataDir || resolveDataDir(env, home),
    home,
    env,
    bridge
  });

  async function listModels(args) {
    const force = Boolean(args?.force || args?.forceCatalog);
    const catalog = await svc.getCatalog({ force });
    const conversationId = typeof args?.conversationId === 'string' && args.conversationId.trim()
      ? args.conversationId.trim()
      : undefined;
    const allSessions = typeof svc.sessions?.listSessions === 'function'
      ? svc.sessions.listSessions({ ...(conversationId ? { conversationId } : {}), limit: 20 })
      : [];
    const list = Array.isArray(allSessions) ? allSessions : [];
    const activeWorkers = list.filter(s => isActiveStatus(s?.status)).map(s => runSnapshot(svc, s.id || s.sessionId));
    const recentWorkers = list.filter(s => !isActiveStatus(s?.status)).map(s => toWorkerPayload(s, { stillRunning: false }));
    const out = {
      ...catalog,
      activeWorkers,
      recentWorkers
    };
    if (args?.includeCredits === true && typeof svc.getCredits === 'function') {
      out.credits = await svc.getCredits({ force });
    }
    return out;
  }

  async function ask(args) {
    const input = isPlainObject(args) ? args : {};
    if (!isPlainObject(args) || typeof input.prompt !== 'string' || !input.prompt.trim()) {
      throw codedError('prompt-required', 'A non-empty prompt is required');
    }
    return svc.ask(input);
  }

  async function workerRun(args) {
    const input = isPlainObject(args) ? { ...args } : {};
    const waitOnly = input.waitOnly === true;
    const asyncMode = input.async === true || input.waitMs === 0 || input.waitMs === '0';
    const runIds = resolveRunIds(input);
    const batch = Array.isArray(input.runIds) && input.runIds.length > 0;

    if (waitOnly) {
      if (runIds.length === 0) {
        throw codedError('missing-session-id', 'sessionId or runIds is required when waitOnly is true');
      }
      if (batch) {
        const runs = asyncMode
          ? runIds.map(id => runSnapshot(svc, id))
          : await waitForRuns(svc, runIds, clampWaitMs(input.waitMs));
        return {
          runs,
          sessions: runs,
          stillRunning: runs.some(run => run.stillRunning)
        };
      }
      const sessionId = runIds[0];
      const existing = readSession(svc, sessionId);
      if (!existing) {
        throw codedError('session-not-found', `Session not found: ${sessionId}`, { sessionId });
      }
      if (asyncMode) {
        return toWorkerPayload(existing, {
          stillRunning: isActiveStatus(existing.status)
        });
      }
      const waited = await waitForSession(svc, sessionId, clampWaitMs(input.waitMs));
      return toWorkerPayload(waited);
    }

    if (!isPlainObject(args) || typeof input.prompt !== 'string' || !input.prompt.trim()) {
      throw codedError('prompt-required', 'A non-empty prompt is required');
    }

    if (asyncMode) {
      const started = await svc.startWorker(input);
      return toWorkerPayload(started, { stillRunning: true });
    }

    const started = await svc.startWorker(input);
    const startedId = started?.id || started?.sessionId || started?.runId;
    if (!startedId) {
      throw codedError('worker-start-failed', 'Worker did not return a session id');
    }
    const waited = await waitForSession(svc, startedId, clampWaitMs(input.waitMs));
    return toWorkerPayload(waited);
  }

  const toolHandlers = Object.freeze({
    codebuddy_list_models: listModels,
    codebuddy_ask: ask,
    codebuddy_worker_run: workerRun
  });

  async function handleToolCall(params) {
    const name = typeof params?.name === 'string' ? params.name : '';
    if (!name || !hasOwn(toolHandlers, name)) {
      return { unknownTool: true, name };
    }
    const args = isPlainObject(params?.arguments) ? params.arguments : {};
    try {
      const payload = await toolHandlers[name](args);
      return { content: toolResult(payload) };
    } catch (err) {
      const message = typeof err?.message === 'string' && err.message ? err.message : String(err);
      return {
        content: toolResult(
          {
            error: message,
            ...(typeof err?.code === 'string' && err.code ? { code: err.code } : {})
          },
          true
        )
      };
    }
  }

  async function handleMessage(message) {
    if (Array.isArray(message)) {
      if (message.length === 0) return errorResponse(null, -32600, 'Invalid Request');
      const responses = [];
      for (const item of message) {
        const response = await handleMessage(item);
        if (response) responses.push(response);
      }
      return responses.length > 0 ? responses : null;
    }

    if (!isPlainObject(message)) {
      return errorResponse(null, -32600, 'Invalid Request');
    }

    const hasId = hasOwn(message, 'id');
    const id = hasId ? message.id : null;
    const method = typeof message.method === 'string' ? message.method : '';

    if (message.jsonrpc !== '2.0' || !method) {
      return hasId ? errorResponse(id, -32600, 'Invalid Request') : null;
    }

    // Notifications never receive a response.
    if (!hasId) {
      return null;
    }

    try {
      if (method === 'initialize') {
        return resultResponse(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { ...SERVER_INFO }
        });
      }

      if (method === 'ping') {
        return resultResponse(id, {});
      }

      if (method === 'tools/list') {
        return resultResponse(id, { tools: TOOLS.map(tool => ({ ...tool })) });
      }

      if (method === 'tools/call') {
        const outcome = await handleToolCall(message.params);
        if (outcome.unknownTool) {
          return errorResponse(id, -32602, `Unknown tool: ${outcome.name || '(missing)'}`);
        }
        return resultResponse(id, outcome.content);
      }

      return errorResponse(id, -32601, `Method not found: ${method}`);
    } catch (err) {
      const data = err?.code !== undefined ? { code: err.code } : undefined;
      return errorResponse(id, -32603, err?.message || 'Internal error', data);
    }
  }

  async function handleLine(line) {
    const text = typeof line === 'string' ? line.trim() : '';
    if (!text) return null;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return errorResponse(null, -32700, 'Parse error');
    }
    return handleMessage(message);
  }

  let closed = false;
  function close() {
    closed = true;
  }

  const server = message => {
    if (closed) return Promise.resolve(null);
    return handleMessage(message);
  };

  Object.assign(server, {
    service: svc,
    serverInfo: SERVER_INFO,
    tools: TOOLS,
    handlers: toolHandlers,
    handleMessage,
    handleRequest: handleMessage,
    handleLine,
    close
  });
  Object.defineProperty(server, 'closed', {
    enumerable: true,
    configurable: true,
    get: () => closed
  });

  return server;
}

const ENTRY_URL = fileURLToPath(import.meta.url);

function samePath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

export const isMainModule = Boolean(process.argv[1]) && samePath(resolve(process.argv[1]), ENTRY_URL);

/** Run the newline-delimited JSON-RPC loop over stdio. */
export async function main({
  input = process.stdin,
  output = process.stdout,
  service,
  dataDir,
  home,
  env,
  bridge
} = {}) {
  const server = createCodebuddyMcpServer({ service, dataDir, home, env, bridge });
  const rl = createInterface({ input, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      if (!line || !line.trim()) continue;
      let response;
      try {
        response = await server.handleLine(line);
      } catch (err) {
        response = errorResponse(null, -32603, err?.message || 'Internal error');
      }
      if (response) {
        output.write(`${JSON.stringify(response)}\n`);
      }
    }
  } finally {
    rl.close();
    server.close();
  }
}

if (isMainModule) {
  main().catch(err => {
    try {
      process.stderr.write(`codebuddy-mcp: ${err?.stack || err}\n`);
    } catch {
      // stderr may be unavailable.
    }
    process.exitCode = 1;
  });
}
