// Rain Radar Lovelace card: standalone vanilla ES module, no build step.
const T = {
  en: { unavailable: 'Unavailable', walks: 'Walk windows', hourly: 'Next hours', feels: '', humidity: 'Humidity', wind: 'Wind', gust: 'Gust', uv: 'UV', radar: 'Radar', model: 'Model', attribution: 'IMS · Open-Meteo', now: 'Now', notFound: 'Entity not found: ', kmh: 'km/h' },
  he: { unavailable: 'לא זמין', walks: 'חלונות הליכה', hourly: 'שעות הקרובות', humidity: 'לחות', wind: 'רוח', gust: 'משבים', uv: 'UV', radar: 'מכ״ם', model: 'מודל', attribution: 'IMS · Open-Meteo', now: 'עכשיו', notFound: 'הישות לא נמצאה: ', kmh: 'קמ״ש' },
};

export function levelOf(rateMmH) {
  if (!(rateMmH > 0)) return 0;
  if (rateMmH < 2.5) return 1;
  if (rateMmH < 10) return 2; // same bands as runner/entities.js intensityOf
  return 3;
}

export function weatherCodeIcon(code, hour) {
  const c = Number(code);
  const night = hour < 6 || hour >= 20;
  if (c >= 1010 && c <= 1030) return night ? '🌙' : '☀️';
  if (c >= 1060 && c <= 1080) return night ? '🌛' : '⛅';
  if (c >= 1140 && c <= 1160) return '☁️';
  if (c >= 1220 && c <= 1260) return '🌦️';
  if (c >= 1270 && c <= 1290) return '🌫️';
  if (c >= 1310 && c <= 1350) return '⛈️';
  if (c >= 1510 && c <= 1590) return '🌧️';
  return night ? '🌙' : '🌡️';
}

