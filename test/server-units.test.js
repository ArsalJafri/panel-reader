import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectionOf, isPublicAddress } from '../server/address.js';
import { detectCharset } from '../server/charset.js';
import { readConfig } from '../server/config.js';
import { parseLink } from '../server/outbound.js';
import { createPasses } from '../server/pass.js';
import { createAllowance, Limit } from '../server/limit.js';
import { openStore } from '../server/store.js';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'panel-reader-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('addresses on the open internet are public', () => {
  for (const address of [
    '93.184.216.34', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1',
    '198.20.0.1', '223.255.255.255', '2606:4700::1111', '2a00:1450:4001:82a::200e',
    '::ffff:93.184.216.34', '64:ff9b::5db8:d822',
  ]) assert.equal(isPublicAddress(address), true, address);
});

test('private, local, reserved and disguised addresses are not public', () => {
  for (const address of [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '100.64.0.1', '100.100.100.200', '127.0.0.1', '127.9.9.9',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.192', '192.168.1.1', '198.18.0.1',
    '224.0.0.1', '255.255.255.255', '168.63.129.16',
    '::', '::1', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fe80::1%en0', 'fec0::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:10.0.0.1', '::127.0.0.1',
    '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:7f00:1::', '2001::1',
    '2001:db8::1', '100::1', 'not-an-address', '',
  ]) assert.equal(isPublicAddress(address), false, address);
});

test('every spelling of an IPv4 host is normalised before the check', () => {
  for (const host of ['2130706433', '0177.0.0.1', '0x7f.1', '0x7f000001', '127.1', '①②⑦.0.0.1']) {
    assert.equal(parseLink(`http://${host}/`).hostname, '127.0.0.1', host);
  }
});

test('charset is found in the order browsers use', () => {
  const html = (text) => Buffer.from(text, 'latin1');
  assert.equal(detectCharset('text/html; charset="Shift_JIS"', html('<meta charset=utf-8>')), 'shift_jis');
  assert.equal(detectCharset('text/html; charset=euc-kr', Buffer.from('\ufeffx')), 'utf-8');
  assert.equal(detectCharset('text/html', html('<meta charset="gbk">')), 'gbk');
  assert.equal(detectCharset(null, html('<META http-equiv=x content="text/html; charset=EUC-JP">')), 'euc-jp');
  assert.equal(detectCharset('text/html; charset=nonsense', html('<meta charset=big5>')), 'big5');
  assert.equal(detectCharset('text/html', html('<!-- <meta charset=big5> --><meta charset=utf-16>')), 'utf-8');
  assert.equal(detectCharset('text/html', Buffer.from('é')), 'utf-8');
  assert.equal(detectCharset('text/html', html('caf\xe9')), 'windows-1252');
});

test('wrong guesses are limited and forgiven slowly', () => {
  let time = 1_000_000;
  const limit = new Limit({ burst: 3, refillMs: 1000, now: () => time });
  for (let i = 0; i < 3; i += 1) { limit.check(); limit.count(); }
  assert.throws(() => limit.check(), { status: 429, code: 'slow-down', headers: { 'retry-after': '1' } });
  time += 1000;
  limit.check();
  limit.count();
  assert.throws(() => limit.check(), { status: 429 });
  time += 60_000;
  for (let i = 0; i < 3; i += 1) { limit.check(); limit.count(); }
  assert.throws(() => limit.check(), { status: 429 });
});

test('the allowance is new every day', () => {
  let time = Date.UTC(2026, 0, 1, 23);
  const allowance = createAllowance({ bytesPerDay: 100, linksPerDay: 1, now: () => time });
  allowance.keepLink('a');
  assert.throws(() => allowance.keepLink('a'), { status: 429, code: 'links-used' });
  allowance.page('a');
  allowance.spend(100);
  assert.throws(() => allowance.page('b'), { status: 429, code: 'busy-today' });
  time += 60 * 60 * 1000;
  allowance.page('b');
  allowance.keepLink('a');
});

test('a pass runs out, and dies with the passcode', () => {
  let time = 1_000_000;
  const passes = createPasses('a-long-enough-passcode', { now: () => time });
  const pass = passes.issue('https://www.comics.test/one', 1000);
  for (const url of ['https://comics.test/two', 'http://read.comics.test/']) assert.ok(passes.covers(pass, url), url);
  assert.ok(!passes.covers(pass, 'https://notcomics.test/'));
  assert.ok(!passes.covers(undefined, 'https://comics.test/'));
  assert.ok(!createPasses('another-long-passcode', { now: () => time }).covers(pass, 'https://comics.test/'));
  time += 1000;
  assert.ok(!passes.covers(pass, 'https://comics.test/two'));
});

test('one connection is one address, or one /64', () => {
  assert.equal(connectionOf('1.2.3.4'), '1.2.3.4');
  assert.equal(connectionOf('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(connectionOf('2001:db8:1:2::9'), connectionOf('2001:db8:1:2:ffff:1:2:3'));
  assert.notEqual(connectionOf('2001:db8:1:2::9'), connectionOf('2001:db8:1:3::9'));
  assert.equal(connectionOf('made up'), 'unknown');
});

test('configuration needs a long passcode and a sane port', () => {
  assert.throws(() => readConfig({}), /PASSCODE.*16/);
  assert.throws(() => readConfig({ PASSCODE: 'x'.repeat(15) }), /PASSCODE/);
  assert.throws(() => readConfig({ PASSCODE: 'x'.repeat(16), PORT: 'http' }), /PORT/);
  const config = readConfig({ PASSCODE: 'x'.repeat(16) });
  assert.equal(config.port, 8787);
  assert.match(config.dataDir, /\/data$/);
});

test('setup writes a private file once and never shows the passcode', async (t) => {
  const file = join(await tempDir(t), 'settings');
  const script = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
  const run = () => new Promise((resolve) => {
    execFile(process.execPath, [script, file], (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, output: stdout + stderr });
    });
  });

  const first = await run();
  const written = await readFile(file, 'utf8');
  assert.match(written, /^PASSCODE=([0-9a-hjkmnp-tv-z]{5}-){3}[0-9a-hjkmnp-tv-z]{5}\n$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(first.code, 0);
  assert.ok(first.output.includes(file));
  assert.ok(!first.output.includes(written.trim().split('=')[1]));

  assert.equal((await run()).code, 1);
  assert.equal(await readFile(file, 'utf8'), written);
});

test('the database keeps its version and refuses a newer one', async (t) => {
  const dir = await tempDir(t);
  openStore(dir).close();
  openStore(dir).close();
  const db = new DatabaseSync(join(dir, 'panel-reader.db'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  db.exec('PRAGMA user_version = 99');
  db.close();
  assert.throws(() => openStore(dir), /newer version/);
});
