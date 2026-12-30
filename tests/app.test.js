'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadApp } = require('./load-app.js');

function fresh(options = {}) {
  const loaded = loadApp(options);
  const { app, localStorage } = loaded;
  app.IT = []; app.DB = null; app.H = {}; app.OV = {}; app.SL = {}; app.PM = {};
  app.SYNC = {}; app.AUTO = false; app.OCC = {}; app.BUD = {}; app.NOTIF = [];
  app.SNOOZE = {}; app.FIRED = []; app.LAST = 0; app.SHOWBAR = true;
  app.PIN.conf = null; app.PIN.unlocked = false; app.PIN.tries = 0; app.PIN.until = 0;
  localStorage.clear();
  return loaded;
}

function sampleData(app) {
  app.IT = [{ id: 7, date: 20830101, type: 'txn', kind: 'expense', amount: 25,
    text: 'Groceries', cat: 'Food', rec: 'monthly', recUntil: 20831201, skip: [20830102] }];
  app.H = { 2083: [{ m: 1, d: 1, n: 'New Year' }] };
  app.OV = { 2083: [30, 31, 31, 32, 31, 30, 30, 30, 30, 30, 30, 30] };
  app.PM = { 20830101: { date: 20830101, ad: '2026-04-14', t: 'Tithi', f: 'Festival', h: 1 } };
  app.OCC = { '7@20830101': 'd' }; app.BUD = { Food: 100 };
  app.NOTIF = [{ id: 7, key: 'one', title: 'Title', body: 'Body', at: 1 }];
  app.SNOOZE = { '7@20830101': { at: 2, n: 1 } }; app.FIRED = ['7@20830101@evt'];
  app.LAST = 123; app.SHOWBAR = false; app.SYNC = { at: 'today' }; app.AUTO = true;
}

test('embedded calendar round-trips every supported BS date', () => {
  const { context } = loadApp();
  const calendar = context.NPCal;
  assert.ok(calendar.app, 'public app API must remain available');
  assert.equal(typeof calendar.app.cvSumRange, 'function');
  let count = 0;
  for (let year = calendar.Y0; year <= calendar.Y1; year++) {
    const lengths = calendar.lens(year);
    assert.equal(lengths.length, 12);
    const total = lengths.reduce((sum, days) => sum + days, 0);
    assert.ok(total === 365 || total === 366, `BS ${year} has ${total} days`);
    for (let month = 1; month <= 12; month++) {
      for (let day = 1; day <= lengths[month - 1]; day++) {
        const timestamp = calendar.bs2ad(year, month, day);
        assert.ok(Number.isFinite(timestamp), `BS ${year}-${month}-${day}`);
        assert.deepEqual(Array.from(calendar.ad2bs(timestamp)), [year, month, day]);
        count++;
      }
    }
  }
  assert.equal(count, 73051);
  assert.equal(calendar.bs2ad(2000, 1, 1), Date.UTC(1943, 3, 14));
  assert.equal(calendar.bs2ad(2199, 12, 30), Date.UTC(2143, 3, 15));
});

test('category and time fields cannot inject HTML', () => {
  const { app } = fresh();
  const html = app.itemRow({ id: 1, date: 20830101, type: 'event', text: 'Safe',
    time: '"><svg onload=alert(1)>', cat: '<img src=x onerror=alert(1)>' }, 20830101, true);
  assert.equal(html.includes('<svg'), false);
  assert.equal(html.includes('<img'), false);
  assert.match(html, /&lt;svg/);
  const transaction = app.itemRow({ id: 2, date: 20830101, type: 'txn', kind: 'expense',
    amount: 2, text: 'x', cat: '<img src=x onerror=alert(1)>' }, 20830101, true);
  assert.equal(transaction.includes('<img'), false);
  assert.match(transaction, /&lt;img/);
});

test('deduplication signature includes category, recurrence end and unambiguous text', () => {
  const { app } = fresh();
  const base = { date: 20830101, type: 'txn', kind: 'expense', amount: 2, text: 'a|b', cat: 'Food', rec: 'monthly', recUntil: 20831201 };
  assert.notEqual(app.sig(base), app.sig({ ...base, cat: 'Rent' }));
  assert.notEqual(app.sig(base), app.sig({ ...base, recUntil: 20831232 }));
  assert.notEqual(app.sig(base), app.sig({ ...base, text: 'a', cat: 'b|Food' }));
});

