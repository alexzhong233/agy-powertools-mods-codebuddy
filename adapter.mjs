import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  detectCodebuddyBinary,
  listCodebuddyModels,
  readCodebuddyLocalStorageMetadata,
  runCodebuddyExec
} from './lib/codebuddy-bridge.mjs';
import { createSettingsStore, resolveDataDir } from './lib/settings.mjs';

const PROBE_DETECT_TIMEOUT_MS = 1_500;
const PROBE_HELP_TIMEOUT_MS = 2_200;
const RUN_DETECT_TIMEOUT_MS = 3_000;
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const MAX_TOOL_OUTPUT_CHARS = 4_000;
const MAX_ERROR_MESSAGE_CHARS = 4_000;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu;
const PROXY_CREDENTIALS_RE = /((?:https?|socks5h?):\/\/)[^/?#\s]*@/gi;
const ALLOWED_PHASES = new Set(['starting', 'thinking', 'tool', 'answering', 'finishing']);

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

function toCount(value) {
  const count = Math.floor(Number(value));
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function toContextWindow(value) {
  const window = Math.floor(Number(value));
  return Number.isFinite(window) && window >= 1_024 ? window : 0;
}

function cleanLabel(value, maxLength = MAX_ERROR_MESSAGE_CHARS) {
  return String(value ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function redactSecrets(value) {
  return String(value ?? '').replace(PROXY_CREDENTIALS_RE, '$1***@');
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function abortError(reason) {
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const error = new Error(reason instanceof Error ? reason.message : cleanString(reason, 'Operation aborted'));
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

function writeJsonLine(stream, value) {
  if (!stream || typeof stream.write !== 'function') return false;
  try {
    stream.write(`${JSON.stringify(value)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

function isContextObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return [
    'env',
    'home',
    'stdout',
    'stderr',
    'emit',
    'onEvent',
    'signal',
    'request',
    'action',
    'protocolVersion',
    'adapterId',
    'modId'
  ]
    .some(key => Object.hasOwn(value, key));
}

function toProbeContext(arg = {}, extra = {}) {
  const extraContext = extra && typeof extra === 'object' && !Array.isArray(extra)
    ? extra
    : (typeof extra === 'string' ? { home: extra } : {});

  if (isContextObject(arg)) return { ...arg, ...extraContext };
  if (arg && typeof arg === 'object' && !Array.isArray(arg)) {
    if (Object.keys(arg).length > 0) return { env: arg, ...extraContext };
    return { env: process.env, ...extraContext };
  }
  return { env: process.env, ...extraContext };
}

function toExecArgs(request = {}, context = {}) {
  const baseContext = context && typeof context === 'object' && !Array.isArray(context) ? { ...context } : {};
  if (
    request
    && typeof request === 'object'
    && !Array.isArray(request)
    && request.request
    && typeof request.request === 'object'
    && !Object.hasOwn(request, 'prompt')
  ) {
    return {
      request: request.request,
      context: { ...request, ...baseContext }
    };
  }
  const combinedContext = request
    && typeof request === 'object'
    && !Array.isArray(request)
    && ['env', 'home', 'stdout', 'stderr', 'emit', 'onEvent', 'signal', 'bindSignals']
      .some(key => Object.hasOwn(request, key));
  return {
    request: request && typeof request === 'object' && !Array.isArray(request) ? request : {},
    context: combinedContext ? { ...request, ...baseContext } : baseContext
  };
}

function normalizeUsage(raw) {
  const inputTokens = Math.max(0, Math.floor(Number(raw?.inputTokens ?? raw?.input_tokens ?? 0) || 0));
  const cachedInputTokens = Math.max(
    0,
    Math.floor(Number(raw?.cachedInputTokens ?? raw?.cached_input_tokens ?? 0) || 0)
  );
  const outputTokens = Math.max(0, Math.floor(Number(raw?.outputTokens ?? raw?.output_tokens ?? 0) || 0));
  const explicitTotal = Math.max(0, Math.floor(Number(raw?.totalTokens ?? raw?.total_tokens ?? 0) || 0));
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens: explicitTotal || inputTokens + outputTokens
  };
}

function normalizeContextUsage(payload) {
  const rawUsage = normalizeUsage(payload?.usage);
  const contextInput = toCount(payload?.lastInputTokens)
    || toCount(payload?.codebuddyContextWindow?.usedTokens);
  if (contextInput <= 0) return rawUsage;

  const rawCached = toCount(payload?.lastCachedTokens)
    || toCount(payload?.codebuddyContextWindow?.cachedTokens);
  const cachedInputTokens = Math.min(contextInput, rawCached);
  const outputTokens = rawUsage.outputTokens;
  return {
    inputTokens: contextInput,
    outputTokens,
    cachedInputTokens,
    totalTokens: contextInput + outputTokens
  };
}

function resolveLocalContextWindow(metaByModel, ...modelCandidates) {
  if (!(metaByModel instanceof Map) || metaByModel.size === 0) return 0;
  for (const candidate of modelCandidates) {
    const slug = cleanString(candidate);
    if (!slug || slug === 'default') continue;
    const direct = metaByModel.get(slug);
    const directWindow = toContextWindow(direct?.contextWindow);
    if (directWindow) return directWindow;

    const lower = slug.toLowerCase();
    for (const [key, entry] of metaByModel.entries()) {
      if (String(key).toLowerCase() === lower) {
        const matchedWindow = toContextWindow(entry?.contextWindow);
        if (matchedWindow) return matchedWindow;
      }
    }
  }
  for (const entry of metaByModel.values()) {
    if (entry?.isDefault) {
      const defWindow = toContextWindow(entry.contextWindow);
      if (defWindow) return defWindow;
    }
  }
  return 0;
}

function appendDelta(previous, next) {
  const before = typeof previous === 'string' ? previous : '';
  const after = typeof next === 'string' ? next : '';
  if (!after || after === before) return { delta: '', next: before };
  if (after.startsWith(before)) return { delta: after.slice(before.length), next: after };
  if (after.length > before.length) return { delta: after, next: after };
  return { delta: '', next: before };
}

function contextWindowFrom(payload) {
  return toContextWindow(payload?.contextWindow)
    || toContextWindow(payload?.codebuddyContextWindow?.maxTokens);
}

function mapPhase(value) {
  const phase = cleanString(value);
  if (ALLOWED_PHASES.has(phase)) return phase;
  if (phase === 'completed') return 'finishing';
  return '';
}

export function createEventTranslator({ emit, ephemeral = false, resolveContextWindow } = {}) {
  let initialized = false;
  let terminal = false;
  let lastPhase = '';
  let lastUsageKey = '';
  let activeModel = '';
  const stepStates = new Map();
  const toolStates = new Map();
  const idOwners = new Map();

  const safeEmit = event => {
    if (terminal) return;
    try {
      emit(event);
    } catch {
      // A closed stdout must never break the adapter lifecycle.
    }
  };

  const finishWith = event => {
    if (terminal) return;
    terminal = true;
    try {
      emit(event);
    } catch {
      // Ignore a broken stdout during terminal events.
    }
  };

  const emitInit = ({ sessionId, model, contextWindow }) => {
    if (initialized) return;
    initialized = true;

    const resolvedModel = cleanString(model);
    if (resolvedModel) activeModel = resolvedModel;

    const event = { type: 'init' };
    if (!ephemeral) {
      const resolvedSessionId = cleanString(sessionId);
      if (resolvedSessionId) event.sessionId = resolvedSessionId;
    }
    if (resolvedModel) event.model = resolvedModel;
    const window = toContextWindow(contextWindow);
    if (window) event.contextWindow = window;
    safeEmit(event);
  };

  const emitTool = (stepKey, tool, callIndex) => {
    const rawId = cleanString(tool?.id);
    const toolKey = `${stepKey}\u0000${rawId || callIndex}`;
    let state = toolStates.get(toolKey);

    if (!state) {
      let id = rawId || `tool_${stepKey}_${callIndex}`;
      const owner = idOwners.get(id);
      if (owner && owner !== toolKey) {
        const base = `${stepKey}:${rawId || 'tool'}`;
        id = base;
        let suffix = 1;
        while (idOwners.has(id)) {
          id = `${base}_${suffix}`;
          suffix += 1;
        }
      }
      id = id.slice(0, 64);
      idOwners.set(id, toolKey);

      state = {
        id,
        name: cleanString(tool?.name, 'tool') || 'tool',
        path: cleanString(tool?.path),
        ended: false
      };
      toolStates.set(toolKey, state);

      const start = { type: 'tool_start', id, name: state.name };
      if (state.path) start.path = state.path;
      safeEmit(start);
    }

    const status = cleanString(tool?.status);
    if (status && status !== 'running' && !state.ended) {
      state.ended = true;
      const ok = status === 'failed' ? false : tool?.ok !== false;
      const path = cleanString(tool?.path) || state.path;
      const added = toCount(tool?.added);
      const removed = toCount(tool?.removed);
      const output = typeof tool?.output === 'string'
        ? tool.output.slice(0, MAX_TOOL_OUTPUT_CHARS)
        : '';

      const end = { type: 'tool_end', id: state.id, ok };
      if (path) end.path = path;
      if (added) end.added = added;
      if (removed) end.removed = removed;
      if (output) end.output = output;
      safeEmit(end);
    }
  };

  const effectiveContextWindow = (payload, model) => {
    const runtimeWindow = contextWindowFrom(payload);
    if (runtimeWindow) return runtimeWindow;
    if (typeof resolveContextWindow === 'function') {
      return toContextWindow(resolveContextWindow(cleanString(model) || activeModel));
    }
    return 0;
  };

  const onUpdate = snapshot => {
    if (!snapshot || typeof snapshot !== 'object' || terminal) return;
    const steps = Array.isArray(snapshot.steps) ? snapshot.steps : [];
    const model = cleanString(snapshot.resolvedModel || snapshot.model);
    if (model) activeModel = model;

    const window = effectiveContextWindow(snapshot, model);
    if (!initialized) {
      emitInit({
        sessionId: snapshot.sessionId || snapshot.codebuddySessionId,
        model,
        contextWindow: window
      });
    }

    const phase = mapPhase(snapshot.phase);
    if (phase && phase !== lastPhase) {
      lastPhase = phase;
      safeEmit({ type: 'phase', phase });
    }

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index] && typeof steps[index] === 'object' ? steps[index] : {};
      const stepKey = String(step.index ?? index + 1);
      let state = stepStates.get(stepKey);
      if (!state) {
        state = { thinking: '', text: '' };
        stepStates.set(stepKey, state);
      }

      const thinking = appendDelta(state.thinking, step.thinking);
      state.thinking = thinking.next;
      if (thinking.delta) safeEmit({ type: 'thinking', text: thinking.delta });

      const toolCalls = Array.isArray(step.toolCalls) ? step.toolCalls : [];
      for (let callIndex = 0; callIndex < toolCalls.length; callIndex += 1) {
        emitTool(stepKey, toolCalls[callIndex], callIndex);
      }

      const text = appendDelta(state.text, step.text);
      state.text = text.next;
      if (text.delta) safeEmit({ type: 'delta', text: text.delta });
    }

    const usage = normalizeContextUsage(snapshot);
    if (usage.totalTokens > 0) {
      const usageKey = [
        usage.inputTokens,
        usage.outputTokens,
        usage.cachedInputTokens,
        usage.totalTokens,
        window
      ].join(':');
      if (usageKey !== lastUsageKey) {
        lastUsageKey = usageKey;
        const event = { type: 'usage', ...usage };
        if (window) event.contextWindow = window;
        safeEmit(event);
      }
    }
  };

  const done = result => {
    if (terminal) return;
    const model = cleanString(result?.resolvedModel) || activeModel;
    const window = effectiveContextWindow(result, model);
    if (!initialized) {
      emitInit({
        sessionId: result?.sessionId || result?.codebuddySessionId,
        model,
        contextWindow: window
      });
    }

    const event = { type: 'done' };
    if (typeof result?.text === 'string' && result.text) event.text = result.text;
    if (!ephemeral) {
      const sessionId = cleanString(result?.sessionId || result?.codebuddySessionId);
      if (sessionId) event.sessionId = sessionId;
      const resumeCommand = cleanString(result?.resumeCommand);
      if (resumeCommand) event.resumeCommand = resumeCommand;
    }
    if (model) event.model = model;

    const usage = normalizeContextUsage(result);
    if (usage.totalTokens > 0) event.usage = usage;
    if (window) event.contextWindow = window;
    finishWith(event);
  };

  const fail = error => {
    if (terminal) return;
    const rawCode = cleanString(error?.code, 'codebuddy-exec-failed') || 'codebuddy-exec-failed';
    const code = /^[a-z0-9_-]{1,48}$/i.test(rawCode) ? rawCode : 'codebuddy-exec-failed';
    const message = cleanLabel(redactSecrets(error?.message || error || 'CodeBuddy execution failed'))
      || 'CodeBuddy execution failed';
    finishWith({ type: 'error', code, message });
  };

  return {
    onUpdate,
    done,
    fail
  };
}

function unavailableProbe(errorMessage = '') {
  const payload = {
    available: false,
    version: '',
    defaultModel: '',
    defaultEffort: '',
    models: []
  };
  const message = cleanLabel(redactSecrets(errorMessage), 300);
  if (message) payload.error = message;
  return payload;
}

function mapProbeEfforts(model) {
  const efforts = [];
  const seen = new Set();
  const rawEfforts = Array.isArray(model?.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts
    : [];
  for (const entry of rawEfforts) {
    const effort = typeof entry === 'string'
      ? cleanString(entry)
      : cleanString(entry?.reasoningEffort);
    if (!effort || seen.has(effort)) continue;
    seen.add(effort);
    efforts.push(effort);
  }
  return efforts;
}

/** Read the plugin-owned settings file for the current host/user. */
export function readPluginSettings(env = process.env, home) {
  if (
    env
    && typeof env === 'object'
    && !Array.isArray(env)
    && !Object.hasOwn(env, 'PATH')
    && !Object.hasOwn(env, 'Path')
    && (Object.hasOwn(env, 'env') || Object.hasOwn(env, 'home'))
  ) {
    const options = env;
    env = options.env || process.env;
    if (options.home !== undefined) home = options.home;
  }
  return createSettingsStore(resolveDataDir(env, home)).get();
}

/** Convert a CodeBuddy catalog into the companion adapter probe payload. */
export function formatProbeResult(catalog) {
  if (!catalog || catalog.available === false) {
    return unavailableProbe(catalog?.error);
  }

  const models = [];
  const seenModels = new Set();
  const rawModels = Array.isArray(catalog.models) ? catalog.models : [];
  for (const raw of rawModels) {
    const model = typeof raw === 'string' ? raw : raw?.model || raw?.id;
    const slug = cleanString(model);
    if (!slug || slug === 'default' || seenModels.has(slug)) continue;
    seenModels.add(slug);

    const supportedEfforts = typeof raw === 'string' ? [] : mapProbeEfforts(raw);
    const defaultEffort = typeof raw === 'string'
      ? ''
      : (cleanString(raw?.defaultReasoningEffort) || cleanString(raw?.defaultEffort));
    const displayName = typeof raw === 'string'
      ? ''
      : cleanString(raw?.displayName || raw?.name);
    const description = typeof raw === 'string' ? '' : cleanString(raw?.description);
    const contextWindow = typeof raw === 'string' ? 0 : toContextWindow(raw?.contextWindow);

    models.push({
      model: slug,
      displayName: displayName || slug,
      ...(description ? { description } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      supportedEfforts,
      defaultEffort
    });
  }

  const catalogDefaultModel = cleanString(catalog.defaultModel);
  const configuredDefaultModel = catalogDefaultModel && catalogDefaultModel !== 'default'
    ? catalogDefaultModel
    : '';
  const defaultModel = configuredDefaultModel || models[0]?.model || '';
  const defaultEntry = models.find(entry => entry.model === defaultModel);
  const defaultEffort = defaultEntry?.defaultEffort
    || cleanString(catalog.defaultReasoningEffort)
    || cleanString(catalog.defaultEffort);

  return {
    available: true,
    version: cleanString(catalog.version),
    defaultModel,
    defaultEffort,
    models
  };
}

/** Execute the protocol probe action and optionally write its single-line JSON result. */
export async function runProbeAction(arg = {}, extra = {}) {
  const context = toProbeContext(arg, extra);
  const env = context.env && typeof context.env === 'object' ? context.env : process.env;
  const home = context.home;

  let payload;
  try {
    const catalog = await listCodebuddyModels({
      force: true,
      home,
      env,
      probeTimeoutMs: PROBE_DETECT_TIMEOUT_MS,
      helpTimeoutMs: PROBE_HELP_TIMEOUT_MS
    });
    payload = formatProbeResult(catalog);
  } catch (error) {
    payload = unavailableProbe(error?.message || error);
  }

  if (context.stdout) writeJsonLine(context.stdout, payload);
  return payload;
}

/** Execute the protocol run action, translating CodeBuddy snapshots into NDJSON events. */
export async function runExecAction(request = {}, context = {}) {
  const normalized = toExecArgs(request, context);
  const req = normalized.request;
  const ctx = normalized.context;
  const env = ctx.env && typeof ctx.env === 'object' ? ctx.env : process.env;
  const home = ctx.home;
  const ephemeral = toBoolean(req.ephemeral);
  const emit = typeof ctx.emit === 'function'
    ? ctx.emit
    : (typeof ctx.onEvent === 'function'
      ? ctx.onEvent
      : event => writeJsonLine(ctx.stdout, event));
  let resolveContextWindow = () => 0;
  const translator = createEventTranslator({
    emit,
    ephemeral,
    resolveContextWindow: candidate => resolveContextWindow(candidate)
  });

  const controller = new AbortController();
  const externalSignal = ctx.signal;
  let forwardAbort = null;
  let onSigint = null;
  let onSigterm = null;

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(abortError(externalSignal.reason));
    } else {
      forwardAbort = () => controller.abort(abortError(externalSignal.reason));
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  if (ctx.bindSignals !== false) {
    onSigint = () => controller.abort(abortError('Interrupted by SIGINT'));
    onSigterm = () => controller.abort(abortError('Interrupted by SIGTERM'));
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigterm);
  }

  try {
    if (typeof req.prompt !== 'string' || !req.prompt.trim()) {
      throw codedError('prompt-required', 'Prompt must be a non-empty string');
    }
    if (controller.signal.aborted) throw abortError(controller.signal.reason);

    let settings = {};
    try {
      settings = readPluginSettings(env, home);
    } catch {
      settings = {};
    }

    const detected = await detectCodebuddyBinary({
      home,
      env,
      probeTimeoutMs: RUN_DETECT_TIMEOUT_MS
    });
    if (!detected?.available || !detected.path) {
      throw codedError('codebuddy-unavailable', 'CodeBuddy CLI was not found on this machine');
    }

    const requestModel = cleanString(req.model);
    const model = requestModel && requestModel !== 'default' ? requestModel : '';

    const requestedEffort = cleanString(req.reasoningEffort);
    const reasoningEffort = requestedEffort && requestedEffort.toLowerCase() !== 'none'
      ? requestedEffort
      : '';

    let metaByModel = new Map();
    try {
      metaByModel = readCodebuddyLocalStorageMetadata({ home, env }).metaByModel;
    } catch {
      metaByModel = new Map();
    }
    resolveContextWindow = candidate => resolveLocalContextWindow(metaByModel, candidate, model);

    const result = await runCodebuddyExec({
      binPath: detected.path,
      fromPath: Boolean(detected.fromPath),
      prompt: req.prompt,
      systemPrompt: cleanString(req.systemPrompt),
      cwd: cleanString(req.cwd) || process.cwd(),
      permission: cleanString(req.permission) || 'read-only',
      model,
      reasoningEffort,
      sessionId: ephemeral ? '' : cleanString(req.sessionId),
      ephemeral,
      proxyUrl: cleanString(settings.proxyUrl),
      proxyBypass: cleanString(settings.proxyBypass),
      signal: controller.signal,
      onStepUpdate: snapshot => translator.onUpdate(snapshot),
      home,
      env
    });

    if (result?.ok === false) {
      const error = {
        code: result.code || 'codebuddy-exec-failed',
        message: result.error || 'CodeBuddy execution failed'
      };
      translator.fail(error);
      return { ok: false, result, error };
    }

    translator.done(result);
    return { ok: true, result };
  } catch (error) {
    translator.fail(error);
    return { ok: false, error };
  } finally {
    if (forwardAbort) externalSignal.removeEventListener('abort', forwardAbort);
    if (onSigint) process.removeListener('SIGINT', onSigint);
    if (onSigterm) process.removeListener('SIGTERM', onSigterm);
  }
}

/** Dispatch one protocol v1 request. Probe writes one JSON line; run writes NDJSON events. */
export async function handleAdapterRequest(request = {}, context = {}) {
  const normalized = toExecArgs(request, context);
  const req = normalized.request;
  const ctx = normalized.context;
  const stdout = ctx.stdout || process.stdout;
  const action = cleanString(ctx.action || req.action).toLowerCase();

  if (action === 'probe') {
    const payload = await runProbeAction({ ...ctx, request: req, stdout });
    return { action: 'probe', exitCode: 0, payload };
  }

  if (action === 'run') {
    const outcome = await runExecAction(req, { ...ctx, stdout });
    return { action: 'run', exitCode: outcome.ok ? 0 : 1, ...outcome };
  }

  writeJsonLine(stdout, {
    type: 'error',
    code: 'invalid-action',
    message: 'Expected adapter action "probe" or "run"'
  });
  return { action, exitCode: 1 };
}

async function readAdapterRequest(stream = process.stdin) {
  if (!stream || stream.isTTY) return {};
  let raw = '';
  for await (const chunk of stream) {
    raw += chunk;
    if (Buffer.byteLength(raw, 'utf8') > MAX_REQUEST_BYTES) {
      throw codedError('request-too-large', 'Adapter request exceeded the input limit');
    }
  }

  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to the single-line fallback below.
  }

  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Keep scanning for the final valid JSON object.
    }
  }
  throw codedError('invalid-request', 'Invalid adapter request JSON');
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  } catch {
    return false;
  }
}

async function main(argv = process.argv) {
  const argvAction = cleanString(argv[2]).toLowerCase();
  let request = {};
  try {
    request = await readAdapterRequest(process.stdin);
  } catch (error) {
    if (argvAction !== 'probe') {
      writeJsonLine(process.stdout, {
        type: 'error',
        code: 'invalid-request',
        message: cleanLabel(error?.message || error) || 'Invalid adapter request JSON'
      });
      return 1;
    }
    writeJsonLine(process.stdout, unavailableProbe(error?.message || error));
    return 0;
  }

  const action = argvAction || cleanString(request.action).toLowerCase();
  const outcome = await handleAdapterRequest(
    { ...request, action },
    { env: process.env, stdout: process.stdout, stderr: process.stderr, action }
  );
  return Number.isInteger(outcome.exitCode) ? outcome.exitCode : 0;
}

if (isDirectRun()) {
  main()
    .then(exitCode => {
      if (exitCode) process.exitCode = exitCode;
    })
    .catch(error => {
      writeJsonLine(process.stdout, {
        type: 'error',
        code: 'adapter-fatal',
        message: cleanLabel(redactSecrets(error?.message || error)) || 'Adapter failed'
      });
      process.exitCode = 1;
    });
}
