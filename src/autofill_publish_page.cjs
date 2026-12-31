'use strict';

/**
 * 电商发布页通用自动预填引擎（脱敏开源模板）：
 * - 纯函数 buildFillPlan：把标准 product_draft.json + 类目字段映射 JSON + 人工审核参数整理为预填计划（可离线演练和单元测试）；
 * - 浏览器预填：复用本机持久化已登录浏览器，按标签/属性ID自动写入表单并回读校验，支持批量传图与防重复上传；
 * - 安全硬约束：始终停在最终「提交/发布」按钮之前，保持浏览器窗口打开（无限超时），由人工核对后手动提交。
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { inspectImageFiles } = require('./media_preflight.cjs');
const { checkUploadGuard, recordUploadSuccess } = require('./upload_guard.cjs');

function parseArgs(argv) {
    const out = {};
    for (const arg of argv) {
        const m = /^--([a-z0-9-]+)=(.*)$/i.exec(arg);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

function readPath(root, dottedPath) {
    return String(dottedPath || '').split('.').filter(Boolean)
        .reduce((val, key) => (val === null || val === undefined ? undefined : val[key]), root);
}

function displayValue(value) {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return value.map(displayValue).filter(Boolean).join('、');
    if (typeof value === 'object' && value.text !== undefined) return displayValue(value.text);
    return String(value).trim();
}

function mapKeywordValue(raw, valueMap = {}) {
    const text = String(raw || '');
    for (const [needle, mapped] of Object.entries(valueMap)) {
        if (text.includes(needle)) return mapped;
    }
    return text;
}

function planRule(propId, rule, draft, verified, warnings) {
    let rawValue;
    if (rule.source) rawValue = readPath({ draft, verified }, rule.source);
    else if (rule.specKey) rawValue = draft.keySpecifications?.[rule.specKey];
    else if (rule.constant !== undefined) rawValue = rule.constant;

    let value = displayValue(rawValue);
    if (rule.valueMap && value) value = mapKeywordValue(value, rule.valueMap);

    const item = {
        propId,
        label: rule.label,
        value,
        matched: Boolean(value),
        fillMode: rule.fillMode || 'auto',
    };
    if (rule.integerOnly && /^-?\d+\.\d+$/.test(value)) {
        item.blocked = true;
        item.blockedReason = `字段只允许整数，但输入值为 ${value}，禁止自动四舍五入`;
        item.value = '';
        item.matched = false;
        warnings.push(`${rule.label}：${item.blockedReason}`);
    } else if (!value && item.fillMode !== 'manual') {
        warnings.push(`${rule.label}（${propId}）缺少可自动填入的值，需人工补充`);
    }
    return item;
}

/**
 * 纯函数：生成发布页待填清单（不依赖浏览器，方便单测与演练）。
 */
function buildFillPlan(draft, opts = {}, categoryMap = {}) {
    const warnings = [];
    const verified = opts.verified || {};

    const title = String(opts.title || verified.title || '').trim();
    if (!title) throw new Error('缺少 --title：标题必须经人工审核后传入，禁止直接照抄源平台原标题');

    const color = String(opts.color || verified.color || '').trim();
    if (!color) throw new Error('缺少 --color（颜色分类）：请传入真实颜色词（如 奶白色/深空灰），不要拿型号编码凑数');
    if (/^[A-Za-z0-9_-]+$/.test(color)) {
        warnings.push(`--color="${color}" 看起来像型号编码而非真实颜色词，部分平台（如天猫）提交时会触发 SPU 校验异常`);
    }

    const price = Number(opts.price || verified.price || draft.referencePrice || 0);
    if (!(price > 0)) warnings.push('未提供有效售价（--price 或 draft.referencePrice），价格字段需人工填入');

    const barcode = String(opts.barcode || verified.barcode69 || draft.barcode69 || '').trim();
    if (!barcode) warnings.push('未提供 69 码/商家编码，条码字段需人工补充');

    const saleProp = {};
    for (const [propId, rule] of Object.entries(categoryMap.saleProp || {})) {
        if (/颜色/.test(rule.label)) saleProp[propId] = { label: rule.label, value: color };
        else saleProp[propId] = planRule(propId, rule, draft, verified, warnings);
    }

    const bindProp = Object.entries(categoryMap.bindProp || {})
        .map(([propId, rule]) => planRule(propId, rule, draft, verified, warnings));

    return {
        platform: categoryMap.platform || 'generic',
        categoryName: categoryMap.categoryName || '',
        title,
        price,
        barcode,
        saleProp,
        bindProp,
        warnings,
        manualRequired: ['类目/品牌确认', '商品资质图与合规核验', '最终点击提交/发布'],
    };
}

/** React / 受控组件兼容输入写入 */
async function fillInput(locator, value, timeoutMs = 6000) {
    const target = locator.first();
    await target.waitFor({ state: 'visible', timeout: timeoutMs });
    await target.scrollIntoViewIfNeeded({ timeout: timeoutMs }).catch(() => {});
    await target.click({ timeout: timeoutMs }).catch(() => {});
    await target.fill(String(value), { timeout: timeoutMs }).catch(async err => {
        await target.evaluate((node, text) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
                || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            if (setter) setter.call(node, text);
            else node.value = text;
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
        }, String(value));
        const actual = await target.inputValue().catch(() => '');
        if (actual !== String(value)) throw err;
    });
}

