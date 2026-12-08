'use strict';
// The page is plain <script> files sharing one global scope (ha-addon/israeli_weather/app/js/).
// These checks catch the mistakes that only show up in a browser: a file missing from the HTML,
// a wrong load order, or two files declaring the same top-level name (a SyntaxError at load).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', 'ha-addon', 'israeli_weather', 'app');
const html = fs.readFileSync(path.join(APP, 'rain-radar-combined-stable2.html'), 'utf8');
const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]).filter(s => !/^https?:/.test(s));
const jsFiles = fs.readdirSync(path.join(APP, 'js')).filter(f => f.endsWith('.js')).sort();

test('the HTML loads every js/*.js file exactly once, nowcast first and main last', () => {
    assert.deepStrictEqual([...srcs].sort(), jsFiles.map(f => 'js/' + f), 'HTML scripts vs files in js/');
    assert.strictEqual(new Set(srcs).size, srcs.length, 'a script is loaded twice');
    assert.strictEqual(srcs[0], 'js/nowcast.js');
    assert.strictEqual(srcs[srcs.length - 1], 'js/main.js');
    assert.ok(html.indexOf('leaflet.js') < html.indexOf('src="js/'), 'Leaflet loads before the app');
});

// Top-level names (column 0): function, class, let/const/var, including `const { a, b } = …` over several lines.
function topLevelNames(src) {
    const names = [];
    for (const m of src.matchAll(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|^class\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1] || m[2]);
    for (const m of src.matchAll(/^(?:let|const|var)\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]);
    for (const m of src.matchAll(/^(?:let|const|var)\s*\{([^}]*)\}/gm)) {
        for (const part of m[1].split(',')) { const n = part.split(':').pop().split('=')[0].trim(); if (n) names.push(n); }
    }
    return names;
}

test('no two page scripts declare the same top-level name', () => {
    const seen = new Map();
    for (const f of srcs) {
        const src = fs.readFileSync(path.join(APP, f), 'utf8');
        for (const n of topLevelNames(src)) {
            assert.ok(!seen.has(n), `"${n}" is declared in both ${seen.get(n)} and ${f}`);
            seen.set(n, f);
        }
    }
    // The checker itself must see the main names (guards against the regexes silently matching nothing)
    for (const n of ['store', 'map', 'NC', 'imsRadarBounds', 'hhmm', 'showFrame', 'currentTheme', 'initRadarApp', 'initSatViewer']) {
        assert.ok(seen.has(n), `checker did not find ${n}`);
    }
    assert.ok(seen.size > 150, `only ${seen.size} names found`);
});

test('main.js only starts the app: it is the last script and ends with the start-up calls', () => {
    const main = fs.readFileSync(path.join(APP, 'js', 'main.js'), 'utf8').trimEnd().split('\n').slice(-3);
    assert.deepStrictEqual(main, ['initRadarApp();', 'initForecastUI();', 'initSatViewer();']);
});