test('fallback IDs are integers and backup snapshots round-trip all state', async () => {
  const { app, localStorage } = fresh();
  await app.addItem({ date: 20830101, type: 'note', text: 'fallback' });
  assert.equal(Number.isInteger(app.IT[0].id), true);
  fresh().app.IT = [];
  const second = fresh();
  sampleData(second.app);
  second.localStorage.setItem('npc_custom', JSON.stringify({ retained: true }));
  second.localStorage.setItem('npc_srvtoken', 'device-secret');
  const data = await second.app.backupData(false);
  assert.equal(data.items[0].cat, 'Food');
  assert.equal(data.items[0].recUntil, 20831201);
  assert.equal(data.kv.npc_bud.Food, 100);
  assert.equal(data.kv.npc_occ['7@20830101'], 'd');
  assert.equal(data.kv.npc_notif.length, 1);
  assert.equal(data.kv.npc_snooze['7@20830101'].n, 1);
  assert.equal(data.kv.npc_fired.length, 1);
  assert.equal(data.ls.npc_custom, '{"retained":true}');
  assert.equal(data.ls.npc_srvtoken, undefined);
  const envelope = second.app.backupEnvelope('auto-backup', data);
  assert.deepEqual(JSON.parse(JSON.stringify(second.app.backupPayload(envelope))), JSON.parse(JSON.stringify(data)));

  second.app.IT = []; second.app.H = {}; second.app.OV = {}; second.app.PM = {};
  second.app.OCC = {}; second.app.BUD = {}; second.app.NOTIF = []; second.app.SNOOZE = {}; second.app.FIRED = [];
  second.localStorage.setItem('npc_stale', 'remove me');
  await second.app.replaceBackupData(data);
  assert.equal(second.app.IT.length, 1);
  assert.equal(second.app.BUD.Food, 100);
  assert.equal(second.app.OCC['7@20830101'], 'd');
  assert.equal(second.localStorage.getItem('npc_stale'), null);
  assert.equal(second.localStorage.getItem('npc_srvtoken'), 'device-secret');

  const third = fresh();
  sampleData(third.app);
  const snapshot = await third.app.backupData(false);
  const fourth = fresh();
  const result = await fourth.app.importBackupData(snapshot);
  assert.equal(result.count, 1);
  assert.equal(fourth.app.IT[0].recUntil, 20831201);
  assert.equal(fourth.app.BUD.Food, 100);
  assert.equal(fourth.app.NOTIF.length, 1);
});

test('locked privacy data cannot be copied into full or partial backups', async () => {
  const { app, localStorage } = fresh();
  app.IT = [
    { id: 1, date: 20830101, type: 'txn', kind: 'expense', amount: 50, text: 'secret', cat: 'Food' },
    { id: 2, date: 20830101, type: 'note', text: 'private note' },
    { id: 3, date: 20830101, type: 'task', text: 'visible task' },
  ];
  app.BUD = { Food: 10 }; app.OCC = { '1@20830101': 'd' };
  app.PIN.conf = { hash: 'x', salt: 's', len: 4, kdf: 'legacy', iter: 400, hideIncome: true, hideNote: true, autolock: true };
  app.PIN.unlocked = false;
  localStorage.setItem('npc_notes', JSON.stringify({ 20830101: 'legacy private note' }));
  localStorage.setItem('npc_bud', JSON.stringify({ Food: 10 }));
  localStorage.setItem('npc_occ', JSON.stringify({ '1@20830101': 'd' }));
  localStorage.setItem('npc_notif', JSON.stringify([{ title: 'private' }]));
  localStorage.setItem('npc_snooze', JSON.stringify({ '1@20830101': { at: 1 } }));
  localStorage.setItem('npc_fired', JSON.stringify(['1@20830101@event']));
  localStorage.setItem('npc_last', '123');
  await assert.rejects(() => app.backupData(false), /PRIVACY_LOCKED/);
  const partial = await app.backupData(true);
  assert.deepEqual(Array.from(partial.items, item => item.type), ['task']);
  assert.equal(partial.kv.npc_bud, undefined);
  assert.equal(partial.kv.npc_occ, undefined);
  assert.equal(partial.ls.npc_pin, undefined);
  assert.equal(partial.ls.npc_notes, undefined);
  assert.equal(partial.kv.npc_notes, undefined);
  for (const key of ['npc_bud', 'npc_occ', 'npc_notif', 'npc_snooze', 'npc_fired', 'npc_last']) {
    assert.equal(partial.ls[key], undefined, key + ' leaked through localStorage');
    assert.equal(partial.kv[key], undefined, key + ' leaked through IndexedDB/state');
  }
});

