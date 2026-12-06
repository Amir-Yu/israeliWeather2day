'use strict';
// ha-addon/israeli_weather/app/ is committed because Home Assistant builds the
// add-on from that folder only. This test runs sync.sh in a temp copy of the
// repo layout and requires the real app/ to match it exactly (same files, same bytes).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');

function walk(dir, base = dir, out = new Map()) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, base, out);
        else out.set(path.relative(base, p), fs.readFileSync(p));
    }
    return out;
}

test('ha-addon/israeli_weather/app matches what sync.sh produces', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-sync-'));
    try {
        for (const f of ['server.py', 'app.js', 'rain-radar-combined-stable2.html']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
        for (const d of ['runner', 'tools', 'card']) {
            if (fs.existsSync(path.join(root, d))) fs.cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
        }
        fs.cpSync(path.join(root, 'ha-addon'), path.join(tmp, 'ha-addon'), {
            recursive: true,
            filter: src => path.relative(path.join(root, 'ha-addon'), src) !== path.join('israeli_weather', 'app')
        });
        execFileSync('sh', [path.join(tmp, 'ha-addon', 'sync.sh')], { stdio: 'pipe' });
        const want = walk(path.join(tmp, 'ha-addon', 'israeli_weather', 'app'));
        const realApp = path.join(root, 'ha-addon', 'israeli_weather', 'app');
        assert.ok(fs.existsSync(realApp), 'app/ missing: run ha-addon/sync.sh');
        const have = walk(realApp);
        assert.deepStrictEqual([...have.keys()].sort(), [...want.keys()].sort(), 'file set differs: run ha-addon/sync.sh');
        for (const [f, buf] of want) assert.ok(buf.equals(have.get(f)), `${f} differs: run ha-addon/sync.sh`);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
