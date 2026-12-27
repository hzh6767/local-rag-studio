'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../rag-core.js');
const createStore = require('../workspace-store.js');

function source(id, text = id) {
  return { id, name: 'notes.txt', text };
}
function snapshot(docs = [], settings = {}) {
  return { version: 1, docs, settings: core.normalizeSettings(settings) };
}

test('one invalid or oversized source rejects an entire import without changing the old library', () => {
  const existing = [source('original')];
  core.checkSource('中'.repeat(500000));
  for (const text of [' ', null, {}, 'x'.repeat(500001)]) {
    assert.throws(() =>
      core.mergeWorkspace(existing, snapshot([source('ok'), source('bad', text)]), () => 'extra'),
    );
    assert.deepEqual(existing, [source('original')]);
  }
});

test('repeat imports skip renamed conflicts but preserve separate non-conflicting IDs', () => {
  const a = source('same', 'first');
  const b = source('same', 'second');
  const c = source('other', 'second');
  const legacy = source('', 'no identifier');
  let counter = 0;
  const id = () => 'local-' + ++counter;
  const data = snapshot([b, c, legacy]);
  const once = core.mergeWorkspace([a], data, id);
  assert.equal(once.docs.length, 4);
  assert.equal(once.docs[1].id, 'other');
  assert.deepEqual(core.mergeWorkspace(once.docs, data, id), once);
  assert.equal(counter, 2);
  assert.throws(() => core.mergeWorkspace([a], snapshot([b]), () => 'same'));
});

test('independent changes merge without resurrecting deleted documents', () => {
  const initial = snapshot([source('a'), source('b')]);
  const saved = snapshot([source('c'), source('a')], { topK: 1 });
  const tab = snapshot([source('d'), source('b')], { lexicalWeight: 1 });
  const merged = core.mergeChanges(initial, tab, saved);
  assert.deepEqual(merged, snapshot([source('d'), source('c')], { topK: 1, lexicalWeight: 1 }));
  assert.deepEqual(initial.docs, [source('a'), source('b')]);
  assert.deepEqual(core.mergeChanges(initial, saved, saved), saved);
});

test('incompatible settings and conflicting edits or removals stop the save', () => {
  const base = snapshot([source('a')]);
  const left = snapshot([source('a', 'left')]);
  const right = snapshot([source('a', 'right')]);
  assert.throws(() => core.mergeChanges(base, left, right));
  assert.throws(() => core.mergeChanges(base, left, snapshot()));
  assert.throws(() => core.mergeChanges(base, snapshot(), right));
  assert.throws(() =>
    core.mergeChanges(snapshot(), snapshot([], { topK: 1 }), snapshot([], { topK: 2 })),
  );
  assert.throws(() =>
    core.mergeChanges(snapshot(), snapshot([], { chunkSize: 180 }), snapshot([], { overlap: 170 })),
  );
  assert.throws(() => core.mergeChanges(base, base, snapshot([source('a'), source('a')])));
});

function payload(m) {
  const { revisions, ...data } = JSON.parse(m.raw);
  assert.ok(revisions.length <= 32);
  return data;
}

let uid = 0;
function model(raw = null, delayed = false) {
  const m = {
    raw,
    message: '',
    state: snapshot(),
    writes: 0,
    conflict: false,
    fail: false,
    pending: [],
  };
  m.store = createStore({
    core,
    read: () => m.raw,
    write(value) {
      if (m.fail) throw new Error('Quota');
      m.raw = value;
      m.writes++;
    },
    lock(task) {
      if (delayed) m.pending.push(task);
      else task();
    },
    snapshot: () => structuredClone(m.state),
    apply: (data) => {
      m.state = structuredClone(data);
    },
    warn: (message, conflict) => {
      m.message = message;
      m.conflict = conflict;
    },
    newId: () => 'generated-' + ++uid,
  });
  m.store.load();
  return m;
}

test('legacy saves load without writing until an actual change', () => {
  const m = model(JSON.stringify({ docs: [source('a')] }));
  assert.deepEqual(m.state, snapshot([source('a')]));
  assert.equal(m.writes, 0);
  m.state.docs.push(source('b'));
  m.store.save();
  assert.deepEqual(payload(m), snapshot([source('a'), source('b')]));
});

test('the lock reads the current state and rechecks storage even without notifications', () => {
  const m = model(null, true);
  m.state.docs.push(source('a'));
  m.store.save();
  m.state.docs.push(source('b'));
  m.store.save();
  m.raw = JSON.stringify(snapshot([source('other')]));
  m.store.load();
  assert.deepEqual(m.state, snapshot([source('a'), source('b')]));
  assert.equal(m.pending.length, 1);
  m.pending.shift()();
  assert.deepEqual(m.state, snapshot([source('a'), source('b'), source('other')]));
  assert.deepEqual(payload(m), m.state);
  assert.equal(m.writes, 1);
});

test('storage pressure keeps unsaved documents and merges a later remote edit', () => {
  const m = model();
  m.state.docs.push(source('unsaved'));
  m.fail = true;
  m.store.save();
  assert.match(m.message, /Export JSON/);
  assert.equal(m.writes, 0);
  m.raw = JSON.stringify(snapshot([source('remote')]));
  m.store.load();
  assert.deepEqual(m.state.docs, [source('unsaved')]);
  m.fail = false;
  m.store.save();
  assert.deepEqual(payload(m), snapshot([source('unsaved'), source('remote')]));
  assert.equal(m.message, '');
});

