'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const assets = ['index.html', 'sw.js', 'manifest.webmanifest', 'xlsx.full.min.js',
  'icon-192.png', 'icon-512.png', 'icon.svg'];

test('native and desktop web assets have no stale copies', () => {
  for (const directory of ['app-android/www', 'app-desktop/ui']) {
    for (const asset of assets) {
      assert.ok(fs.readFileSync(path.join(root, asset)).equals(
        fs.readFileSync(path.join(root, directory, asset))), `${directory}/${asset}`);
    }
  }
  assert.ok(fs.readFileSync(path.join(root, 'index.html')).equals(
    fs.readFileSync(path.join(root, 'final Nepali Calendar (BS_AD).html'))));
});

test('the unused conflicting calendar table is not shipped', () => {
  assert.equal(fs.existsSync(path.join(root, 'bs_cal_data.js')), false);
});

test('Android workflow signs and verifies a release APK instead of uploading a debug APK', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/android.yml'), 'utf8');
  assert.match(workflow, /npx cordova build android --release -- --packageType=apk/);
  assert.match(workflow, /zipalign/);
  assert.match(workflow, /apksigner/);
  assert.match(workflow, /nepali-calendar-signed-apk/);
  assert.doesNotMatch(workflow, /app-debug\.apk|nepali-calendar-debug-apk|build debug APK/);
  assert.doesNotMatch(workflow, /^\s+pull_request:/m);
});

test('both Android workflows emit APKs with increasing CI version codes', () => {
  for (const file of ['.github/workflows/android.yml', '.github/workflows/build-and-sign.yml']) {
    const workflow = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(workflow, /npx cordova build android --release -- --packageType=apk --versionCode=/);
    assert.ok(workflow.includes('VERSION_CODE=$(( $(date +%s) - 1700000000 ))'), file);
  }
  const universal = fs.readFileSync(path.join(root, '.github/workflows/build-and-sign.yml'), 'utf8');
  assert.match(universal, /--packageType=bundle --versionCode=/);
});
