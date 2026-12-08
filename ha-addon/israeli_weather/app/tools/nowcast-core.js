// Node side of the nowcast: a minimal PNG decoder and an HTTP grid loader, plus loadNowcast(),
// which builds ../js/nowcast.js (the same code the web page runs) with them. No dependencies.

const zlib = require('zlib');
const { createNowcast } = require('../js/nowcast');

// ── Minimal PNG decoder (8-bit palette / RGB / RGBA, non-interlaced) ──
function decodePNG(buf) {
    let i = 8, w, h, type, plte, trns;
    const idat = [];
    while (i < buf.length) {
        const len = buf.readUInt32BE(i), t = buf.toString('ascii', i + 4, i + 8), d = buf.subarray(i + 8, i + 8 + len);
        if (t === 'IHDR') {
            w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9];
            if (d[8] !== 8 || d[12] !== 0) throw new Error('unsupported PNG (bit depth / interlace)');
        } else if (t === 'PLTE') plte = d;
        else if (t === 'tRNS') trns = d;
        else if (t === 'IDAT') idat.push(d);
        i += 12 + len;
    }
    const bpp = { 3: 1, 2: 3, 6: 4 }[type];
    if (!bpp) throw new Error('unsupported PNG colour type ' + type);
    const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp;
    const px = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? px[o + x - bpp] : 0, b = y ? px[o - stride + x] : 0, c = x >= bpp && y ? px[o - stride + x - bpp] : 0;
            let v = row[x];
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            px[o + x] = v & 255;
        }
    }
    const out = new Uint8Array(w * h * 4);
    for (let k = 0; k < w * h; k++) {
        if (type === 3) { const p = px[k]; out.set([plte[p * 3], plte[p * 3 + 1], plte[p * 3 + 2], trns && p < trns.length ? trns[p] : 255], k * 4); }
        else if (type === 2) out.set([px[k * 3], px[k * 3 + 1], px[k * 3 + 2], 255], k * 4);
        else out.set(px.subarray(k * 4, k * 4 + 4), k * 4);
    }
    return { w, h, data: out };
}

// ── Grid loader: fetch a radar PNG, decode, 2x2 max-pool (LRU of 12, like ncLoadGrid) ──
function gridLoaderFromHttp(fetchFn = (...a) => globalThis.fetch(...a), toGrid) {
    const cache = new Map();
    let conv = toGrid;
    return function load(url) {
        if (cache.has(url)) return cache.get(url);
        const p = (async () => {
            const resp = await fetchFn(url);
            if (!resp.ok) throw new Error(`radar image HTTP ${resp.status}: ${url}`);
            const png = decodePNG(Buffer.from(await resp.arrayBuffer()));
            if (png.w !== 940 || png.h !== 940) throw new Error(`unexpected radar image size ${png.w}x${png.h}: ${url}`);
            conv ??= createNowcast().ncGridFromRGBA;   // nowcast.js's own RGBA → grid
            return conv(png.data);
        })();
        p.catch(() => cache.delete(url));
        cache.set(url, p);
        if (cache.size > 12) cache.delete(cache.keys().next().value);
        return p;
    };
}

// ── The nowcast, wired for Node ──
// imsBase: IMS host for the radar list and images. loadGrid: url → grid (default: fetch + decode PNG).
// sets: ['NC_WET_FRAC=0.2', …] overrides (tools/nowcast-eval.js --set). fetchFn: fetch to use.
function parseSets(sets) {
    const overrides = {};
    for (const s of sets) {
        const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(\S.*?)\s*$/.exec(s);
        if (!m) throw new Error(`--set: expected NAME=number, got "${s}"`);
        const v = Number(m[2]);
        if (!Number.isFinite(v)) throw new Error(`--set: ${m[1]} must be a number, got "${m[2]}"`);
        overrides[m[1]] = v;
    }
    return overrides;
}

function loadNowcast({ imsBase, loadGrid, sets = [], fetchFn } = {}) {
    let NC;
    const grid = loadGrid || gridLoaderFromHttp(fetchFn, (...a) => NC.ncGridFromRGBA(...a));
    NC = createNowcast({ imsBase, loadGrid: grid, fetch: fetchFn, overrides: parseSets(sets) });
    return NC;
}

module.exports = { decodePNG, loadNowcast, gridLoaderFromHttp, parseSets };
