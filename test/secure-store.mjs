// 加密域守卫：敏感字段必须密文落盘；非敏感字段（如定价分组名 key）不得被误加密
// 只写 test/tmp-secure-store 临时目录，不触碰真实 Agent 配置
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('./tmp-secure-store/', import.meta.url));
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

const SECRETS = {
  password: 'P@ssw0rd-XYZ',
  accessToken: 'ACCESS-TOKEN-XYZ',
  cookie: 'COOKIE-XYZ',
  sessionAccessToken: 'SESSION-AT-XYZ',
  refreshToken: 'REFRESH-RT-XYZ',
  sessionToken: 'SESSION-TK-XYZ',
  sessionApiKey: 'SESSION-AK-XYZ',
  key: 'sk-PLAINKEY-XYZ',
  rawKey: 'sk-RAWKEY-XYZ',
};

/** 造一份含全部敏感位置的 state */
function seed(store) {
  store.state.stations.push({
    id: 's1',
    name: '站A',
    baseUrl: 'https://a.example.test',
    protocol: 'newapi',
    username: 'u1',
    password: SECRETS.password,
    accessToken: SECRETS.accessToken,
    session: {
      cookie: SECRETS.cookie,
      accessToken: SECRETS.sessionAccessToken,
      refreshToken: SECRETS.refreshToken,
      token: SECRETS.sessionToken,
      apiKey: SECRETS.sessionApiKey,
      userId: 42,
    },
    keys: [{ id: 'k1', name: '主 Key', key: SECRETS.key, status: 1 }],
    // 分组名存在 key 字段里，绝不能当成密钥加密
    pricing: { models: [{ modelKey: 'gpt-5', rows: [{ key: '官方' }, { key: 'vip' }] }] },
    balance: { usd: 1.23 },
    todayUsage: { usd: 0.01 },
  });
  store.state.agents.claude = {
    currentEntryId: 'e1',
    entries: [{ id: 'e1', agentId: 'claude', name: '入口1', rawKey: SECRETS.rawKey, baseUrl: 'https://a.example.test' }],
  };
}

await test('敏感字段（station/keys[]/session/agents.entries[].rawKey）全部密文落盘', async () => {
  const dir = dirOf('cipher');
  const store = createStore(dir, cliCrypto());
  seed(store);
  await store.save();
  const text = fs.readFileSync(path.join(dir, 'store.json'), 'utf8');
  for (const [label, secret] of Object.entries(SECRETS)) {
    assert.ok(!text.includes(secret), `明文落盘：${label} = ${secret}`);
  }
});

await test('非敏感字段不被误加密（定价分组名 key、userId、余额保持原样）', async () => {
  const dir = dirOf('keep-plain');
  const store = createStore(dir, cliCrypto());
  seed(store);
  await store.save();
  const doc = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
  const rows = doc.stations[0].pricing.models[0].rows;
  assert.equal(rows[0].key, '官方', '分组名「官方」被加密了');
  assert.equal(rows[1].key, 'vip', '分组名「vip」被加密了');
  assert.equal(doc.stations[0].session.userId, 42);
  assert.deepEqual(doc.stations[0].balance, { usd: 1.23 });
  assert.equal(doc.stations[0].username, 'u1');
  assert.equal(doc.stations[0].keys[0].name, '主 Key');
  assert.equal(doc.stations[0].keys[0].status, 1);
  assert.equal(doc.version, 1, 'store.version 应保持 1（兼容旧文件）');
});

await test('加密往返：重新加载后全部敏感值可正确还原', async () => {
  const dir = dirOf('roundtrip');
  const store = createStore(dir, cliCrypto());
  seed(store);
  await store.save();
  const store2 = createStore(dir, cliCrypto());
  await store2.load();
  const s = store2.findStation('s1');
  assert.equal(s.password, SECRETS.password);
  assert.equal(s.accessToken, SECRETS.accessToken);
  assert.equal(s.session.cookie, SECRETS.cookie);
  assert.equal(s.session.accessToken, SECRETS.sessionAccessToken);
  assert.equal(s.session.refreshToken, SECRETS.refreshToken);
  assert.equal(s.session.token, SECRETS.sessionToken);
  assert.equal(s.session.apiKey, SECRETS.sessionApiKey);
  assert.equal(s.keys[0].key, SECRETS.key);
  assert.equal(store2.state.agents.claude.entries[0].rawKey, SECRETS.rawKey);
  assert.equal(store2.state.agents.claude.entries[0].name, '入口1');
});

await test('历史明文文件宽容读取，并在下次 save 时自动升级为密文', async () => {
  const dir = dirOf('legacy');
  const legacyDoc = {
    version: 1,
    stations: [{
      id: 's1',
      name: '旧站',
      baseUrl: 'https://old.example.test',
      password: SECRETS.password,
      session: { cookie: SECRETS.cookie, refreshToken: SECRETS.refreshToken },
      keys: [{ id: 'k1', name: '旧 Key', key: SECRETS.key }],
    }],
    agents: { claude: { currentEntryId: 'e1', entries: [{ id: 'e1', name: '旧入口', rawKey: SECRETS.rawKey }] } },
    settings: { backupKeep: 20 },
  };
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify(legacyDoc, null, 2));
  const store = createStore(dir, cliCrypto());
  await store.load(); // 明文不应导致报错
  const s = store.findStation('s1');
  assert.equal(s.password, SECRETS.password);
  assert.equal(s.keys[0].key, SECRETS.key);
  assert.equal(store.state.agents.claude.entries[0].rawKey, SECRETS.rawKey);
  await store.save();
  const text = fs.readFileSync(path.join(dir, 'store.json'), 'utf8');
  for (const [label, secret] of Object.entries(SECRETS)) {
    assert.ok(!text.includes(secret), `升级后仍为明文：${label}`);
  }
  const again = createStore(dir, cliCrypto());
  await again.load();
  assert.equal(again.findStation('s1').keys[0].key, SECRETS.key, '升级后仍可还原');
});

await test('空值 / null 敏感字段不加密封箱（避免噪音与体积膨胀）', async () => {
  const dir = dirOf('empty');
  const store = createStore(dir, cliCrypto());
  store.state.stations.push({ id: 's1', name: '空站', baseUrl: 'https://e.test', password: null, session: {}, keys: [] });
  await store.save();
  const doc = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
  assert.equal(doc.stations[0].password, null);
  assert.deepEqual(doc.stations[0].session, {});
  assert.deepEqual(doc.stations[0].keys, []);
});

await test('services 全链路：addKey 落盘的 Key 在磁盘上不可见', async () => {
  const dir = dirOf('services');
  const services = await createServices({ dataDir: dir, cryptoProvider: cliCrypto() }).load();
  await services.stations.addKey({ baseUrl: 'https://svc.example.test', name: '服务站', key: 'sk-SVC-SECRET-XYZ' });
  const text = fs.readFileSync(path.join(dir, 'store.json'), 'utf8');
  assert.ok(!text.includes('sk-SVC-SECRET-XYZ'), 'services 写入的 Key 仍是明文');
});

console.log(failed ? `\nSECURE-STORE 失败 ${failed} 项` : '\nSECURE-STORE OK — 加密域覆盖完整');
process.exit(failed ? 1 : 0);