function hhmm(iso) {
  const d = new Date(iso);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export function cardModel(stateObj, nowMs = Date.now(), lang = 'en', entityId = '') {
  const t = T[lang] || T.en;
  const state = stateObj && stateObj.state;
  const a = (stateObj && stateObj.attributes) || {};
  if (!stateObj) {
    return { headline: t.notFound + entityId, detail: '', bars: [], walks: [], current: null, hourly: [], notFound: true };
  }
  if (state === 'unavailable' || state === 'unknown') {
    return { headline: t.unavailable, detail: '', bars: [], walks: [], current: null, hourly: [] };
  }
  const slots = (Array.isArray(a.slots) ? a.slots : []).filter(s => s && Number.isFinite(new Date(s.time).getTime())
    && Number.isFinite(s.mm) && Number.isFinite(s.dur) && s.dur > 0);
  let bars = [];
  if (slots.length) {
    const starts = slots.map(s => new Date(s.time).getTime());
    const t0 = Math.min(...starts);
    const t1 = Math.max(...slots.map((s, i) => starts[i] + s.dur * 60000));
    const span = t1 - t0 || 1;
    bars = slots.map((s, i) => ({
      left: (starts[i] - t0) / span * 100,
      width: s.dur * 60000 / span * 100,
      level: levelOf(s.mm * 60 / s.dur),
      src: s.src,
    }));
  }
  const ims = a.ims || null;
  const current = ims && ims.current ? { place: ims.place, ...ims.current,
    icon: weatherCodeIcon(ims.current.code, new Date(nowMs).getHours()) } : null;
  const hourly = ims && Array.isArray(ims.hourly)
    ? ims.hourly.filter(h => new Date(h.time).getTime() > nowMs - 3600000).map(h => ({
        time: hhmm(h.time), temp: h.temp, icon: weatherCodeIcon(h.code, new Date(h.time).getHours()) }))
    : [];
  return {
    headline: state,
    detail: a.detail || '',
    bars,
    walks: Array.isArray(a.walk_windows) ? a.walk_windows : [],
    current,
    hourly,
    start: slots.length ? hhmm(slots[0].time) : '',
    end: slots.length ? hhmm(new Date(new Date(slots[slots.length - 1].time).getTime() + slots[slots.length - 1].dur * 60000).toISOString()) : '',
  };
}

const STYLE = `
:host { display: block; }
ha-card { padding: 16px; overflow: hidden; box-sizing: border-box; }
.root { color: var(--primary-text-color, #212121); min-width: 0; }
.root[dir=rtl] { text-align: right; }
.bars, .axis { direction: ltr; }
bdi { unicode-bidi: isolate; }
.title { font-size: 1.1em; font-weight: 500; margin-bottom: 8px; }
.headline { font-size: 1.3em; font-weight: 500; overflow-wrap: anywhere; }
.detail { color: var(--secondary-text-color, #727272); margin-top: 2px; overflow-wrap: anywhere; }
.bars { position: relative; height: 36px; margin: 14px 0 4px; background: var(--divider-color, #e0e0e0); border-radius: 4px; overflow: hidden; }
.bar { position: absolute; bottom: 0; box-sizing: border-box; background: var(--primary-color, #03a9f4); }
.bar.l0 { height: 4%; opacity: .25; } .bar.l1 { height: 35%; } .bar.l2 { height: 65%; } .bar.l3 { height: 100%; }
.bar.model { background-image: repeating-linear-gradient(45deg, transparent 0 3px, var(--card-background-color, #fff) 3px 5px); opacity: .85; }
.axis { display: flex; justify-content: space-between; font-size: .8em; color: var(--secondary-text-color, #727272); }
.legend { font-size: .8em; color: var(--secondary-text-color, #727272); margin-top: 4px; }
.legend i { display: inline-block; width: 12px; height: 10px; vertical-align: middle; background: var(--primary-color, #03a9f4); margin-inline: 4px 2px; }
.legend i.m { background-image: repeating-linear-gradient(45deg, transparent 0 3px, var(--card-background-color, #fff) 3px 5px); }
.sec { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--divider-color, #e0e0e0); }
.sec h4 { margin: 0 0 4px; font-size: .85em; font-weight: 500; color: var(--secondary-text-color, #727272); }
.walk { display: flex; flex-wrap: wrap; gap: 4px 8px; justify-content: space-between; }
.walk span:first-child { color: var(--secondary-text-color, #727272); }
.cur { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.cur .big { font-size: 1.6em; }
.cur .meta { color: var(--secondary-text-color, #727272); font-size: .85em; }
.hourly { display: flex; gap: 4px; flex-wrap: wrap; }
.hourly div { flex: 1 1 40px; min-width: 40px; text-align: center; font-size: .85em; }
.attr { margin-top: 10px; font-size: .75em; color: var(--secondary-text-color, #727272); text-align: end; }
`;

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function renderCard(model, cfg, lang) {
  const t = T[lang] || T.en;
  const rtl = lang === 'he';
  const p = [];
  if (cfg.title) p.push(`<div class="title">${esc(cfg.title)}</div>`);
  p.push(`<div class="headline"><bdi>${esc(model.headline)}</bdi></div>`);
  if (model.detail) p.push(`<div class="detail"><bdi>${esc(model.detail)}</bdi></div>`);
  if (cfg.show_bars !== false && model.bars.length) {
    p.push('<div class="bars">' + model.bars.map(b =>
      `<div class="bar l${b.level} ${b.src === 'model' ? 'model' : 'radar'}" style="left:${b.left.toFixed(2)}%;width:${b.width.toFixed(2)}%"></div>`).join('') + '</div>');
    p.push(`<div class="axis"><span>${esc(model.start)}</span><span>${esc(model.end)}</span></div>`);
    p.push(`<div class="legend"><i></i>${t.radar} <i class="m"></i>${t.model}</div>`);
  }
  if (model.walks.length) {
    p.push(`<div class="sec"><h4>${t.walks}</h4>` + model.walks.map(w =>
      `<div class="walk"><span><bdi>${esc(w.label)}</bdi></span><span><bdi>${esc(w.text)}</bdi></span></div>`).join('') + '</div>');
  }
  if (cfg.show_current !== false && model.current) {
    const c = model.current;
    const m = [];
    if (c.place) m.push(`<span><bdi>${esc(c.place)}</bdi></span>`);
    m.push(`<span>${t.humidity} <bdi>${esc(c.humidity)}%</bdi></span>`);
    m.push(`<span>${t.wind} <bdi>${esc(c.wind)} ${t.kmh}</bdi></span>`);
    m.push(`<span>${t.gust} <bdi>${esc(c.gust)}</bdi></span>`);
    m.push(`<span>${t.uv} <bdi>${esc(c.uv)}</bdi></span>`);
    p.push(`<div class="sec"><div class="cur"><span class="big"><bdi>${c.icon} ${esc(c.temp)}°</bdi></span><span class="meta">${m.join(' · ')}</span></div></div>`);
  }
  if (cfg.show_hourly !== false && model.hourly.length) {
    p.push(`<div class="sec"><h4>${t.hourly}</h4><div class="hourly">` + model.hourly.map(h =>
      `<div><div><bdi>${esc(h.time)}</bdi></div><div>${h.icon}</div><div>${esc(h.temp)}°</div></div>`).join('') + '</div></div>');
  }
  p.push(`<div class="attr">${t.attribution}</div>`);
  return `<style>${STYLE}</style><ha-card><div class="root" dir="${rtl ? 'rtl' : 'ltr'}">${p.join('')}</div></ha-card>`;
}

if (typeof HTMLElement !== 'undefined' && typeof customElements !== 'undefined') {
  class RainRadarCard extends HTMLElement {
    constructor() { super(); this.attachShadow({ mode: 'open' }); this._cfg = null; }
    setConfig(config) {
      if (!config || !config.entity) throw new Error('Entity required');
      this._cfg = config;
      this._render();
    }
    set hass(hass) { this._hass = hass; this._render(); }
    getCardSize() { return 4; }
    static getStubConfig() { return { entity: 'sensor.rain_radar_summary' }; }
    _render() {
      if (!this._cfg || !this._hass) return;
      const loc = this._hass.locale;
      const lg = String((loc && loc.language) || this._hass.language || '');
      const lang = lg.startsWith('he') ? 'he' : 'en';
      const st = this._hass.states && this._hass.states[this._cfg.entity];
      if (this._rendered && st === this._lastSt && lang === this._lastLang && this._cfg === this._lastCfg) return;
      let html;
      try {
        html = renderCard(cardModel(st, Date.now(), lang, this._cfg.entity), this._cfg, lang);
      } catch (e) {
        html = renderCard(cardModel({ state: 'unavailable', attributes: {} }, Date.now(), lang), this._cfg, lang);
      }
      this._lastSt = st; this._lastLang = lang; this._lastCfg = this._cfg; this._rendered = true;
      this.shadowRoot.innerHTML = html;
    }
  }
  if (!customElements.get('rain-radar-card')) customElements.define('rain-radar-card', RainRadarCard);
  window.customCards = window.customCards || [];
  if (!window.customCards.some(c => c.type === 'rain-radar-card')) window.customCards.push({ type: 'rain-radar-card', name: 'Rain Radar', description: 'Rain nowcast from sensor.rain_radar_summary' });
}
