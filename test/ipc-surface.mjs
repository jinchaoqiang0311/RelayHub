// IPC 暴露面守卫：渲染层不得拿到会话/密码；设置页版本号必须来自 app.getVersion()
// 纯文件读取 + 纯函数测试，不需要 Electron
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main/main.cjs'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src/preload.cjs'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/app.js'), 'utf8');

let failed = 0;
const ok = (m) => console.log(`ok    ${m}`);
const fail = (m) => { failed += 1; console.log(`FAIL  ${m}`); };
async function test(name, fn) {
  try { await fn(); ok(name); }
  catch (err) { fail(`${name} → ${err.message}`); }
}

function preloadChannels() {
  const m = /const CHANNELS = new Set\(\[([\s\S]*?)\]\)/.exec(preloadSrc);
  assert.ok(m, 'preload 里找不到 CHANNELS 白名单');
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

/* ---------------- 站点视图收敛 ---------------- */

await test('toPublicStation：剔除 session/password/pricing/todayUsage，只给能力标志', async () => {
  const { toPublicStation } = await import('../src/main/services/view.js');
  const station = {
    id: 's1',
    name: '站A',
    baseUrl: 'https://a.example.test',
    protocol: 'newapi',
    username: 'u1',
    password: 'P@ss-XYZ',
    accessToken: 'ACCESS-XYZ',
    session: { cookie: 'COOKIE-XYZ', accessToken: 'AT-XYZ', refreshToken: 'RT-XYZ' },
    keys: [{ id: 'k1', name: '主 Key', key: 'sk-PLAINKEY-XYZ', status: 1 }],
    balance: { usd: 1.5 },
    warnings: [{ level: 'warn', text: '余额偏低' }],
    pricing: { models: [] },
    todayUsage: { usd: 0.01 },
    sessionInvalid: true,
    sessionError: '失效了',
  };
  const pub = toPublicStation(station);
  for (const k of ['session', 'password', 'accessToken', 'cookie', 'refreshToken', 'pricing', 'todayUsage']) {
    assert.ok(!(k in pub), `渲染层仍能拿到 ${k}`);
  }
  const text = JSON.stringify(pub);
  for (const secret of ['P@ss-XYZ', 'ACCESS-XYZ', 'COOKIE-XYZ', 'AT-XYZ', 'RT-XYZ', 'sk-PLAINKEY-XYZ']) {
    assert.ok(!text.includes(secret), `渲染层仍能拿到明文：${secret}`);
  }
  assert.equal(pub.hasPassword, true);
  assert.equal(pub.hasSession, true);
  assert.equal(pub.keys[0].name, '主 Key', 'Key 名称应保留');
  assert.ok(pub.keys[0].key.includes('…'), 'Key 应打码展示');
  assert.equal(pub.balance.usd, 1.5, '余额要保留（看板/卡片依赖）');
  assert.equal(pub.warnings.length, 1);
  assert.equal(pub.sessionInvalid, true);
  assert.equal(pub.sessionError, '失效了');
});

await test('toPublicStation：无会话/无密码站点标志为 false；空 Key 不崩', async () => {
  const { toPublicStation } = await import('../src/main/services/view.js');
  const pub = toPublicStation({ id: 's2', name: '空站', baseUrl: 'https://b.test', keys: [{ id: 'k1', name: 'k', key: null }] });
  assert.equal(pub.hasPassword, false);
  assert.equal(pub.hasSession, false);
  assert.equal(pub.keys[0].key, null);
  assert.ok(!JSON.stringify(pub).includes('undefined'));
});

await test('main.cjs 的 stations:list 走白名单投影，不再整对象下发给渲染层', async () => {
  assert.match(mainSrc, /toPublicStation/, 'stations:list 没有使用 toPublicStation');
  assert.ok(!/stations:list'[\s\S]{0,120}\.\.\.s,/.test(mainSrc), 'stations:list 仍在展开整个站点对象（会把 session 下发）');
});

await test('渲染层用 hasSession 判断，不直接读 session', async () => {
  assert.match(appSrc, /s\.hasSession/, '渲染层未使用 hasSession');
  assert.ok(!/s\.session\?\./.test(appSrc), '渲染层仍在直接读 s.session');
});

/* ---------------- 通道白名单与启动态 ---------------- */

await test('数据目录损坏时仍需要的通道已进白名单并注册', async () => {
  const ch = preloadChannels();
  for (const name of ['startup:state', 'startup:reload']) {
    assert.ok(ch.has(name), `preload 白名单缺少 ${name}`);
    assert.ok(mainSrc.includes(`'${name}'`), `main.cjs 未注册 ${name}`);
  }
});

await test('渲染层用到的所有通道都在 preload 白名单内', async () => {
  const ch = preloadChannels();
  const used = [...new Set([...appSrc.matchAll(/api\('([^']+)'/g)].map((m) => m[1]))];
  const missing = used.filter((x) => !ch.has(x));
  assert.deepEqual(missing, [], `这些通道会被拒绝：${missing.join(', ')}`);
});

await test('main.cjs 启动失败不得白屏：bootstrap 有兜底并开窗', async () => {
  assert.match(mainSrc, /bootstrap[\s\S]{0,600}catch/, 'bootstrap 没有 try/catch（损坏时白屏退出）');
  assert.match(mainSrc, /readOnly/, 'main.cjs 未处理存储只读/损坏态');
});

/* ---------------- 设置页版本 ---------------- */

await test('settings:get 回传 appVersion（不再硬编码在渲染层）', async () => {
  assert.match(mainSrc, /settings:get'[\s\S]{0,300}appVersion/, 'settings:get 未回传 appVersion');
  assert.ok(!/RelayHub v\d+\.\d+\.\d+/.test(appSrc), '渲染层仍硬编码版本号');
  assert.match(appSrc, /appVersion/, '渲染层未读取 appVersion');
});

await test('设置页三个「保存」按钮 id 唯一且都已绑定', async () => {
  const ids = [...new Set([...appSrc.matchAll(/id="(btn-save-[a-z0-9-]+)"/g)].map((m) => m[1]))];
  assert.equal(ids.length, 3, `期望 3 个保存按钮，实际 ${ids.length}：${ids.join(', ')}`);
  for (const id of ids) {
    assert.match(appSrc, new RegExp(`\\$\\('#${id}'\\)\\.onclick = saveSettings`), `${id} 没有绑定保存动作`);
  }
});

console.log(failed ? `\nIPC-SURFACE 失败 ${failed} 项` : '\nIPC-SURFACE OK — 暴露面收敛 / 通道完整 / 版本动态');
process.exit(failed ? 1 : 0);
