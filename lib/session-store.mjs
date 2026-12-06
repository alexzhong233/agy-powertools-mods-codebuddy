import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { atomicWriteJson } from './atomic-fs.mjs';

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_SESSION_BYTES = 32 * 1024 * 1024;

export const TERMINAL_SESSION_STATUSES = Object.freeze([
  'completed',
  'complete',
  'finished',
  'success',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
  'canceled',
  'error',
  'timeout',
  'aborted',
  'done'
]);

const TERMINAL_STATUSES = new Set(TERMINAL_SESSION_STATUSES);
const ACTIVE_STATUSES = new Set([
  'running',
  'starting',
  'queued',
  'pending',
  'thinking',
  'working',
  'busy',
  'in-progress',
  'in_progress'
]);

export function isValidSessionId(id) {
  return typeof id === 'string' && SESSION_ID_RE.test(id.trim());
}

function assertSessionId(id) {
  if (!isValidSessionId(id)) {
    throw new TypeError(`Invalid session id: ${String(id)}`);
  }
  return id.trim();
}

function clone(value) {
  return value && typeof value === 'object' ? structuredClone(value) : value;
}

function nowIso() {
  return new Date().toISOString();
}

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return true;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user.
    return err?.code === 'EPERM';
  }
}

function sessionPid(session) {
  for (const key of ['pid', 'workerPid', 'ownerPid', 'processPid']) {
    const value = session?.[key];
    if (Number.isInteger(Number(value)) && Number(value) > 0) return Number(value);
  }
  return 0;
}

function sortTimestamp(session, mtimeMs) {
  const candidates = [session?.updatedAt, session?.finishedAt, session?.createdAt, session?.startedAt];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === 'string' && candidate) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return Number.isFinite(mtimeMs) ? mtimeMs : 0;
}

/**
 * Session persistence for ask runs and background workers.
 * Sessions are one JSON file each under <dataDir>/sessions.
 */
