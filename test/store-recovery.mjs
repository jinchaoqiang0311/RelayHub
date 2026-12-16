// 存储兜底：坏文件不得让应用启动失败；能回退备份就回退，彻底损坏则进只读态
// 只写 test/tmp-store-recovery 临时目录
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./tmp-store-recovery/', import.meta.url));
process.env.RELAYHUB_DATA = ROOT;

const { createStore, cliCrypto } = await import('../src/main/services/store.js');
const { createServices } = await import('../src/main/services/index.js');

let failed = 0;
const ok = (m) => console.log(`ok    ${m}`);
const fail = (m) => { failed += 1; console.log(`FAIL  ${m}`); };
async function test(name, fn) {
  try { await fn(); ok(name); }
  catch (err) { fail(`${name} → ${err.message}`); }
}

function dirOf(name) {
  const d = path.join(ROOT, name);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const purge = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('store.'));

await test('无 store.json：全新空状态、可写、readOnly=false', async () => {
  const dir = dirOf('fresh');
  const store = createStore(dir, cliCrypto());
  const r = await store.load();
  assert.equal(r.ok, true);
  assert.equal(r.recoveredFrom ?? null, null);
  assert.equal(store.readOnly, false);
  store.addStation({ id: 's1', name: '新站', baseUrl: 'https://a.test' });
  await store.save();
  assert.ok(read(path.join(dir, 'store.json')).includes('新站'));
});

await test('save 时轮转 store.json.bak（内容为上一版）', async () => {
  const dir = dirOf('rotate');
  const store = createStore(dir, cliCrypto());
  await store.load();
  store.addStation({ id: 's1', name: '第一版', baseUrl: 'https://a.test' });
  await store.save();
  store.addStation({ id: 's2', name: '第二版', baseUrl: 'https://b.test' });
  await store.save();
  const bak = read(path.join(dir, 'store.json.bak'));
  assert.ok(bak, '没有生成 store.json.bak');
  const doc = JSON.parse(bak);
  assert.deepEqual(doc.stations.map((s) => s.id), ['s1'], 'bak 内容不是上一版快照');
});

await test('主文件损坏 → 回退 bak、坏文件留证、数据可读且随后可正常保存', async () => {
  const dir = dirOf('recover-bak');
  const store = createStore(dir, cliCrypto());
  await store.load();
  store.addStation({ id: 's1', name: '可恢复站', baseUrl: 'https://a.test' });
  await store.save();
  store.state.settings.lowBalanceUsd = 7;
  await store.save(); // 生成 bak
  fs.writeFileSync(path.join(dir, 'store.json'), '{ 这不是 JSON');

  const store2 = createStore(dir, cliCrypto());
  const r = await store2.load();
  assert.equal(r.ok, true, '有可用 bak 时不应报错');
  assert.equal(r.recoveredFrom, 'bak');
  assert.equal(store2.readOnly, false);
  assert.equal(store2.findStation('s1')?.name, '可恢复站');
  assert.ok(purge(dir).some((n) => n.startsWith('store.corrupt-')), '坏文件未留证（应保存为 store.corrupt-<ts>.json）');

  await store2.save();
  const doc = JSON.parse(read(path.join(dir, 'store.json')));
  assert.equal(doc.stations[0].id, 's1', '恢复后保存失败');
});

await test('主文件与 bak 都坏 → 只读态：load 返回 E_STORE_CORRUPT，save 抛 E_STORE_READONLY', async () => {
  const dir = dirOf('both-corrupt');
  fs.writeFileSync(path.join(dir, 'store.json'), 'not-json-main');
  fs.writeFileSync(path.join(dir, 'store.json.bak'), 'not-json-bak');
  const store = createStore(dir, cliCrypto());
  const r = await store.load();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_STORE_CORRUPT');
  assert.equal(store.readOnly, true);
  assert.ok(r.corruptPaths?.length >= 2, '应回传坏文件位置便于用户手工修复');
  const err = await store.save().then(() => null, (e) => e);
  assert.ok(err, '只读态竟然保存成功了（会覆盖掉用户唯一的数据）');
  assert.equal(err.code, 'E_STORE_READONLY');
  assert.equal(read(path.join(dir, 'store.json')), 'not-json-main', '只读态不应改动坏文件');
});

await test('主文件被外部改坏时，save 不得用坏内容覆盖好 bak', async () => {
  const dir = dirOf('bak-guard');
  const store = createStore(dir, cliCrypto());
  await store.load();
  store.addStation({ id: 's1', name: '保住我', baseUrl: 'https://a.test' });
  await store.save();
  store.addStation({ id: 's2', name: '第二站', baseUrl: 'https://b.test' });
  await store.save(); // bak = 含 s1 的好快照
  fs.writeFileSync(path.join(dir, 'store.json'), 'garbage-from-external');
  store.addStation({ id: 's3', name: '第三站', baseUrl: 'https://c.test' });
  await store.save();
  const bak = JSON.parse(read(path.join(dir, 'store.json.bak')));
  assert.ok(bak.stations.some((s) => s.id === 's1'), 'bak 被坏内容覆盖，最后一个可恢复快照丢了');
});

await test('services 层：损坏数据目录不影响创建服务，readOnly 透出', async () => {
  const dir = dirOf('services-corrupt');
  fs.writeFileSync(path.join(dir, 'store.json'), '{ broken');
  fs.writeFileSync(path.join(dir, 'store.json.bak'), '{ broken too');
  const services = await createServices({ dataDir: dir, cryptoProvider: cliCrypto() }).load();
  assert.equal(services.store.readOnly, true);
  assert.ok(!services.store.findStation('nope'));
});

console.log(failed ? `\nSTORE-RECOVERY 失败 ${failed} 项` : '\nSTORE-RECOVERY OK — 存储损坏可回退/只读降级');
process.exit(failed ? 1 : 0);