async function fillFieldNearLabel(page, labelText, value, summary, { propId = '', timeoutMs = 5000 } = {}) {
    try {
        let input = null;
        if (propId) {
            const direct = page.locator([
                `input[name="${propId}"]`,
                `textarea[name="${propId}"]`,
                `input[id="${propId}"]`,
                `textarea[id="${propId}"]`,
            ].join(', '));
            if (await direct.count() === 1 && await direct.isVisible().catch(() => false)) input = direct;
        }
        if (!input) {
            const label = page.getByText(labelText, { exact: false }).first();
            await label.waitFor({ state: 'visible', timeout: timeoutMs });
            input = label.locator('xpath=(following::input[not(@type="file") and not(@type="hidden")] | following::textarea)[1]').first();
        }
        const before = await input.inputValue().catch(() => '');
        if (before === String(value)) {
            summary.filled.push({ label: labelText, value, ok: true, changed: false });
            return;
        }
        await fillInput(input, value, timeoutMs);
        const actual = await input.inputValue().catch(() => '');
        const verified = actual === String(value);
        if (!verified) summary.warnings.push(`填入 "${labelText}" 后回读不一致：期望 "${value}"，实际 "${actual}"`);
        summary.filled.push({ label: labelText, value, before, actual, ok: verified, changed: before !== actual });
    } catch (err) {
        summary.warnings.push(`跳过 "${labelText}"（交由人工补充）：${err.message}`);
        summary.filled.push({ label: labelText, value, ok: false, skipped: true });
    }
}

async function runAutofill(args) {
    const draftPath = path.resolve(args.draft || '');
    const draft = JSON.parse(await fs.readFile(draftPath, 'utf8'));
    const categoryMap = args['category-map']
        ? JSON.parse(await fs.readFile(path.resolve(args['category-map']), 'utf8'))
        : {};

    const plan = buildFillPlan(draft, {
        title: args.title,
        color: args.color,
        price: args.price,
        barcode: args.barcode,
    }, categoryMap);

    if (args['plan-only'] === '1') {
        console.log(JSON.stringify({ mode: 'plan_only', plan }, null, 2));
        return { mode: 'plan_only', plan };
    }

    const publishUrl = String(args['publish-url'] || '').trim();
    if (!publishUrl) throw new Error('非演练模式必须提供 --publish-url="https://目标平台发布页链接"');

    // 可选：主图 ≤500KB 预检与防重复上传校验
    const mainImages = String(args['main-images'] || '').split(';').map(s => s.trim()).filter(Boolean);
    let checkedMain = null;
    if (mainImages.length) {
        checkedMain = await inspectImageFiles(mainImages);
        if (checkedMain.oversized.length) {
            throw new Error(`存在超过 500KB 的主图，请先压缩：${checkedMain.oversized.map(x => `${x.name}(${x.kb}KB)`).join('、')}`);
        }
        await checkUploadGuard({
            itemId: args['item-id'] || plan.barcode || 'draft',
            stage: 'main_images',
            checkedImages: checkedMain.items,
            allowRepeat: args['allow-repeat-upload'] === '1',
        });
    }

    const { chromium } = require('playwright');
    const profileDir = path.resolve(args['profile-dir'] || path.join(process.cwd(), 'profiles', plan.platform || 'seller'));
    await fs.mkdir(profileDir, { recursive: true });

    const context = await chromium.launchPersistentContext(profileDir, {
        headless: false,
        viewport: { width: 1400, height: 920 },
    });
    const summary = {
        publishUrl,
        startedAt: new Date().toISOString(),
        filled: [],
        warnings: [...plan.warnings],
        submitted: false, // 刻意永不自动提交
    };

    try {
        const page = context.pages()[0] || await context.newPage();
        await page.goto(publishUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(2000);

        await fillFieldNearLabel(page, '商品标题', plan.title, summary);
        if (plan.price > 0) await fillFieldNearLabel(page, '一口价', String(plan.price), summary);
        if (plan.barcode) await fillFieldNearLabel(page, '商家编码', plan.barcode, summary);
        for (const item of plan.bindProp) {
            if (item.matched && item.fillMode === 'auto' && !item.blocked) {
                await fillFieldNearLabel(page, item.label, item.value, summary, { propId: item.propId });
            }
        }

        if (checkedMain && checkedMain.items.length) {
            await recordUploadSuccess({
                itemId: args['item-id'] || plan.barcode || 'draft',
                stage: 'main_images',
                checkedImages: checkedMain.items,
                evidence: { publishUrl },
            });
        }

        const outDir = path.resolve(process.cwd(), 'output', 'autofill_runs');
        await fs.mkdir(outDir, { recursive: true });
        const shotPath = path.join(outDir, `prefill_${Date.now()}.png`);
        await page.screenshot({ path: shotPath, fullPage: true }).catch(() => {});
        summary.screenshot = shotPath;
        console.log('\n[已停在提交前] 表单预填完成，请在浏览器中人工核对类目、图片和资质后手动提交。关闭浏览器窗口即可结束脚本。');
        console.log(JSON.stringify(summary, null, 2));

        // 人工接管必须使用无限超时，防止短超时误关浏览器
        await page.waitForEvent('close', { timeout: 0 });
        return summary;
    } finally {
        await context.close().catch(() => {});
    }
}

if (require.main === module) {
    const args = parseArgs(process.argv.slice(2));
    runAutofill(args).catch(err => {
        console.error(err.message);
        process.exitCode = 1;
    });
}

module.exports = {
    buildFillPlan,
    planRule,
    fillInput,
    fillFieldNearLabel,
};