test('locked merge import filters private items and state', async () => {
  const { app, localStorage } = fresh();
  app.IT = [{ id: 1, date: 20830101, type: 'task', text: 'Existing public task' }];
  app.BUD = { Food: 10 }; app.OCC = { '1@20830101': 's' };
  app.PIN.conf = { hash: 'x', salt: 's', len: 4, kdf: 'legacy', iter: 400, hideIncome: true, hideNote: true, autolock: true };
  app.PIN.unlocked = false;
  localStorage.setItem('npc_bud', JSON.stringify({ Food: 10 }));
  await app.importBackupData({
    items: [
      { id: 2, date: 20830102, type: 'txn', kind: 'expense', amount: 50, text: 'secret' },
      { id: 3, date: 20830102, type: 'note', text: 'private note' },
      { id: 4, date: 20830102, type: 'task', text: 'Imported public task' },
    ],
    kv: { npc_bud: { Food: 999 }, npc_occ: { '2@20830102': 'd' }, npc_custom: { retained: true } },
    ls: { npc_bud: '{"Food":999}', npc_notes: '{"20830102":"private"}' }, panchang: [],
  });
  assert.equal(app.IT.some(item => item.type === 'txn' || item.type === 'note'), false);
  assert.equal(app.IT.some(item => item.text === 'Imported public task'), true);
  assert.equal(app.BUD.Food, 10);
  assert.equal(app.OCC['1@20830101'], 's');
  assert.equal(localStorage.getItem('npc_bud'), '{"Food":10}');
  assert.equal(localStorage.getItem('npc_notes'), null);
});

test('full restore remaps reminder and notification references when IDs change', async () => {
  const { app } = fresh();
  const data = {
    items: [
      { id: 'legacy-id', date: 20830101, type: 'task', text: 'Restore me' },
      { id: '8', date: 20830102, type: 'task', text: 'Numeric legacy ID' },
    ],
    kv: {
      npc_occ: { 'legacy-id@20830101': 'd' },
      npc_snooze: { 'legacy-id@20830101': { at: 123, n: 1 } },
      npc_fired: ['legacy-id@20830101@event'],
      npc_notif: [
        { id: 'legacy-id', key: 'legacy-id@20830101@event', title: 'Reminder' },
        { id: '8', key: '8@20830102@event', title: 'Numeric reminder' },
      ],
    },
    ls: {}, panchang: [],
  };
  await app.replaceBackupData(data);
  const id = String(app.IT[0].id);
  assert.notEqual(id, 'legacy-id');
  assert.equal(app.OCC[`${id}@20830101`], 'd');
  assert.equal(app.SNOOZE[`${id}@20830101`].n, 1);
  assert.ok(app.FIRED.has(`${id}@20830101@event`));
  assert.equal(app.NOTIF[0].id, app.IT[0].id);
  assert.equal(app.NOTIF[0].key, `${id}@20830101@event`);
  const numeric = app.IT.find(item => item.text === 'Numeric legacy ID');
  assert.equal(typeof numeric.id, 'number');
  assert.equal(app.NOTIF[1].id, numeric.id);
  assert.equal(app.NOTIF[1].key, `${numeric.id}@20830102@event`);
});

