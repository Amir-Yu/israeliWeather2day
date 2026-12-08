const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');

const PORT = 18830;
const NAME = 'mq-test';
const dockerOk = (() => {
    try { return spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 10000 }).status === 0; }
    catch { return false; }
})();
const skip = dockerOk ? false : 'Docker is not available';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function once(client, ev, ms = 10000) {
    return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('timeout waiting for ' + ev)), ms);
        client.once(ev, () => { clearTimeout(t); res(); });
    });
}
// Subscribe via mosquitto_sub; resolves with stdout once it exits (-C 1 or -W timeout).
function sub(topic, waitSec = 5) {
    const p = spawn('docker', ['exec', NAME, 'mosquitto_sub', '-h', 'localhost', '-t', topic, '-C', '1', '-W', String(waitSec)]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const done = new Promise((res) => p.on('close', () => res(out.trim())));
    return { done, ready: sleep(700) };
}
async function waitBroker() {
    for (let i = 0; i < 40; i++) {
        const r = spawnSync('docker', ['exec', NAME, 'mosquitto_sub', '-h', 'localhost', '-t', 'x', '-C', '1', '-W', '1']);
        if (r.status === 0 || r.status === 27) return;   // 27 = timeout, broker reachable
        await sleep(250);
    }
    throw new Error('broker not ready');
}
const opts = (extra = {}) => ({
    host: '127.0.0.1', port: PORT, clientId: 'mqtt-test-' + Math.random().toString(16).slice(2, 8),
    will: { topic: 't/will', payload: 'offline', retain: false }, ...extra,
});

test.describe('mqtt client', { skip }, () => {
    const { connectMqtt } = require('../ha-addon/israeli_weather/app/runner/mqtt');
    const clients = [];
    const make = (extra) => { const c = connectMqtt(opts(extra)); clients.push(c); return c; };

    test.before(async () => {
        spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
        const r = spawnSync('docker', ['run', '-d', '--rm', '--name', NAME, '-p', `${PORT}:1883`,
            'eclipse-mosquitto:2', 'mosquitto', '-c', '/mosquitto-no-auth.conf']);
        assert.strictEqual(r.status, 0, String(r.stderr));
        await waitBroker();
    });
    test.after(() => {
        clients.forEach((c) => { try { c.end(); } catch {} });
        spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
    });

    test('publishes a retained message received by another client', async () => {
        const c = make();
        await once(c, 'connect');
        c.publish('t/a', 'x', { retain: true });
        await sleep(300);
        const s = sub('t/a', 5);
        assert.strictEqual(await s.done, 'x');
        c.end();
    });

    test('queues publishes made before connect and flushes after CONNACK', async () => {
        const c = make();
        c.publish('t/queued', 'q1', { retain: true });   // not yet connected
        await once(c, 'connect');
        await sleep(300);
        assert.strictEqual(await sub('t/queued', 5).done, 'q1');
        c.end();
    });

    test('large payload (multi-byte remaining length) round-trips', async () => {
        const c = make();
        await once(c, 'connect');
        const big = 'y'.repeat(5000);
        c.publish('t/big', big, { retain: true });
        await sleep(300);
        assert.strictEqual(await sub('t/big', 5).done, big);
        c.end();
    });

    test('end() sends DISCONNECT: will is NOT published', async () => {
        const c = make();
        await once(c, 'connect');
        const s = sub('t/will', 3);
        await s.ready;
        c.end();
        assert.strictEqual(await s.done, '');
    });

    test('abrupt socket drop publishes the will', async () => {
        const c = make();
        await once(c, 'connect');
        const s = sub('t/will', 8);
        await s.ready;
        c._destroySocketForTest();
        c.end();   // prevents reconnect; will already triggered by the abrupt drop
        assert.strictEqual(await s.done, 'offline');
    });

    test('reconnects after broker restart, fires connect again within 10s, publishes work', async () => {
        const c = make();
        await once(c, 'connect');
        const again = once(c, 'connect', 10000);
        spawnSync('docker', ['restart', NAME]);
        await again;   // rejects if no reconnect within 10 s of restart returning
        c.publish('t/after', 'again', { retain: true });
        await sleep(300);
        assert.strictEqual(await sub('t/after', 5).done, 'again');
        c.end();
    });

    test('end() shows a clean disconnect in the broker log', async () => {
        const id = 'mqtt-logtest-' + Math.random().toString(16).slice(2, 8);
        const c = make({ clientId: id });
        await once(c, 'connect');
        c.end();
        await sleep(800);
        const r = spawnSync('docker', ['logs', NAME], { encoding: 'utf8' });
        const lines = (r.stdout + r.stderr).split('\n').filter((l) => l.includes(id));
        assert.ok(lines.some((l) => /disconnected\./.test(l) && !/closed its connection|exceeded timeout/.test(l)),
            'no clean disconnect line: ' + lines.join(' | '));
        assert.ok(!lines.some((l) => /closed its connection|exceeded timeout/.test(l)), lines.join(' | '));
    });

    test('no reconnect after end()', async () => {
        const c = make();
        await once(c, 'connect');
        let n = 0;
        c.on('connect', () => n++);
        c.end();
        await sleep(2500);
        assert.strictEqual(n, 0);
    });
});

test.describe('mqtt auth', { skip }, () => {
    const { connectMqtt } = require('../ha-addon/israeli_weather/app/runner/mqtt');
    const AUTH = 'mq-auth';
    const AUTH_PORT = 18831;
    test.before(async () => {
        spawnSync('docker', ['rm', '-f', AUTH], { stdio: 'ignore' });
        const sh = "printf 'listener 1883\\nallow_anonymous false\\npassword_file /tmp/pw\\n' > /tmp/mq.conf && " +
            "mosquitto_passwd -b -c /tmp/pw ha secret && chown mosquitto /tmp/pw && mosquitto -c /tmp/mq.conf";
        const r = spawnSync('docker', ['run', '-d', '--rm', '--name', AUTH, '-p', `${AUTH_PORT}:1883`,
            'eclipse-mosquitto:2', 'sh', '-c', sh]);
        assert.strictEqual(r.status, 0, String(r.stderr));
        for (let i = 0; i < 40; i++) {
            const t = spawnSync('docker', ['exec', AUTH, 'mosquitto_sub', '-h', 'localhost', '-u', 'ha', '-P', 'secret', '-t', 'x', '-C', '1', '-W', '1']);
            if (t.status === 0 || t.status === 27) return;
            await sleep(250);
        }
        throw new Error('auth broker not ready');
    });
    test.after(() => { spawnSync('docker', ['rm', '-f', AUTH], { stdio: 'ignore' }); });

    test('right credentials connect and publish', async () => {
        const c = connectMqtt(opts({ port: AUTH_PORT, username: 'ha', password: 'secret' }));
        await once(c, 'connect');
        c.publish('t/auth', 'ok', { retain: true });
        await sleep(300);
        const p = spawn('docker', ['exec', AUTH, 'mosquitto_sub', '-h', 'localhost', '-u', 'ha', '-P', 'secret', '-t', 't/auth', '-C', '1', '-W', '5']);
        let out = '';
        p.stdout.on('data', (d) => { out += d; });
        await new Promise((r) => p.on('close', r));
        assert.strictEqual(out.trim(), 'ok');
        c.end();
    });

    test('wrong credentials never emit connect', async () => {
        const c = connectMqtt(opts({ port: AUTH_PORT, username: 'ha', password: 'nope' }));
        let connected = false;
        c.on('connect', () => { connected = true; });
        await sleep(2500);
        c.end();
        assert.strictEqual(connected, false);
    });
});

test('dead connection (no PINGRESP) is destroyed after 1.5x keepalive', async () => {
    const net = require('node:net');
    const { connectMqtt } = require('../ha-addon/israeli_weather/app/runner/mqtt');
    const srv = net.createServer((s) => {
        s.on('data', (d) => { if (d[0] >> 4 === 1) s.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); });   // CONNACK, ignore PINGREQ
        s.on('error', () => {});
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const c = connectMqtt({ host: '127.0.0.1', port: srv.address().port, clientId: 'dead', keepalive: 1 });
    try {
        await once(c, 'connect', 3000);
        const t0 = Date.now();
        await once(c, 'close', 4000);   // ping at 1 s, dead at 2.5 s
        assert.ok(Date.now() - t0 < 4000);
    } finally { c.end(); srv.close(); }
});

test('connack timeout destroys the socket and reconnects', async () => {
    const net = require('node:net');
    const { connectMqtt } = require('../ha-addon/israeli_weather/app/runner/mqtt');
    let accepted = 0, closed = 0;
    const srv = net.createServer(sock => { accepted++; sock.on('data', () => {}); sock.on('close', () => closed++); sock.on('error', () => {}); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const origErr = console.error; console.error = () => {};
    const c = connectMqtt({ host: '127.0.0.1', port: srv.address().port, clientId: 'to', keepalive: 60, connackTimeoutMs: 200 });
    try {
        await sleep(1800);   // first attempt, 200 ms timeout, 1 s backoff, second attempt
        assert.ok(closed >= 1, 'socket destroyed after timeout');
        assert.ok(accepted >= 2, 'reconnect attempted, accepted=' + accepted);
    } finally {
        c.end(); console.error = origErr;
        srv.close();
    }
});
