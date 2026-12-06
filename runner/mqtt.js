'use strict';
// Minimal MQTT 3.1.1 publisher over plain TCP (no npm deps).
// connectMqtt({ host, port, username, password, clientId, will, keepalive })
//   -> EventEmitter with publish(topic, payload, { retain }), end(); events 'connect' | 'close'.
const net = require('node:net');
const { EventEmitter } = require('node:events');

const MAX_QUEUE = 100;
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 60000;

function str(s) {
    const b = Buffer.from(String(s), 'utf8');
    const l = Buffer.alloc(2);
    l.writeUInt16BE(b.length);
    return Buffer.concat([l, b]);
}
function remainingLength(n) {
    const out = [];
    do {
        let d = n % 128;
        n = Math.floor(n / 128);
        if (n > 0) d |= 0x80;
        out.push(d);
    } while (n > 0);
    return Buffer.from(out);
}
function packet(firstByte, body) {
    return Buffer.concat([Buffer.from([firstByte]), remainingLength(body.length), body]);
}

function buildConnect({ clientId, username, password, will, keepalive }) {
    let flags = 0x02;   // clean session
    if (will) flags |= 0x04 | (will.retain ? 0x20 : 0);   // will flag, QoS 0
    if (username != null) flags |= 0x80;
    if (username != null && password != null) flags |= 0x40;
    const ka = Buffer.alloc(2);
    ka.writeUInt16BE(keepalive);
    const parts = [str('MQTT'), Buffer.from([4, flags]), ka, str(clientId)];
    if (will) parts.push(str(will.topic), str(will.payload));
    if (username != null) parts.push(str(username));
    if (username != null && password != null) parts.push(str(password));
    return packet(0x10, Buffer.concat(parts));
}
function buildPublish(topic, payload, retain) {
    return packet(0x30 | (retain ? 1 : 0), Buffer.concat([str(topic), Buffer.from(String(payload), 'utf8')]));
}
const PINGREQ = Buffer.from([0xc0, 0x00]);
const DISCONNECT = Buffer.from([0xe0, 0x00]);

function connectMqtt(options) {
    const { host, port = 1883, username, password, clientId, will, keepalive = 60, connackTimeoutMs = 30000 } = options;
    const ee = new EventEmitter();
    let sock = null;
    let ended = false;
    let connected = false;
    let backoff = BACKOFF_MIN;
    let retryTimer = null;
    let pingTimer = null;
    let deadTimer = null;
    let connackTimer = null;
    let rx = Buffer.alloc(0);
    const queue = [];

    const log = (msg) => console.error(`[mqtt] ${msg}`);

    function clearTimers() {
        clearInterval(pingTimer); clearTimeout(deadTimer); clearTimeout(connackTimer);
        pingTimer = deadTimer = connackTimer = null;
    }
    function armDeadTimer() {
        if (deadTimer) return;   // keep the first unanswered PINGREQ's deadline
        deadTimer = setTimeout(() => {
            log('keepalive timeout');
            if (sock) sock.destroy();
        }, keepalive * 1500);
    }

    function connect() {
        if (ended) return;
        rx = Buffer.alloc(0);
        const s = net.createConnection({ host, port });
        sock = s;
        s.setNoDelay(true);
        s.on('connect', () => {
            s.write(buildConnect({ clientId, username, password, will, keepalive }));
            connackTimer = setTimeout(() => {
                if (sock === s && !connected) { log('CONNACK timeout'); s.destroy(); }
            }, connackTimeoutMs);
        });
        s.on('data', (d) => onData(s, d));
        s.on('error', (e) => log(`socket error: ${e.code || e.message}`));
        s.on('close', () => onClose(s));
    }

    function onData(s, d) {
        if (s !== sock) return;
        rx = Buffer.concat([rx, d]);
        for (;;) {
            if (rx.length < 2) return;
            let len = 0, mult = 1, i = 1, b;
            do {
                if (i >= rx.length) return;   // varint incomplete
                b = rx[i++];
                len += (b & 0x7f) * mult;
                mult *= 128;
            } while (b & 0x80 && i < 5);
            if (rx.length < i + len) return;  // body incomplete
            const type = rx[0] >> 4;
            const body = rx.subarray(i, i + len);
            rx = rx.subarray(i + len);
            if (type === 2) {                 // CONNACK
                const rc = body[1];
                if (rc !== 0) {
                    log(`connection refused (code ${rc})`);
                    s.destroy();
                    return;
                }
                clearTimeout(connackTimer); connackTimer = null;
                connected = true;
                backoff = BACKOFF_MIN;
                pingTimer = setInterval(() => { if (sock === s) { s.write(PINGREQ); armDeadTimer(); } }, keepalive * 1000);
                while (queue.length) s.write(queue.shift());
                ee.emit('connect');
            } else if (type === 13) {         // PINGRESP
                clearTimeout(deadTimer); deadTimer = null;
            }
        }
    }

    function onClose(s) {
        if (s !== sock) return;
        sock = null;
        clearTimers();
        const was = connected;
        connected = false;
        if (was || !ended) ee.emit('close');
        if (ended) return;
        const wait = backoff;
        backoff = Math.min(backoff * 2, BACKOFF_MAX);
        retryTimer = setTimeout(connect, wait);
    }

    ee.publish = (topic, payload, { retain = false } = {}) => {
        if (ended) return;
        const pkt = buildPublish(topic, payload, retain);
        if (connected && sock) { sock.write(pkt); return; }
        queue.push(pkt);
        if (queue.length > MAX_QUEUE) queue.shift();
    };
    ee.end = () => {
        if (ended) return;
        ended = true;
        clearTimeout(retryTimer);
        clearTimers();
        const s = sock;
        if (s) {
            if (connected) s.end(DISCONNECT); else s.destroy();
        }
    };
    // Test-only: abrupt drop without DISCONNECT (broker publishes the will).
    ee._destroySocketForTest = () => { if (sock) sock.destroy(); };

    connect();
    return ee;
}

module.exports = { connectMqtt };