test('merge import remaps linked state and retains unrelated reminder history', async () => {
  const { app } = fresh();
  app.IT = [{ id: 1, date: 20830101, type: 'task', text: 'Existing', done: false }];
  app.OCC = { '1@20830101': 's' };
  app.SNOOZE = { '1@20830101': { at: 10, n: 1 } };
  app.FIRED = ['1@20830101@event'];
  app.NOTIF = [{ id: 1, key: '1@20830101@event', title: 'Existing notice', at: 1 }];
  const data = {
    items: [{ id: 'legacy@id', date: 20830102, type: 'task', text: 'Imported', done: false }],
    kv: {
      npc_occ: { 'legacy@id@20830102': 'd' },
      npc_snooze: { 'legacy@id@20830102': { at: 20, n: 2 } },
      npc_fired: ['legacy@id@20830102@event'],
      npc_notif: [null, { id: 'legacy@id', key: 'legacy@id@20830102@event', title: 'Imported notice', at: 2 }],
    },
    ls: {}, panchang: [],
  };
  await app.importBackupData(data);
  const imported = app.IT.find(item => item.text === 'Imported');
  assert.ok(imported);
  assert.notEqual(String(imported.id), 'legacy@id');
  assert.equal(app.OCC['1@20830101'], 's');
  assert.equal(app.OCC[`${imported.id}@20830102`], 'd');
  assert.equal(app.SNOOZE['1@20830101'].n, 1);
  assert.equal(app.SNOOZE[`${imported.id}@20830102`].n, 2);
  assert.ok(app.FIRED.has('1@20830101@event'));
  assert.ok(app.FIRED.has(`${imported.id}@20830102@event`));
  assert.equal(app.NOTIF.length, 2);
  assert.equal(app.NOTIF.some(entry => entry && entry.key === `${imported.id}@20830102@event`), true);
  assert.equal(app.NOTIF.some(entry => !entry), false);
});

test('IndexedDB full restore replaces stale items and restores all stores', async () => {
  const { app } = fresh({ indexedDB: true });
  await app.init();
  assert.ok(app.DB, 'IndexedDB initialization failed');
  await app.addItem({ date: 20830101, type: 'note', text: 'original' });
  await app.putKv('npc_bud', { Food: 25 });
  await app.savePanchang([{ date: 20830101, y: 2083, m: 1, d: 1, ym: 208301,
    ad: '2026-04-14', wd: 2, t: 'Tithi', f: 'Festival', h: 1 }]);
  const snapshot = await app.backupData(false);
  await app.addItem({ date: 20830102, type: 'note', text: 'stale' });
  await app.replaceBackupData(snapshot);
  const storedItems = await app.rq(app.txStore('items').getAll());
  const storedKv = await app.rq(app.txStore('kv').getAll());
  const storedDays = await app.rq(app.txStore('panchang').getAll());
  assert.equal(storedItems.length, 1);
  assert.equal(storedItems[0].text, 'original');
  assert.equal(storedKv.find(row => row.k === 'npc_bud').v.Food, 25);
  assert.equal(storedDays.length, 1);
  assert.equal(storedDays[0].f, 'Festival');
  app.DB.close();
});

test('PBKDF2 PINs survive reload and throttling persists', async () => {
  const { app, localStorage } = fresh();
  await app.pinSetHash('1234');
  assert.equal(app.PIN.conf.kdf, 'pbkdf2-v1');
  app.pinSave(); app.pinLoad();
  assert.equal(app.PIN.conf.kdf, 'pbkdf2-v1');
  assert.equal(await app.pinCheck('1234'), true);
  assert.equal(await app.pinCheck('9999'), false);
  app.PIN.tries = 2; app.PIN.until = Date.now() + 10000; app.pinThrottleSave();
  app.PIN.tries = 0; app.PIN.until = 0; app.pinThrottleLoad();
  assert.equal(app.PIN.tries, 2);
  assert.ok(app.PIN.until > Date.now());
  assert.ok(localStorage.getItem('npc_pin_throttle'));
});

test('ICS export escapes legacy IDs and print marks completed tasks', () => {
  const { app, context, document } = fresh();
  app.IT = [{ id: '1\r\nX-INJECTED:yes', date: 20830101, type: 'task', text: 'Done task', done: true }];
  app.reidx();
  const ics = context.NPCal.buildICS({ task: true });
  const uid = ics.split('\r\n').find(line => line.startsWith('UID:'));
  assert.ok(uid.includes('\\nX-INJECTED:yes'));
  assert.equal(ics.split('\r\n').includes('X-INJECTED:yes'), false);

  context.addEventListener = () => {};
  context.print = () => {};
  context.NPCal.app.printMonth(2083, 1);
  const printed = document.getElementById('printArea').innerHTML;
  assert.ok(printed.includes('✓'));
  assert.ok(printed.includes('Done task'));
});

