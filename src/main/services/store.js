// 加密存储：Electron 下用 safeStorage(DPAPI) 加密敏感字段；CLI 下退化为混淆并明确标记
import fsp from 'node:fs/promises';
import path from 'node:path';

const SESSION_SECRETS = new Set(['cookie', 'accessToken', 'refreshToken', 'token', 'apiKey']);
const STATION_SECRETS = new Set(['password', 'accessToken', 'refreshToken', 'token', 'apiKey']);

/**
 * 敏感字段按「路径白名单」判定，而不是按字段名——因为 station.pricing.models[].rows[].key
 * 存的是分组名（'官方'/'vip'），字段名叫 key 但绝不是密钥。
 * 约定：
 *   stations[i].password / .accessToken / .refreshToken / .token / .apiKey
 *   stations[i].session.<cookie|accessToken|refreshToken|token|apiKey>
 *   stations[i].keys[j].key
 *   agents.<id>.entries[j].rawKey
 */
function isSecretPath(segs) {
  if (segs.length === 0) return false;
  if (segs[0] === 'stations') {
    if (segs.length === 3) return STATION_SECRETS.has(segs[2]);
    if (segs.length === 4 && segs[2] === 'session') return SESSION_SECRETS.has(segs[3]);
    if (segs.length === 5 && segs[2] === 'keys') return segs[4] === 'key';
    return false;
  }
  if (segs[0] === 'agents') {
    return segs.length === 5 && segs[2] === 'entries' && segs[4] === 'rawKey';
  }
  return false;
}

function isBox(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
    && (v.__enc === true || v.__obf === true || v.__plain === true);
}

/** 递归入库：命中路径白名单的字符串加密成密封箱；数组与对象都继续下钻 */
function encryptDeep(crypto, value, segs = []) {
  if (Array.isArray(value)) return value.map((v, i) => encryptDeep(crypto, v, [...segs, i]));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = encryptDeep(crypto, v, [...segs, k]);
    return out;
  }
  if (typeof value === 'string' && value && isSecretPath(segs)) {
    return crypto ? crypto.encrypt(value) : { __plain: true, v: value };
  }
  return value;
}

