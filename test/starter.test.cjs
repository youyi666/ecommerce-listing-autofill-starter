'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { buildFillPlan } = require('../src/autofill_publish_page.cjs');
const { inspectBundleDir } = require('../src/media_preflight.cjs');
const { checkUploadGuard, recordUploadSuccess } = require('../src/upload_guard.cjs');

test('buildFillPlan 正确映射字段并拦截小数填整数框、提示颜色词误填型号', async () => {
    const draft = JSON.parse(await fs.readFile(path.join(__dirname, '../examples/sample_product_draft.json'), 'utf8'));
    const catMap = JSON.parse(await fs.readFile(path.join(__dirname, '../examples/category_map_template.json'), 'utf8'));

    const plan = buildFillPlan(draft, { title: '家用台式即热净饮机 4L免安装', color: '奶白色' }, catMap);
    assert.equal(plan.price, 1299);
    assert.equal(plan.saleProp['p-color'].value, '奶白色');
    assert.equal(plan.bindProp.find(x => x.propId === 'p-tank').value, '4');
    assert.equal(plan.warnings.length, 0);

    // 颜色传型号编码应给出明确提醒
    const warnPlan = buildFillPlan(draft, { title: '测试标题', color: 'DEMO-100' }, catMap);
    assert.ok(warnPlan.warnings.some(w => w.includes('颜色词')));

    // 整数字段遇小数应阻断不四舍五入
    const floatDraft = { ...draft, keySpecifications: { ...draft.keySpecifications, 水箱容量: '4.5' } };
    const blockedPlan = buildFillPlan(floatDraft, { title: '测试标题', color: '白色' }, catMap);
    const tankRule = blockedPlan.bindProp.find(x => x.propId === 'p-tank');
    assert.equal(tankRule.blocked, true);
    assert.equal(tankRule.value, '');
});

test('media_preflight 准确统计主图/详情图/视频并拦截超过 500KB 的图片', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'listing-preflight-'));
    try {
        await fs.mkdir(path.join(tmp, 'media', 'main'), { recursive: true });
        await fs.mkdir(path.join(tmp, 'media', 'detail'), { recursive: true });
        await fs.mkdir(path.join(tmp, 'media', 'video'), { recursive: true });
        await fs.writeFile(path.join(tmp, 'media', 'main', '01.jpg'), Buffer.alloc(100 * 1024, 1));
        await fs.writeFile(path.join(tmp, 'media', 'main', '02.jpg'), Buffer.alloc(600 * 1024, 2));
        await fs.writeFile(path.join(tmp, 'media', 'detail', '01.png'), Buffer.alloc(80 * 1024, 3));
        await fs.writeFile(path.join(tmp, 'media', 'video', '01.mp4'), Buffer.alloc(1024 * 1024, 4));

        const report = await inspectBundleDir(tmp);
        assert.equal(report.ok, false);
        assert.equal(report.main.count, 2);
        assert.equal(report.main.oversized.length, 1);
        assert.equal(report.detail.count, 1);
        assert.equal(report.videos.count, 1);
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});

test('upload_guard 按文件内容指纹防止同商品重复上传，显式授权后可放行', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'listing-guard-'));
    try {
        const img = path.join(tmp, 'a.jpg');
        const ledger = path.join(tmp, 'ledger.json');
        await fs.writeFile(img, Buffer.from('sample-image-bytes'));

        const first = await checkUploadGuard({ itemId: 'ITEM-1', stage: 'main', checkedImages: [img], ledgerPath: ledger });
        assert.equal(first.repeated, false);

        await recordUploadSuccess({ itemId: 'ITEM-1', stage: 'main', checkedImages: [img], ledgerPath: ledger });

        await assert.rejects(
            checkUploadGuard({ itemId: 'ITEM-1', stage: 'main', checkedImages: [img], ledgerPath: ledger }),
            /重复上传保护/,
        );

        const forced = await checkUploadGuard({ itemId: 'ITEM-1', stage: 'main', checkedImages: [img], allowRepeat: true, ledgerPath: ledger });
        assert.equal(forced.repeated, true);
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});
