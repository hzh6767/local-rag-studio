'use strict';

// The host supplies synchronous reads, writes and rendering. The only
// asynchronous boundary is waiting for the browser's per-origin write lock.
function createWorkspaceStore({ core, read, write, lock, snapshot, apply, warn, newId }) {
  let last = null;
  let base = { data: snapshot(), history: ['empty'] };
  let parents = [];
  let dirty = false;
  let pending = null;
  let conflict = false;
  let reviewed;
  const limit = 'Changes are only in this tab. Export JSON before closing to keep your workspace.';
  function decode(raw) {
    if (raw === null)
      return {
        data: { version: 1, docs: [], settings: core.normalizeSettings() },
        history: ['empty'],
      };
    // Old local saves predate the version field used by exported files.
    const data = { version: 1, ...JSON.parse(raw) };
    const history = data.revisions;
    return {
      data: { version: 1, ...core.mergeWorkspace([], data, newId) },
      history:
        Array.isArray(history) &&
        history.length > 0 &&
        history.length <= 32 &&
        history.every((v) => typeof v === 'string' && v.length <= 80)
          ? history
          : ['legacy'],
    };
  }
  function stop(raw, reason) {
    conflict = true;
    reviewed = raw;
    warn(
      reason + ' Automatic saving paused. Export JSON to keep this tab before choosing a copy.',
      true,
    );
  }
  function accept(raw, record, previous = []) {
    last = raw;
    base = record;
    parents = previous;
    dirty = false;
    conflict = false;
    reviewed = undefined;
    warn('', false);
  }
  function load(force = false) {
    if (pending || (!force && (dirty || conflict))) return;
    let raw;
    try {
      raw = read();
    } catch {
      warn(limit, conflict);
      return;
    }
    if (!force && raw === last) return;
    if (!force && raw === null)
      return stop(raw, 'The saved workspace was cleared outside this tab.');
    let record;
    try {
      record = decode(raw);
    } catch {
      return stop(raw, 'The saved workspace could not be read.');
    }
    // A Web Lock can reach the next tab before the storage notification.
    // If its save did not include ours, reconcile the two branches instead
    // of interpreting a missing addition as a deliberate removal.
    if (!force && parents.length && !record.history.includes(base.history[0])) return save();
    accept(raw, record);
    apply(record.data);
  }
  function commit(overwrite) {
    const current = read();
    const local = snapshot();
    let next = local;
    let remote = base;
    if (overwrite) {
      if (current !== reviewed) return stop(current, 'The saved workspace changed again.');
      try {
        remote = decode(current);
      } catch {
        // The user explicitly selected replacement of a damaged copy.
      }
    } else if (current !== last) {
      if (current === null)
        return stop(current, 'The saved workspace was cleared outside this tab.');
      try {
        remote = decode(current);
        let common = base;
        if (parents.length && !remote.history.includes(base.history[0])) {
          const shared = base.history.find((id) => remote.history.includes(id));
          common = parents.find((entry) => entry.history[0] === shared);
          if (!common) return stop(current, 'These copies do not share a recent revision.');
        }
        next = core.mergeChanges(common.data, local, remote.data);
      } catch {
        return stop(current, 'The two copies could not be combined safely.');
      }
    }
    // Keep a bounded set of recent revision IDs. Document contents and
    // source names never appear in that list or in lock names.
    const history = [
      ...new Set([newId(), remote.history[0], base.history[0], ...remote.history, ...base.history]),
    ].slice(0, 32);
    const raw = JSON.stringify({ ...next, revisions: history });
    write(raw);
    // Keep only the most recent parents in memory. The documents in a
    // snapshot are immutable, so consecutive edits share their contents.
    const recent = remote === base ? [base, ...parents] : [remote, base, ...parents];
    accept(raw, { data: next, history }, recent.slice(0, 4));
    if (next !== local) apply(next);
  }
  function save(overwrite = false) {
    dirty = true;
    if (pending || (conflict && !overwrite)) return;
    pending = locked;
    function locked() {
      if (pending !== locked) return;
      try {
        commit(overwrite);
      } catch {
        warn(limit, conflict);
      } finally {
        pending = null;
      }
    }
    function unavailable() {
      if (pending !== locked) return;
      pending = null;
      warn(limit, conflict);
    }
    try {
      const request = lock(locked);
      request?.catch(unavailable);
    } catch {
      unavailable();
    }
  }
  // A closing page can be discarded before its asynchronous lock is granted.
  // A final synchronous attempt still checks for conflicts. In a restored
  // page the original lock callback sees an expired ticket and does nothing.
  return { save, load, flush: () => pending?.() };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createWorkspaceStore;
if (typeof globalThis !== 'undefined') globalThis.createWorkspaceStore = createWorkspaceStore;
