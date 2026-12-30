'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { Blob } = require('node:buffer');

function makeElement(id = '') {
  const target = {
    id, style: {}, dataset: {}, hidden: false, value: '', checked: false,
    innerHTML: '', textContent: '', files: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, addEventListener() {},
    removeEventListener() {}, appendChild() {}, remove() {}, click() {}, focus() {},
    scrollIntoView() {}, select() {}, closest() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getContext() { return null; },
  };
  return new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property];
      return undefined;
    },
    set(object, property, value) { object[property] = value; return true; },
  });
}

function makeStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key(index) { return [...data.keys()][index] || null; },
    getItem(key) { return data.has(String(key)) ? data.get(String(key)) : null; },
    setItem(key, value) { data.set(String(key), String(value)); },
    removeItem(key) { data.delete(String(key)); },
    clear() { data.clear(); },
  };
}

function loadApp(options = {}) {
  const filename = path.join(__dirname, '..', 'index.html');
  const html = fs.readFileSync(filename, 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(script => script.includes('window.NPCal='));
  if (scripts.length !== 1) throw new Error('Could not isolate the app script');
  let script = scripts[0];
  const initMarker = 'init().then(()=>{';
  if (!script.includes(initMarker)) throw new Error('Could not find startup marker');
  const exposure = `
globalThis.__test={
  get IT(){return IT},set IT(v){IT=v},get DB(){return DB},set DB(v){DB=v},
  get H(){return H},set H(v){H=v},get OV(){return OV},set OV(v){OV=v},
  get SL(){return SL},set SL(v){SL=v},get PM(){return PM},set PM(v){PM=v},
  get SYNC(){return SYNC},set SYNC(v){SYNC=v},get AUTO(){return AUTO},set AUTO(v){AUTO=v},
  get OCC(){return OCC},set OCC(v){OCC=v},get BUD(){return BUD},set BUD(v){BUD=v},
  get NOTIF(){return NOTIF},set NOTIF(v){NOTIF=v},get SNOOZE(){return SNOOZE},set SNOOZE(v){SNOOZE=v},
  get FIRED(){return FIRED},set FIRED(v){FIRED=new Set(v)},get LAST(){return LAST},set LAST(v){LAST=v},
  get SHOWBAR(){return SHOWBAR},set SHOWBAR(v){SHOWBAR=v},get PIN(){return PIN},
  backupData,backupPayload,backupEnvelope,importBackupData,replaceBackupData,
  itemRow,esc,sig,addItem,merge,normalizeItem,cleanCat,catName,
  pinSetHash,pinCheck,pinLoad,pinSave,pinThrottleSave,pinThrottleLoad,
  init,openDb,writeTx,txStore,rq,putKv,savePanchang,reidx,cvSumRange,
  nativeOptions,nativeDate,nativePlugin,syncNativeReminders,updateNotifBanner,permState,
  bsTs,shiftBs,dk,bsStr
};`;
  script = script.replace(initMarker, exposure + '\nif(false)' + initMarker);

  const elements = new Map();
  const document = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); },
    querySelector() { return null; }, querySelectorAll() { return []; },
    createElement(tag) { return makeElement(tag); }, addEventListener() {},
    removeEventListener() {}, execCommand() { return true; },
  };
  document.documentElement = makeElement('html');
  document.body = makeElement('body');
  const localStorage = makeStorage();
  const location = { protocol: 'http:', host: 'example.test', search: '', hash: '', reload() {} };
  const navigator = { onLine: true };
  let idb = null, idbKeyRange = null;
  if (options.indexedDB) {
    const fake = require('../app-android/node_modules/fake-indexeddb');
    idb = new fake.IDBFactory();
    idbKeyRange = fake.IDBKeyRange;
  }
  const context = vm.createContext({
    console, document, localStorage, location, navigator,
    window: null, self: null, globalThis: null,
    URL, URLSearchParams, Blob, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    crypto: webcrypto, matchMedia: () => ({ matches: false }),
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    fetch: async () => ({ ok: false }), indexedDB: idb, IDBKeyRange: idbKeyRange,
    screen: { availWidth: 1200, availHeight: 800 },
  });
  context.window = context;
  context.self = context;
  context.globalThis = context;
  context.matchMedia = context.matchMedia;
  vm.runInContext(script, context, { filename: 'index-inline.js' });
  return { app: context.__test, context, localStorage, document };
}

module.exports = { loadApp, makeStorage, makeElement };
