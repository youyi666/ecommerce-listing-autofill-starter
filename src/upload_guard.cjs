'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_LEDGER_PATH = path.resolve(process.cwd(), 'output', 'locks', 'upload_guard_ledger.json');

/**
 * 计算同一商品、同一阶段（如 main_images / detail_images）与整批素材内容的 SHA-256 指纹。
 */
async function createUploadGuardKey(itemId, stage, checkedImages) {
    const hash = crypto.createHash('sha256');
    hash.update(`${String(itemId)}\0${String(stage)}\0`);
    for (const image of checkedImages) {
        const file = path.resolve(image.file || image);
        hash.update(path.basename(file).toLowerCase());
        hash.update('\0');
        hash.update(await fs.readFile(file));
        hash.update('\0');
    }
    return `${stage}:${hash.digest('hex')}`;
}

async function readLedger(ledgerPath = DEFAULT_LEDGER_PATH) {
    try {
        const parsed = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
        return parsed && parsed.version === 1 && parsed.entries ? parsed : { version: 1, entries: {} };
    } catch (error) {
        if (error.code === 'ENOENT') return { version: 1, entries: {} };
        throw error;
    }
}

async function checkUploadGuard({ itemId, stage, checkedImages, allowRepeat = false, ledgerPath = DEFAULT_LEDGER_PATH }) {
    if (!checkedImages.length) return { key: '', repeated: false, entry: null, ledgerPath };
    const key = await createUploadGuardKey(itemId, stage, checkedImages);
    const ledger = await readLedger(ledgerPath);
    const entry = ledger.entries[key] || null;
    if (entry && !allowRepeat) {
        throw new Error(
            `重复上传保护：商品 ${itemId} 的 ${stage} 同一批素材已于 ${entry.recordedAt} 上传过。`
            + '默认阻止重复上传以避免塞满素材库；如确认要重传，请显式传入 --allow-repeat-upload=1。',
        );
    }
    return { key, repeated: Boolean(entry), entry, ledgerPath };
}

async function recordUploadSuccess({ itemId, stage, checkedImages, evidence = {}, ledgerPath = DEFAULT_LEDGER_PATH }) {
    if (!checkedImages.length) return null;
    const key = await createUploadGuardKey(itemId, stage, checkedImages);
    const ledger = await readLedger(ledgerPath);
    ledger.entries[key] = {
        itemId: String(itemId),
        stage,
        fileCount: checkedImages.length,
        files: checkedImages.map(image => path.basename(image.file || image)),
        recordedAt: new Date().toISOString(),
        evidence,
    };
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
    await fs.writeFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    return ledger.entries[key];
}

module.exports = {
    DEFAULT_LEDGER_PATH,
    createUploadGuardKey,
    readLedger,
    checkUploadGuard,
    recordUploadSuccess,
};