test('unreadable data is preserved until an explicit replacement of the same copy', () => {
  const m = model('{bad');
  assert.equal(m.conflict, true);
  m.state.docs.push(source('a'));
  m.store.save();
  assert.equal(m.raw, '{bad');
  m.raw = '{changed';
  m.store.save(true);
  assert.equal(m.raw, '{changed');
  assert.equal(m.conflict, true);
  m.store.save(true);
  assert.deepEqual(payload(m), snapshot([source('a')]));
  assert.equal(m.conflict, false);
});

test('clear and incompatible edits pause saving until a copy is selected', () => {
  const m = model(JSON.stringify(snapshot([source('a')])));
  m.raw = null;
  m.store.load();
  assert.equal(m.conflict, true);
  assert.deepEqual(m.state.docs, [source('a')]);
  m.store.load(true);
  assert.deepEqual(m.state, snapshot());
  const other = snapshot([], { topK: 7 });
  m.raw = JSON.stringify(other);
  m.state.settings.topK = 1;
  m.store.save();
  assert.equal(m.conflict, true);
  assert.equal(m.writes, 0);
  assert.equal(m.state.settings.topK, 1);
  m.store.load(true);
  assert.deepEqual(m.state, other);
  assert.equal(m.conflict, false);
});

test('a pending write can finish when the page hides without repeating on the delayed lock', () => {
  const m = model(null, true);
  m.state.docs.push(source('first'));
  m.store.save();
  m.store.flush();
  assert.deepEqual(payload(m), m.state);
  m.state.docs.push(source('second'));
  m.store.save();
  m.pending.shift()();
  assert.equal(m.writes, 1);
  m.pending.shift()();
  assert.equal(m.writes, 2);
  assert.deepEqual(payload(m), m.state);
});

test('a synchronous last write still checks for an incompatible setting', () => {
  const m = model(null, true);
  m.state.settings.topK = 1;
  m.store.save();
  m.raw = JSON.stringify(snapshot([], { topK: 3 }));
  m.store.flush();
  assert.equal(m.conflict, true);
  assert.equal(m.writes, 0);
  m.pending.shift()();
  assert.equal(m.writes, 0);
});

test('writers that observed the same stale base can reconcile after the lock has changed hands', () => {
  const a = model();
  const b = model();
  a.state.docs.push(source('one'));
  b.state.docs.push(source('two'));
  a.store.save();
  b.store.save();
  a.raw = b.raw;
  a.store.load();
  assert.deepEqual(payload(a).docs, [source('one'), source('two')]);
  b.raw = a.raw;
  b.store.load();
  assert.deepEqual(b.state, a.state);
  assert.equal(b.writes, 1);
  b.state.docs.shift();
  b.store.save();
  a.raw = b.raw;
  a.store.load();
  assert.deepEqual(a.state.docs, [source('two')]);
});

test('incompatible same-parent edits stay in their respective tabs', () => {
  const a = model();
  const b = model();
  a.state.settings.topK = 1;
  b.state.settings.topK = 2;
  a.store.save();
  b.store.save();
  a.raw = b.raw;
  a.store.load();
  assert.equal(a.conflict, true);
  assert.equal(a.state.settings.topK, 1);
  assert.equal(payload(a).settings.topK, 2);
});

test('use the most recent shared revision when one tab has already deleted an earlier addition', () => {
  const a = model();
  a.state.docs.push(source('first'));
  a.store.save();
  const b = model(a.raw);
  a.state.docs.push(source('second'));
  a.store.save();
  b.state.docs.shift();
  b.store.save();
  a.raw = b.raw;
  a.store.load();
  assert.equal(a.conflict, false);
  assert.deepEqual(payload(a).docs, [source('second')]);
});

test('if the shared revision is too old, preserve both copies for explicit review', () => {
  const a = model();
  const b = model();
  for (let i = 0; i < 50; i++) {
    a.state.docs.push(source(String(i)));
    a.store.save();
  }
  assert.equal(JSON.parse(a.raw).revisions.length, 32);
  b.state.docs.push(source('remote'));
  b.store.save();
  a.raw = b.raw;
  a.store.load();
  assert.equal(a.conflict, true);
  assert.equal(a.state.docs.length, 50);
  assert.equal(a.raw, b.raw);
});

test('three stale writers converge after independent additions and removals', () => {
  const copies = [model(), model(), model()];
  let saved = null;
  const expected = new Set();
  for (let round = 0; round < 36; round++) {
    // Every tab sees the same old storage value before it writes.
    const original = [...expected];
    for (const [n, tab] of copies.entries()) {
      const id = round + '-' + n;
      const remove = original[(round + n) % original.length];
      if (remove) {
        tab.state.docs = tab.state.docs.filter((doc) => doc.id !== remove);
        expected.delete(remove);
      }
      tab.state.docs.push(source(id));
      expected.add(id);
      tab.store.save();
    }
    saved = copies[round % copies.length].raw;
    // Deliver storage changes in a different order each round.
    for (let step = 0; step < 6; step++) {
      const t = copies[(step + round + 1) % copies.length];
      t.raw = saved;
      t.store.load();
      assert.equal(t.conflict, false, 'round ' + round);
      saved = t.raw;
    }
    for (const tab of copies) {
      assert.equal(tab.raw, saved);
      assert.deepEqual(tab.state.docs.map((doc) => doc.id).sort(), [...expected].sort());
    }
  }
});
