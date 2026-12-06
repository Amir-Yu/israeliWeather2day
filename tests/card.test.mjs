import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardModel, levelOf, weatherCodeIcon } from '../card/rain-radar-card.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/card/summary.json', import.meta.url)));
const now = new Date('2026-12-06T18:50:00Z').getTime();

test('cardModel maps fixture', () => {
  const m = cardModel(fx, now, 'en');
  assert.equal(m.headline, fx.state);
  assert.equal(m.bars.length, fx.attributes.slots.length);
  fx.attributes.slots.forEach((s, i) => assert.equal(m.bars[i].src, s.src));
  assert.ok(m.bars.some(b => b.src === 'model'));
  const last = m.bars[m.bars.length - 1];
  assert.ok(Math.abs(last.left + last.width - 100) < 1e-6);
  assert.equal(m.walks.length, 2);
  assert.equal(m.current.temp, 16);
  assert.ok(m.hourly.length > 0);
});

test('unavailable state', () => {
  const m = cardModel({ state: 'unavailable', attributes: {} }, now, 'en');
  assert.equal(m.headline, 'Unavailable');
  assert.equal(m.bars.length, 0);
});

test('levels and icons', () => {
  assert.equal(levelOf(0), 0);
  assert.equal(levelOf(1), 1);
  assert.equal(levelOf(5), 2);
  assert.equal(levelOf(12), 3);
  assert.equal(weatherCodeIcon('1020', 12), '☀️');
  assert.equal(weatherCodeIcon('1020', 22), '🌙');
  assert.equal(weatherCodeIcon('1560', 12), '🌧️');
});

test('setConfig without entity throws', async () => {
  globalThis.HTMLElement = class { attachShadow() { this.shadowRoot = { innerHTML: '' }; return this.shadowRoot; } };
  const reg = {};
  globalThis.customElements = { get: n => reg[n], define: (n, c) => { reg[n] = c; } };
  globalThis.window = {};
  await import('../card/rain-radar-card.js?reg');
  const el = new reg['rain-radar-card']();
  assert.throws(() => el.setConfig({}), /Entity required/);
  assert.equal(el.getCardSize(), 4);
});

test('levelOf edge: tiny rate is light', () => {
  assert.equal(levelOf(0.05), 1);
});

test('malformed slots dropped, no NaN', () => {
  const st = { state: 'x', attributes: { slots: [
    { time: '2026-12-06T18:45:00Z', dur: 5, mm: 1, wet: true, src: 'radar' },
    { time: 'garbage', dur: 5, mm: 1 }, { dur: 5, mm: 1 },
    { time: '2026-12-06T18:50:00Z', dur: 0, mm: 1 },
    { time: '2026-12-06T18:55:00Z', dur: 5, mm: null },
    { time: '2026-12-06T19:00:00Z', dur: 5, mm: 0, src: 'model' }] } };
  const m = cardModel(st, now, 'en');
  assert.equal(m.bars.length, 2);
  assert.ok(!JSON.stringify(m.bars).includes('null'));
  m.bars.forEach(b => assert.ok(Number.isFinite(b.left) && Number.isFinite(b.width)));
});

test('missing entity vs unavailable vs unknown', () => {
  assert.equal(cardModel(undefined, now, 'en', 'sensor.x').headline, 'Entity not found: sensor.x');
  assert.match(cardModel(undefined, now, 'he', 'sensor.x').headline, /sensor\.x$/);
  assert.notEqual(cardModel(undefined, now, 'he', 'sensor.x').headline, cardModel({ state: 'unavailable' }, now, 'he').headline);
  const u = cardModel({ state: 'unknown', attributes: {} }, now, 'en');
  assert.equal(u.headline, 'Unavailable');
  assert.equal(u.bars.length, 0);
});

test('attributes without ims/slots/walk_windows', () => {
  const m = cardModel({ state: 'Dry', attributes: {} }, now, 'en');
  assert.equal(m.headline, 'Dry');
  assert.deepEqual([m.bars, m.walks, m.hourly, m.current], [[], [], [], null]);
});

test('he-IL renders RTL, skips re-render for same state, falls back on error', async () => {
  const reg = globalThis.customElements.get('rain-radar-card');
  const el = new reg();
  el.setConfig({ entity: 'sensor.rain_radar_summary' });
  const states = { 'sensor.rain_radar_summary': fx };
  el.hass = { locale: { language: 'he-IL' }, states };
  const first = el.shadowRoot.innerHTML;
  assert.match(first, /dir="rtl"/);
  el.shadowRoot.innerHTML = 'sentinel';
  el.hass = { locale: { language: 'he-IL' }, states };
  assert.equal(el.shadowRoot.innerHTML, 'sentinel');
  el.hass = { locale: { language: 'en' }, states: {} };
  assert.match(el.shadowRoot.innerHTML, /Entity not found: sensor\.rain_radar_summary/);
  const bad = { state: 'x', get attributes() { throw new Error('boom'); } };
  el.hass = { locale: { language: 'en' }, states: { 'sensor.rain_radar_summary': bad } };
  assert.match(el.shadowRoot.innerHTML, /Unavailable/);
});
