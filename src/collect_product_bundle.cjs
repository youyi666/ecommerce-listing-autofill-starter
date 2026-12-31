'use strict';

/**
 * 通用商品资料包采集器（持久化可见浏览器模式）：
 * - 打开用户指定的商品链接，复用本地 ./profiles/collector 登录态；
 * - 遇登录页/验证码时自动暂停等待人工操作，不绕过任何平台校验；
 * - 被动提取页面标题、价格、图文详情图片与视频链接并下载到本地标准资料包目录：
 *   ./output/<YYYY-MM-DD_HHMMSS>_<slug>/
 *     ├── product_draft.json
 *     ├── media_manifest.json
 *     └── media/{main,detail,video}/
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline/promises');
const { inspectBundleDir } = require('./media_preflight.cjs');

function parseArgs(argv) {
    const out = {};
    for (const arg of argv) {
        const m = /^--([a-z0-9-]+)=(.*)$/i.exec(arg);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

function normalizeUrl(raw, pageUrl) {
    const s = String(raw || '').trim();
    if (!s || s.startsWith('data:') || s.startsWith('blob:')) return '';
    try {
        return new URL(s.startsWith('//') ? `https:${s}` : s, pageUrl).href;
    } catch {
        return '';
    }
}

function guessExt(url, contentType = '', fallback = '.jpg') {
    const ct = String(contentType || '').toLowerCase();
    if (ct.includes('mp4')) return '.mp4';
    if (ct.includes('webm')) return '.webm';
    if (ct.includes('png')) return '.png';
    if (ct.includes('webp')) return '.webp';
    if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';
    const clean = url.split('?')[0].toLowerCase();
    const m = clean.match(/\.(jpe?g|png|webp|gif|mp4|webm|mov)$/);
    return m ? m[0] : fallback;
}

async function downloadFile(url, destWithoutExt, fallbackExt, referer) {
    const res = await fetch(url, {
        signal: AbortSignal.timeout(25000),
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
            ...(referer ? { Referer: referer } : {}),
        },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ext = guessExt(url, res.headers.get('content-type'), fallbackExt);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024) throw new Error(`文件过小(${buf.length}B)，跳过疑似占位图`);
    const filePath = `${destWithoutExt}${ext}`;
    await fs.writeFile(filePath, buf);
    return { filePath, bytes: buf.length };
}

async function waitForEnter(promptText) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
        await rl.question(promptText);
    } finally {
        rl.close();
    }
}

async function collectBundle({ url, profileDir, outRoot, pauseForHuman = true }) {
    if (!url) throw new Error('缺少必填参数 --url="https://你的商品链接"');
    let chromium;
    try {
        ({ chromium } = require('playwright'));
    } catch {
        throw new Error('未安装 playwright，请先执行 npm install && npx playwright install chromium');
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const slug = (new URL(url).hostname || 'item').replace(/[^a-z0-9]+/gi, '_').slice(0, 24);
    const bundleDir = path.resolve(outRoot || path.join(process.cwd(), 'output'), `${stamp}_${slug}`);
    const mainDir = path.join(bundleDir, 'media', 'main');
    const detailDir = path.join(bundleDir, 'media', 'detail');
    const videoDir = path.join(bundleDir, 'media', 'video');
    await fs.mkdir(mainDir, { recursive: true });
    await fs.mkdir(detailDir, { recursive: true });
    await fs.mkdir(videoDir, { recursive: true });

    const resolvedProfile = path.resolve(profileDir || path.join(process.cwd(), 'profiles', 'collector'));
    await fs.mkdir(resolvedProfile, { recursive: true });

    const context = await chromium.launchPersistentContext(resolvedProfile, {
        headless: false,
        viewport: { width: 1366, height: 900 },
    });

    const capturedVideos = new Set();
    try {
        const page = context.pages()[0] || await context.newPage();
        page.on('response', res => {
            const ct = String(res.headers()['content-type'] || '').toLowerCase();
            const rUrl = res.url();
            if (ct.includes('video/') || /\.(mp4|webm)(\?|$)/i.test(rUrl)) {
                capturedVideos.add(rUrl);
            }
        });

        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        if (pauseForHuman) {
            console.log('\n[提示] 浏览器已打开目标链接。如页面需要登录、扫码、过验证或滚动加载完整详情图，请先在浏览器中手动完成。');
            await waitForEnter('确认页面图文已加载完毕后，回到终端按回车开始提取打包...');
        }

        // 向下温和滚动一遍，触发常见懒加载详情图
        for (let i = 0; i < 6; i++) {
            await page.evaluate(() => window.scrollBy(0, Math.round(window.innerHeight * 0.8)));
            await page.waitForTimeout(500);
        }

        const extracted = await page.evaluate(() => {
            const title = (document.querySelector('h1')?.innerText || document.title || '').trim();
            const imgs = [...document.querySelectorAll('img')].map(img => {
                const rect = img.getBoundingClientRect();
                return {
                    src: img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-lazyload') || '',
                    w: img.naturalWidth || Math.round(rect.width),
                    h: img.naturalHeight || Math.round(rect.height),
                };
            });
            const videos = [...document.querySelectorAll('video, video source')]
                .map(el => el.getAttribute('src') || el.currentSrc || '')
                .filter(Boolean);
            return { pageUrl: location.href, title, imgs, videos };
        });

        for (const v of extracted.videos) {
            const u = normalizeUrl(v, extracted.pageUrl);
            if (u) capturedVideos.add(u);
        }

        // 简单启发式分类：近似 1:1 且 >= 400px 归入主图候选，其余大图归入详情图候选
        const seenImg = new Set();
        const mainUrls = [];
        const detailUrls = [];
        for (const img of extracted.imgs) {
            const u = normalizeUrl(img.src, extracted.pageUrl);
            if (!u || seenImg.has(u)) continue;
            if (img.w < 300 || img.h < 200) continue;
            seenImg.add(u);
            const ratio = img.w / Math.max(1, img.h);
            if (ratio >= 0.85 && ratio <= 1.18 && img.w >= 400 && mainUrls.length < 10) {
                mainUrls.push(u);
            } else if (detailUrls.length < 60) {
                detailUrls.push(u);
            }
        }

        const manifest = { sourceUrl: extracted.pageUrl, capturedAt: now.toISOString(), main: [], detail: [], video: [], failed: [] };

        for (let i = 0; i < mainUrls.length; i++) {
            try {
                const saved = await downloadFile(mainUrls[i], path.join(mainDir, `main_${String(i + 1).padStart(2, '0')}`), '.jpg', extracted.pageUrl);
                manifest.main.push({ url: mainUrls[i], file: path.relative(bundleDir, saved.filePath), bytes: saved.bytes });
            } catch (err) {
                manifest.failed.push({ group: 'main', url: mainUrls[i], error: err.message });
            }
        }
        for (let i = 0; i < detailUrls.length; i++) {
            try {
                const saved = await downloadFile(detailUrls[i], path.join(detailDir, `detail_${String(i + 1).padStart(3, '0')}`), '.jpg', extracted.pageUrl);
                manifest.detail.push({ url: detailUrls[i], file: path.relative(bundleDir, saved.filePath), bytes: saved.bytes });
            } catch (err) {
                manifest.failed.push({ group: 'detail', url: detailUrls[i], error: err.message });
            }
        }
        const videoList = [...capturedVideos].slice(0, 5);
        for (let i = 0; i < videoList.length; i++) {
            try {
                const saved = await downloadFile(videoList[i], path.join(videoDir, `video_${String(i + 1).padStart(2, '0')}`), '.mp4', extracted.pageUrl);
                manifest.video.push({ url: videoList[i], file: path.relative(bundleDir, saved.filePath), bytes: saved.bytes });
            } catch (err) {
                manifest.failed.push({ group: 'video', url: videoList[i], error: err.message });
            }
        }

        const draft = {
            schemaVersion: 1,
            sourceUrl: extracted.pageUrl,
            capturedAt: now.toISOString(),
            title: extracted.title,
            brand: '',
            model: '',
            barcode69: '',
            referencePrice: null,
            keySpecifications: {},
            media: {
                mainImageDir: 'media/main',
                detailImageDir: 'media/detail',
                videoDir: 'media/video',
            },
            note: '请人工复核标题、品牌、型号、价格与图片体积后，再喂给 src/autofill_publish_page.cjs 预填目标平台发布页。',
        };

        await fs.writeFile(path.join(bundleDir, 'product_draft.json'), `${JSON.stringify(draft, null, 2)}\n`, 'utf8');
        await fs.writeFile(path.join(bundleDir, 'media_manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

        const preflight = await inspectBundleDir(bundleDir);
        console.log('\n[完成] 商品资料包已生成:', bundleDir);
        console.log(JSON.stringify({
            mainImages: preflight.main.count,
            detailImages: preflight.detail.count,
            videos: preflight.videos.count,
            oversizedMain: preflight.main.oversized.length,
            oversizedDetail: preflight.detail.oversized.length,
            failedDownloads: manifest.failed.length,
        }, null, 2));
        return { bundleDir, draft, manifest, preflight };
    } finally {
        await context.close().catch(() => {});
    }
}

if (require.main === module) {
    const args = parseArgs(process.argv.slice(2));
    collectBundle({
        url: args.url,
        profileDir: args['profile-dir'],
        outRoot: args['out-dir'],
        pauseForHuman: args['no-pause'] !== '1',
    }).catch(err => {
        console.error(err.message);
        process.exitCode = 1;
    });
}

module.exports = { normalizeUrl, guessExt, collectBundle };