export function createSessionStore(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new TypeError('createSessionStore requires a dataDir string');
  }

  const rootDir = resolve(dataDir.trim());
  const sessionsDir = join(rootDir, 'sessions');
  const cancelDir = join(sessionsDir, 'cancel');
  mkdirSync(sessionsDir, { recursive: true });

  function cancelPath(id) {
    return join(cancelDir, `${assertSessionId(id)}.cancel`);
  }

  function allocateId() {
    for (;;) {
      const stamp = Date.now().toString(36);
      const suffix = randomBytes(5).toString('hex');
      const id = `s_${stamp}_${suffix}`;
      if (!existsSync(join(sessionsDir, `${id}.json`))) return id;
    }
  }

  function writeSession(session) {
    assertSessionId(session.id);
    atomicWriteJson(join(sessionsDir, `${session.id}.json`), session);
  }

  /** Persist a session. Ephemeral sessions never persist prompt/steps/text. */
  function saveSession(session) {
    if (!session || typeof session !== 'object' || Array.isArray(session)) {
      throw new TypeError('saveSession requires a session object');
    }
    const stored = { ...session };
    if (!stored.id) stored.id = allocateId();
    stored.id = assertSessionId(stored.id);
    if (stored.ephemeral === true) {
      delete stored.prompt;
      delete stored.steps;
      delete stored.text;
    }
    writeSession(stored);
    return clone(stored);
  }

  function readSessionFile(id) {
    if (!isValidSessionId(id)) return null;
    const filePath = join(sessionsDir, `${id.trim()}.json`);
    try {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_SESSION_BYTES) return null;
      const raw = readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function reconcile(session) {
    if (!session || typeof session !== 'object') return session;
    if (!TERMINAL_STATUSES.has(session.status) && !ACTIVE_STATUSES.has(session.status)) return session;
    if (!ACTIVE_STATUSES.has(session.status)) return session;
    const pid = sessionPid(session);
    if (!pid || isProcessAlive(pid)) return session;

    session.status = 'interrupted';
    session.interruptedAt = nowIso();
    session.finishedAt = session.finishedAt || session.interruptedAt;
    session.updatedAt = session.interruptedAt;
    if (!session.error) session.error = `Worker process ${pid} is no longer running`;
    try {
      writeSession(session);
    } catch {
      // Reconciliation is best-effort; the returned view is still corrected.
    }
    return session;
  }

  function getSession(id) {
    const parsed = readSessionFile(id);
    if (!parsed) return null;
    return clone(reconcile(parsed));
  }

  function listSessions({ conversationId, limit } = {}) {
    let entries = [];
    try {
      entries = readdirSync(sessionsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const filterConversation = typeof conversationId === 'string' && conversationId
      ? conversationId
      : '';

    const collected = [];
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry?.name;
      if (!name || !name.endsWith('.json')) continue;
      if (typeof entry?.isFile === 'function' && !entry.isFile()) continue;
      const id = name.slice(0, -'.json'.length);
      if (!isValidSessionId(id)) continue;

      let mtimeMs = 0;
      try {
        mtimeMs = Number(statSync(join(sessionsDir, name)).mtimeMs);
      } catch {
        // Keep going; the file may have disappeared concurrently.
      }

      const parsed = readSessionFile(id);
      if (!parsed) continue;
      if (filterConversation && parsed.conversationId !== filterConversation) continue;
      reconcile(parsed);
      collected.push({ session: parsed, sortKey: sortTimestamp(parsed, mtimeMs) });
    }

    collected.sort((a, b) => {
      if (b.sortKey !== a.sortKey) return b.sortKey - a.sortKey;
      return String(b.session.id).localeCompare(String(a.session.id));
    });

    const max = limit == null ? 50 : Number(limit);
    const slice = Number.isFinite(max) ? collected.slice(0, Math.max(0, Math.floor(max))) : collected;
    return slice.map(item => clone(item.session));
  }

  function requestCancel(id) {
    if (!isValidSessionId(id)) return false;
    const safeId = id.trim();
    mkdirSync(cancelDir, { recursive: true });
    atomicWriteJson(cancelPath(safeId), {
      id: safeId,
      requestedAt: nowIso(),
      pid: process.pid
    });
    return true;
  }

  function isCancelRequested(id) {
    if (!isValidSessionId(id)) return false;
    return existsSync(join(cancelDir, `${id.trim()}.cancel`));
  }

  function clearCancel(id) {
    if (!isValidSessionId(id)) return false;
    try {
      unlinkSync(join(cancelDir, `${id.trim()}.cancel`));
      return true;
    } catch {
      return false;
    }
  }

  function deleteSession(id) {
    if (!isValidSessionId(id)) return false;
    try {
      unlinkSync(join(sessionsDir, `${id.trim()}.json`));
      clearCancel(id);
      return true;
    } catch {
      return false;
    }
  }

  /** Remove every finished session and its cancel marker. Returns the count. */
  function clearFinished() {
    let entries = [];
    try {
      entries = readdirSync(sessionsDir, { withFileTypes: true });
    } catch {
      return 0;
    }

    let removed = 0;
    const removedIds = new Set();
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry?.name;
      if (!name || !name.endsWith('.json')) continue;
      if (typeof entry?.isFile === 'function' && !entry.isFile()) continue;
      const id = name.slice(0, -'.json'.length);
      if (!isValidSessionId(id)) continue;
      const session = readSessionFile(id);
      if (!session) continue;
      reconcile(session);
      if (!TERMINAL_STATUSES.has(session.status)) continue;
      try {
        unlinkSync(join(sessionsDir, name));
        removed += 1;
        removedIds.add(id);
      } catch {
        // Ignore files that vanished or are locked.
      }
    }

    try {
      for (const entry of readdirSync(cancelDir)) {
        const name = typeof entry === 'string' ? entry : entry?.name;
        if (!name || !name.endsWith('.cancel')) continue;
        const id = name.slice(0, -'.cancel'.length);
        if (removedIds.has(id) || !existsSync(join(sessionsDir, `${id}.json`))) {
          try {
            unlinkSync(join(cancelDir, name));
          } catch {
            // Ignore marker cleanup failures.
          }
        }
      }
    } catch {
      // No cancel directory yet.
    }

    return removed;
  }

  return {
    dataDir: rootDir,
    dir: sessionsDir,
    sessionsDir,
    cancelDir,
    allocateId,
    saveSession,
    getSession,
    listSessions,
    requestCancel,
    isCancelRequested,
    clearCancel,
    deleteSession,
    clearFinished,
    isProcessAlive
  };
}