/** 递归出库：识别密封箱（不依赖路径，便于历史/迁移文件）并原样还原其余字段 */
function decryptDeep(crypto, value) {
  if (isBox(value)) {
    if (value.__plain) return value.v;
    if (!crypto) return null; // 无解密能力（DPAPI 不可用）时宁可置空，也不把密文当明文用
    return crypto.decrypt(value);
  }
  if (Array.isArray(value)) return value.map((v) => decryptDeep(crypto, v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = decryptDeep(crypto, v);
    return out;
  }
  return value;
}

export function createStore(dataDir, cryptoProvider) {
  const file = path.join(dataDir, 'store.json');
  const bakFile = `${file}.bak`;
  const state = { version: 1, stations: [], agents: {}, settings: { backupKeep: 20 } };
  let readOnly = false;
  let lastLoad = { ok: true, recoveredFrom: null };

  async function readOrNull(p) {
    try { return await fsp.readFile(p, 'utf8'); } catch { return null; }
  }

  /** 坏文件留证：复制一份 store.corrupt-<ts>.json，绝不改动/删除原文件 */
  async function keepEvidence(text, suffix = '') {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      await fsp.writeFile(path.join(dataDir, `store.corrupt-${stamp}${suffix}.json`), text, 'utf8');
    } catch { /* 留证失败不影响主流程 */ }
  }

  /** 解析并把一份文档灌进 state（先解析成功再赋值，避免半截状态） */
  function ingest(text) {
    let doc;
    try { doc = JSON.parse(text); } catch (err) { return { ok: false, error: err.message }; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, error: '顶层不是对象' };
    try {
      const stations = (doc.stations ?? []).map((s) => decryptDeep(cryptoProvider, s));
      const agents = decryptDeep(cryptoProvider, doc.agents ?? {});
      if (!Array.isArray(stations)) return { ok: false, error: 'stations 不是数组' };
      state.version = doc.version ?? 1;
      state.stations = stations;
      state.agents = agents && typeof agents === 'object' ? agents : {};
      state.settings = { ...state.settings, ...(doc.settings ?? {}) };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  /**
   * 读取：主文件坏 → 回退 store.json.bak；两者都坏 → 只读态（E_STORE_CORRUPT），
   * 绝不抛错让应用白屏，也绝不覆盖用户唯一的那份坏文件。
   */
  async function load() {
    const mainText = await readOrNull(file);
    if (mainText === null) {
      readOnly = false;
      lastLoad = { ok: true, recoveredFrom: null };
      return lastLoad;
    }
    const main = ingest(mainText);
    if (main.ok) {
      readOnly = false;
      lastLoad = { ok: true, recoveredFrom: null };
      return lastLoad;
    }
    await keepEvidence(mainText);
    const corruptPaths = [file];
    const errors = [{ path: file, error: main.error }];
    const bakText = await readOrNull(bakFile);
    if (bakText !== null) {
      const bak = ingest(bakText);
      if (bak.ok) {
        readOnly = false;
        lastLoad = { ok: true, recoveredFrom: 'bak', corruptPaths, errors };
        return lastLoad;
      }
      await keepEvidence(bakText, '-bak');
      corruptPaths.push(bakFile);
      errors.push({ path: bakFile, error: bak.error });
    }
    readOnly = true;
    lastLoad = { ok: false, code: 'E_STORE_CORRUPT', corruptPaths, errors };
    return lastLoad;
  }

  /** 轮转备份：仅当现文件是合法 JSON 才复制——坏文件不得覆盖上一个好快照 */
  async function rotateBackup() {
    const text = await readOrNull(file);
    if (text === null) return false;
    try { JSON.parse(text); } catch { return false; }
    try { await fsp.copyFile(file, bakFile); return true; } catch { return false; }
  }

  async function save() {
    if (readOnly) {
      const err = new Error(`存储处于只读态（store.json 与备份均已损坏）：请修复或移走 ${file} 后重启`);
      err.code = 'E_STORE_READONLY';
      throw err;
    }
    const doc = {
      version: 1,
      stations: state.stations.map((s, i) => encryptDeep(cryptoProvider, s, ['stations', i])),
      agents: encryptDeep(cryptoProvider, state.agents, ['agents']),
      settings: state.settings,
    };
    await fsp.mkdir(dataDir, { recursive: true });
    await rotateBackup();
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8');
    await fsp.rename(tmp, file);
  }

  return {
    dataDir,
    get state() { return state; },
    get readOnly() { return readOnly; },
    get lastLoad() { return lastLoad; },
    load,
    save,
    // 便捷方法
    findStation(id) { return state.stations.find((s) => s.id === id) ?? null; },
    addStation(s) { state.stations.push(s); return s; },
    removeStation(id) {
      const i = state.stations.findIndex((s) => s.id === id);
      if (i >= 0) state.stations.splice(i, 1);
      return i >= 0;
    },
    agentState(agentId) {
      if (!state.agents[agentId]) state.agents[agentId] = { entries: [], currentEntryId: null };
      return state.agents[agentId];
    },
  };
}

/** Electron safeStorage 加密器；不可用时返回 null（明文降级） */
export function electronCrypto(safeStorage) {
  if (!safeStorage?.isEncryptionAvailable?.()) return null;
  return {
    encrypt(plain) {
      return { __enc: true, v: safeStorage.encryptString(plain).toString('base64') };
    },
    decrypt(box) {
      if (box.__plain) return box.v;
      return safeStorage.decryptString(Buffer.from(box.v, 'base64'));
    },
  };
}

/** CLI 降级加密器：仅混淆（XOR 固定盐 + base64），文档必须声明其强度有限 */
import crypto from 'node:crypto';
const CLI_SALT = 'RelayHub-local-obfuscation-only';
export function cliCrypto() {
  return {
    encrypt(plain) {
      const key = crypto.createHash('sha256').update(CLI_SALT).digest();
      const data = Buffer.from(plain, 'utf8');
      for (let i = 0; i < data.length; i++) data[i] ^= key[i % key.length];
      return { __obf: true, v: data.toString('base64') };
    },
    decrypt(box) {
      if (box.__plain) return box.v;
      const key = crypto.createHash('sha256').update(CLI_SALT).digest();
      const data = Buffer.from(box.v, 'base64');
      for (let i = 0; i < data.length; i++) data[i] ^= key[i % key.length];
      return data.toString('utf8');
    },
  };
}
