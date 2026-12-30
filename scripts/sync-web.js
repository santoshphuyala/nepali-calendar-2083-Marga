#!/usr/bin/env node
'use strict';

/* Keep generated native/desktop copies identical to the canonical web app. */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const files = [
  'index.html', 'sw.js', 'manifest.webmanifest', 'xlsx.full.min.js',
  'icon-192.png', 'icon-512.png', 'icon.svg',
];
const destinations = ['app-android/www', 'app-desktop/ui'];
const check = process.argv.includes('--check');
const failures = [];

function copy(relative, destination) {
  const source = path.join(root, relative);
  const target = path.join(root, destination, relative);
  if (check) {
    if (!fs.existsSync(target) || !fs.readFileSync(source).equals(fs.readFileSync(target))) {
      failures.push(`${destination}/${relative} is stale`);
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

for (const destination of destinations) {
  for (const relative of files) copy(relative, destination);
}
const standalone = 'final Nepali Calendar (BS_AD).html';
if (check) {
  const target = path.join(root, standalone);
  if (!fs.existsSync(target) || !fs.readFileSync(path.join(root, 'index.html')).equals(fs.readFileSync(target))) {
    failures.push(`${standalone} is stale`);
  }
} else {
  fs.copyFileSync(path.join(root, 'index.html'), path.join(root, standalone));
}

if (failures.length) {
  console.error(failures.join('\n'));
  console.error('Run: node scripts/sync-web.js');
  process.exit(1);
}
console.log(check ? 'Packaged web copies are synchronized.' : 'Synchronized Android, desktop, and standalone web copies.');