test('calendar totals count recurring and multi-day transactions once', () => {
  const { app } = fresh();
  app.IT = [
    { id: 1, date: 20830101, type: 'txn', kind: 'income', amount: 10, rec: 'daily' },
    { id: 2, date: 20830101, type: 'txn', kind: 'expense', amount: 3, endDate: 20830103 },
  ];
  app.reidx();
  const total = app.cvSumRange(20830101, 20830103);
  assert.equal(total.inc, 30);
  assert.equal(total.ex, 9);
});

test('native reminders request public lock-screen visibility and high importance', () => {
  const { app } = fresh();
  const at = new Date(Date.now() + 60000);
  const options = app.nativeOptions('reminder-key', 'Title', 'Body', 'reminder-key', at);
  assert.equal(options.androidLockscreen, true);
  assert.equal(options.androidChannelImportance, 'IMPORTANCE_HIGH');
  assert.equal(options.androidAllowWhileIdle, true);
  assert.equal(options.androidAlarmType, 'RTC_WAKEUP');
  assert.equal(options.trigger.at.getTime(), at.getTime());
  assert.equal(options.data.npcal, true);
});

test('notification banner only appears when permission is undecided', () => {
  const { app, context, document } = fresh();
  let requests = 0;
  context.Notification = {
    permission: 'denied',
    requestPermission() { requests++; return Promise.resolve('granted'); },
  };
  app.updateNotifBanner();
  assert.equal(document.getElementById('notifBanner').hidden, true);
  context.Notification.permission = 'default';
  app.updateNotifBanner();
  assert.equal(document.getElementById('notifBanner').hidden, false);
  assert.equal(requests, 0, 'rendering the banner must not request permission');
  context.Notification.permission = 'granted';
  app.updateNotifBanner();
  assert.equal(document.getElementById('notifBanner').hidden, true);
});

test('reminder entry saving does not automatically request notification permission', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const requests = source.match(/Notification\.requestPermission\(/g) || [];
  assert.equal(requests.length, 1, 'only the explicit Enable action should request permission');
  assert.match(source, /async function askPerm\(\)[\s\S]*Notification\.requestPermission\(/);
});

test('service worker bypasses APIs below a repository scope', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const listeners = {}; let matches = 0; let fetched;
  const context = vm.createContext({
    URL, Request, console,
    self: { location: { href: 'https://example.test/repo/sw.js', origin: 'https://example.test' },
      registration: { scope: 'https://example.test/repo/' },
      addEventListener(name, fn) { listeners[name] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: { open: async () => ({ addAll: async () => {}, put: async () => {} }), keys: async () => [],
      match: async () => { matches++; }, delete: async () => true },
    fetch: async request => { fetched = request; return { ok: true, clone() { return this; } }; },
  });
  vm.runInContext(source, context);
  let response;
  listeners.fetch({ request: new Request('https://example.test/repo/api/backup/latest'), respondWith(value) { response = value; } });
  await response;
  assert.equal(matches, 0);
  assert.equal(fetched.cache, 'no-store');
});

test('service worker never reads or writes Cache Storage for backup APIs', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const listeners = {}; let matches = 0; let fetched;
  const cache = { addAll: async () => {}, put: async () => {} };
  const context = vm.createContext({
    URL, Request, console,
    self: { location: { href: 'https://example.test/sw.js', origin: 'https://example.test' },
      addEventListener(name, fn) { listeners[name] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: { open: async () => cache, keys: async () => [], match: async () => { matches++; }, delete: async () => true },
    fetch: async request => { fetched = request; return { ok: true, clone() { return this; } }; },
  });
  vm.runInContext(source, context);
  let response;
  listeners.fetch({ request: new Request('https://example.test/api/backup/latest'), respondWith(value) { response = value; } });
  await response;
  assert.equal(matches, 0);
  assert.equal(fetched.cache, 'no-store');
});
