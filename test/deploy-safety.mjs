// 部署安全语义：指纹校验接线、journal 墓碑、删除分支与站点级联
// 只写 test/tmp-deploy-safety 临时目录，不触碰真实 Agent 配置
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./tmp-deploy-safety/', import.meta.url));
process.env.RELAYHUB_DATA = ROOT;

const { sha256, journalAppend, journalList, readText } = await import('../src/main/services/fsutils.js');
const { createStore, cliCrypto } = await import('../src/main/services/store.js');
const { createDeployService } = await import('../src/main/services/deploy.js');
const { createServices } = await import('../src/main/services/index.js');
const { readBook, writeBook } = await import('../src/main/services/pricebook.js');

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

function journalLines(dataDir) {
  const text = readTextSync(path.join(dataDir, 'journal.jsonl'));
  return text ? text.trim().split('\n').filter(Boolean) : [];
}

function readTextSync(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

/* ---------------- A. 写前指纹校验（applyOps） ---------------- */

await test('applyOps：preSha 与磁盘不一致时拒绝覆盖，且不留备份/日志', async () => {
  const { applyOps } = await import('../src/main/services/writeOps.js');
  const dir = dirOf('stale-sha');
  const target = path.join(dir, 'config.toml');
  fs.writeFileSync(target, 'A = 1\n');
  const backupRoot = path.join(dir, 'backups');
  const err = await applyOps({
    dataDir: dir,
    backupRoot,
    agentId: 'codex',
    journalTag: 't',
    ops: [{ path: target, text: 'A = 2\n', preSha: sha256('A = 999\n') }],
  }).then(() => null, (e) => e);
  assert.ok(err, '指纹不一致却写成功了');
  assert.equal(err.code, 'E_CONCURRENT_MODIFY');
  assert.equal(readTextSync(target), 'A = 1\n', '外部修改的文件被覆盖了');
  assert.equal(journalLines(dir).length, 0, '失败时不应写事务日志');
  const bdir = path.join(backupRoot, 'codex');
  assert.ok(!fs.existsSync(bdir) || fs.readdirSync(bdir).length === 0, '失败时不应产生备份');
});

await test('applyOps：expectAbsent 时目标文件被抢先创建 → 拒绝（不覆盖新文件）', async () => {
  const { applyOps } = await import('../src/main/services/writeOps.js');
  const dir = dirOf('expect-absent');
  const target = path.join(dir, 'auth.json');
  fs.writeFileSync(target, '{"created":"by-other-process"}');
  const err = await applyOps({
    dataDir: dir,
    backupRoot: path.join(dir, 'backups'),
    agentId: 'codex',
    journalTag: 't',
    ops: [{ path: target, text: '{"ours":true}', preSha: null, expectAbsent: true }],
  }).then(() => null, (e) => e);
  assert.ok(err, '目标文件已存在却仍然新建成功');
  assert.equal(err.code, 'E_CONCURRENT_MODIFY');
  assert.equal(readTextSync(target), '{"created":"by-other-process"}');
});

await test('applyOps：正常写入登记 id / preSha / postSha / 备份，且备份内容为旧值', async () => {
  const { applyOps } = await import('../src/main/services/writeOps.js');
  const dir = dirOf('happy');
  const target = path.join(dir, 'config.toml');
  fs.writeFileSync(target, 'A = 1\n');
  const written = await applyOps({
    dataDir: dir,
    backupRoot: path.join(dir, 'backups'),
    agentId: 'codex',
    journalTag: 'apply:e1',
    ops: [{ path: target, text: 'A = 2\n', preSha: sha256('A = 1\n') }],
  });
  assert.equal(written.length, 1);
  assert.equal(written[0].action, 'write');
  assert.equal(readTextSync(target), 'A = 2\n');
  const [rec] = journalLines(dir).map((l) => JSON.parse(l));
  assert.ok(rec.id, '事务日志缺少 id');
  assert.equal(rec.preSha, sha256('A = 1\n'));
  assert.equal(rec.postSha, sha256('A = 2\n'));
  assert.equal(rec.undone, false);
  assert.equal(rec.agent, 'codex');
  assert.equal(rec.tag, 'apply:e1');
  assert.ok(rec.backupPath && fs.existsSync(rec.backupPath), '缺少备份文件');
  assert.equal(readTextSync(rec.backupPath), 'A = 1\n');
});

await test('applyOps：deleteFile 分支删除文件并保留可撤销备份', async () => {
  const { applyOps } = await import('../src/main/services/writeOps.js');
  const dir = dirOf('delete-op');
  const target = path.join(dir, 'legacy.json');
  fs.writeFileSync(target, '{"old":true}');
  const written = await applyOps({
    dataDir: dir,
    backupRoot: path.join(dir, 'backups'),
    agentId: 'codex',
    journalTag: 'remove:e1',
    ops: [{ path: target, deleteFile: true, preSha: sha256('{"old":true}') }],
  });
  assert.equal(written[0].action, 'delete');
  assert.ok(!fs.existsSync(target), '文件应被删除');
  const [rec] = journalLines(dir).map((l) => JSON.parse(l));
  assert.equal(rec.op, 'delete');
  assert.equal(rec.postSha, null);
  assert.ok(rec.backupPath && fs.existsSync(rec.backupPath), '删除也应留备份');
  assert.equal(readTextSync(rec.backupPath), '{"old":true}');
});

/* ---------------- B. 撤销不得丢历史（墓碑追加） ---------------- */

await test('205 条日志后撤销：只追加墓碑，历史 205 条一条不丢', async () => {
  const dir = dirOf('journal-tombstone');
  const target = path.join(dir, 'live.txt');
  const pre = 'PRE-CONTENT\n';
  const post = 'POST-CONTENT\n';
  fs.writeFileSync(target, post);
  const bdir = path.join(dir, 'backups', 'codex');
  fs.mkdirSync(bdir, { recursive: true });
  const backup = path.join(bdir, 'live.txt.20260101-000000-000.bak');
  fs.writeFileSync(backup, pre);
  for (let i = 1; i <= 205; i += 1) {
    await journalAppend(dir, {
      id: `j${String(i).padStart(3, '0')}`,
      at: new Date().toISOString(),
      agent: 'codex',
      tag: `t${i}`,
      path: target,
      preSha: sha256(pre),
      postSha: sha256(post),
      backupPath: backup,
      op: 'write',
      undone: false,
    });
  }
  const store = createStore(dir, cliCrypto());
  const deploy = createDeployService({ store, dataDir: dir, backupRoot: path.join(dir, 'backups') });
  const res = await deploy.undo();
  assert.equal(res.ok, true, `撤销失败：${res.message ?? ''}`);
  assert.equal(readTextSync(target), pre, '文件未回滚');

  const lines = journalLines(dir);
  assert.equal(lines.length, 206, `撤销把日志整文件重写了（期望 205+1 条墓碑，实际 ${lines.length} 条）`);
  assert.ok(lines[0].includes('j001'), '最老的历史记录被丢弃了');
  const list = await journalList(dir, 500);
  assert.equal(list.filter((r) => r.type !== 'undo').length, 205, '历史记录条数变了');
  assert.equal(list.find((r) => r.id === 'j205')?.undone, true, '墓碑未体现在 undone 标记上');

  const again = await deploy.undo();
  assert.notEqual(again.undone?.id, 'j205', '同一条记录被撤销了两次');
});

/* ---------------- C. 删除入口必须识别解析失败 ---------------- */

await test('deploy.remove：目标配置解析失败时明确报错，且入口保留', async () => {
  const dir = dirOf('bad-toml');
  const agentDir = path.join(dir, 'codex');
  fs.mkdirSync(agentDir, { recursive: true });
  const services = await createServices({ dataDir: dir, cryptoProvider: cliCrypto() }).load();
  const { station, keyId } = await services.stations.addKey({ baseUrl: 'https://bad.example.test', name: '坏站', key: 'sk-BADTOML-1234567890' });
  const r = await services.deploy.deploy({ agentId: 'codex', stationId: station.id, keyId, model: 'gpt-5.1', overrideDir: agentDir });
  // 模拟用户手改坏了文件
  fs.writeFileSync(path.join(agentDir, 'config.toml'), 'model = [oops\n[[[\n');
  const err = await services.deploy.remove('codex', r.entry.id).then(() => null, (e) => e);
  assert.ok(err, '解析失败时 remove 静默成功了（路由没剥离却删了入口）');
  assert.match(String(err.message), /解析失败|手工检查|parseError/);
  assert.ok(
    services.store.agentState('codex').entries.some((e) => e.id === r.entry.id),
    '写入失败却把入口登记删掉了',
  );
  const doc = readTextSync(path.join(agentDir, 'config.toml'));
  assert.equal(doc, 'model = [oops\n[[[\n', '坏文件不应被改动');
});

/* ---------------- D. 删除站点必须级联 ---------------- */

await test('stations.remove：被入口引用且未确认 → 拒绝并回传影响数', async () => {
  const dir = dirOf('cascade-guard');
  const agentDir = path.join(dir, 'claude');
  fs.mkdirSync(agentDir, { recursive: true });
  const services = await createServices({ dataDir: dir, cryptoProvider: cliCrypto() }).load();
  const { station, keyId } = await services.stations.addKey({ baseUrl: 'https://cascade.example.test', name: '级联站', key: 'sk-CASCADE-1234567890' });
  await services.deploy.deploy({ agentId: 'claude', stationId: station.id, keyId, model: 'claude-x', overrideDir: agentDir });
  const err = await services.stations.remove(station.id).then(() => null, (e) => e);
  assert.ok(err, '有入口引用时仍直接删站（配置里留下悬挂路由）');
  assert.equal(err.code, 'E_STATION_IN_USE');
  assert.equal(err.affected, 1);
  assert.ok(services.store.findStation(station.id), '未确认就删了站点');
  assert.equal(services.store.agentState('claude').entries.length, 1, '未确认就删了入口');
});

await test('stations.remove：confirm 后剥配置 + 删入口 + 清价格库', async () => {
  const dir = dirOf('cascade-confirm');
  const agentDir = path.join(dir, 'claude');
  fs.mkdirSync(agentDir, { recursive: true });
  const services = await createServices({ dataDir: dir, cryptoProvider: cliCrypto() }).load();
  const { station, keyId } = await services.stations.addKey({ baseUrl: 'https://cascade2.example.test', name: '级联站2', key: 'sk-CASCADE2-1234567890' });
  await services.deploy.deploy({ agentId: 'claude', stationId: station.id, keyId, model: 'claude-x', overrideDir: agentDir });
  await writeBook(dir, {
    version: 1,
    updatedAt: null,
    stations: { [station.id]: { id: station.id, name: station.name, protocol: 'generic', entries: [], entryCount: 0 } },
  });

  const res = await services.stations.remove(station.id, { confirm: true });
  assert.equal(res.affected, 1);
  assert.equal(services.store.findStation(station.id), null, '站点未删除');
  assert.equal(services.store.agentState('claude').entries.length, 0, '入口未级联删除');
  const doc = JSON.parse(readTextSync(path.join(agentDir, 'settings.json')) ?? '{}');
  assert.ok(!doc.env?.ANTHROPIC_AUTH_TOKEN, 'Agent 配置里的路由没被剥离（悬挂 Key）');
  const book = await readBook(dir);
  assert.equal(book.stations[station.id], undefined, '价格库里的站点数据未清理');

  // 再次删除：不存在时应是幂等的 ok=false 而不是抛错
  const again = await services.stations.remove(station.id, { confirm: true });
  assert.equal(again.ok, false);
});

console.log(failed ? `\nDEPLOY-SAFETY 失败 ${failed} 项` : '\nDEPLOY-SAFETY OK — 指纹/日志/删除语义全部通过');
process.exit(failed ? 1 : 0);
