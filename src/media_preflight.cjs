'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i;
const DEFAULT_MAX_IMAGE_BYTES = 500 * 1024; // 天猫等平台常见单张主图/详情图上限 500KB

async function listMediaFiles(dir, extRe) {
    try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        return entries
            .filter(e => e.isFile() && extRe.test(e.name))
            .map(e => path.join(dir, e.name))
            .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'zh-CN', { numeric: true }));
    } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
    }
}

async function inspectImageFiles(files, { maxBytes = DEFAULT_MAX_IMAGE_BYTES } = {}) {
    const items = [];
    const oversized = [];
    for (const file of files) {
        const stat = await fs.stat(file);
        const ok = stat.size > 0 && stat.size <= maxBytes;
        const entry = {
            file: path.resolve(file),
            name: path.basename(file),
            bytes: stat.size,
            kb: Math.round((stat.size / 1024) * 10) / 10,
            ok,
        };
        items.push(entry);
        if (!ok) oversized.push(entry);
    }
    return { count: items.length, maxBytes, items, oversized };
}

async function inspectBundleDir(bundleDir, { maxImageBytes = DEFAULT_MAX_IMAGE_BYTES } = {}) {
    const root = path.resolve(bundleDir);
    const mainFiles = await listMediaFiles(path.join(root, 'media', 'main'), IMAGE_EXT_RE);
    const detailFiles = await listMediaFiles(path.join(root, 'media', 'detail'), IMAGE_EXT_RE);
    const videoFiles = await listMediaFiles(path.join(root, 'media', 'video'), VIDEO_EXT_RE);

    const main = await inspectImageFiles(mainFiles, { maxBytes: maxImageBytes });
    const detail = await inspectImageFiles(detailFiles, { maxBytes: maxImageBytes });
    const videos = [];
    for (const vf of videoFiles) {
        const st = await fs.stat(vf);
        videos.push({
            file: path.resolve(vf),
            name: path.basename(vf),
            bytes: st.size,
            mb: Math.round((st.size / (1024 * 1024)) * 100) / 100,
        });
    }

    return {
        bundleDir: root,
        ok: main.oversized.length === 0 && detail.oversized.length === 0,
        main,
        detail,
        videos: { count: videos.length, items: videos },
    };
}

function parseCliArgs(argv) {
    const out = {};
    for (const arg of argv) {
        const m = /^--([a-z0-9-]+)=(.*)$/i.exec(arg);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

if (require.main === module) {
    const args = parseCliArgs(process.argv.slice(2));
    if (!args.dir) {
        console.error('用法: node src/media_preflight.cjs --dir=<商品资料包目录> [--max-kb=500]');
        process.exit(1);
    }
    const maxBytes = (Number(args['max-kb']) || 500) * 1024;
    inspectBundleDir(args.dir, { maxImageBytes: maxBytes })
        .then(report => {
            console.log(JSON.stringify(report, null, 2));
            if (!report.ok) process.exitCode = 2;
        })
        .catch(err => {
            console.error(err.message);
            process.exitCode = 1;
        });
}

module.exports = {
    DEFAULT_MAX_IMAGE_BYTES,
    listMediaFiles,
    inspectImageFiles,
    inspectBundleDir,
};
