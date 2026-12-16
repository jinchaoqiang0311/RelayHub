// 配置写入落地层：写前指纹预检 → 备份 → 原子写 → 事务日志（可撤销）
// 与 deploy.js 拆开是为了能脱离 Agent 适配器单测（见 test/deploy-safety.mjs）
import path from 'node:path';
import { readText, sha256, atomicWrite, backupFile, pruneBackups, journalAppend } from './fsutils.js';

function concurrentError(filePath, reason) {
  const err = new Error(`${reason}，已拒绝覆盖：${filePath}`);
  err.code = 'E_CONCURRENT_MODIFY';
  return err;
}

function newRecordId() {
  return `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 落地一组写操作。
 * op: { path, text, deleteFile?, restoreText?, preSha?, expectAbsent? }
 *   preSha === undefined → 以落盘时的现读指纹为准（无上游预期）
 *   preSha === null      → 预期文件不存在；若已被创建则拒绝（E_CONCURRENT_MODIFY）
 *   preSha === '...'     → 预期内容指纹；不一致说明被外部改过，拒绝
 * 所有 op 先统一预检，确认无误才开始备份/写入，避免「写了一半才发现被并发改动」。
 */
export async function applyOps({ dataDir, backupRoot, agentId, ops, journalTag, keep = 20 }) {
  const plans = [];
  for (const op of ops) {
    const preText = await readText(op.path);
    const preSha = preText !== null ? sha256(preText) : null;
    if (op.expectAbsent && preText !== null) {
      throw concurrentError(op.path, '文件原本不存在，但已被其它进程创建');
    }
    if (op.preSha !== undefined && op.preSha !== null && preSha !== op.preSha) {
      throw concurrentError(op.path, preText === null ? '文件已被外部删除' : '文件在被外部修改');
    }
    plans.push({ op, preText, preSha });
  }

  const written = [];
  for (const { op, preText, preSha } of plans) {
    let backupPath = null;
    if (preText !== null) {
      backupPath = await backupFile(backupRoot, agentId, op.path);
      await pruneBackups(backupRoot, agentId, path.basename(op.path), keep);
    }
    if (op.deleteFile) {
      const { rm } = await import('node:fs/promises');
      await rm(op.path, { force: true });
    } else if (preText !== op.text) {
      await atomicWrite(op.path, op.text, {
        expectedSha: preSha,
        expectAbsent: preSha === null || Boolean(op.expectAbsent),
      });
    }
    const postText = op.deleteFile ? null : await readText(op.path);
    await journalAppend(dataDir, {
      id: newRecordId(),
      at: new Date().toISOString(),
      agent: agentId,
      tag: journalTag,
      path: op.path,
      preSha,
      postSha: postText !== null ? sha256(postText) : null,
      backupPath,
      op: op.deleteFile ? 'delete' : op.restoreText !== undefined ? 'restore' : 'write',
      undone: false,
    });
    written.push({ path: op.path, action: op.deleteFile ? 'delete' : 'write', backupPath });
  }
  return written;
}
