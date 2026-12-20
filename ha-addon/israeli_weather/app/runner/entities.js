'use strict';

const MODEL_CONFIDENCE = 30;
const HORIZON_MIN = 360;
const OUTLOOK_SOURCE = 'Israel Meteorological Service';
const WARNING_LEVELS = ['none', 'yellow', 'orange', 'red'];

function intensityOf(rateMmH) {
    if (!(rateMmH > 0)) return 'none';
    if (rateMmH < 2.5) return 'light';
    if (rateMmH < 10) return 'moderate';
    return 'heavy';
}

const NO_WARNINGS = { en: 'No active warnings', he: 'אין אזהרות פעילות' };

// IMS warnings for the home town: level of the worst one, a headline and the full list (IMS's own wording).
function warningStates(warnings, lang) {
    if (!warnings) return { warning_level: null, warning_summary: null, attrs: null };
    let headline = NO_WARNINGS[lang] || NO_WARNINGS.en;
    if (warnings.count > 0) {
        const w = warnings.warnings[0];
        headline = `${w.severity}: ${w.type}` + (warnings.count > 1 ? ` (+${warnings.count - 1})` : '');
    }
    return {
        warning_level: warnings.level,
        warning_summary: headline.slice(0, 255),
        attrs: { count: warnings.count, warnings: warnings.warnings, place: warnings.place ?? null, stale: !!warnings.stale, source: OUTLOOK_SOURCE }
    };
}

// IMS hourly forecast: rain amount and the highest chance over the next 6 hours, plus 24 h of detail.
function outlookStates(outlook, place) {
    if (!outlook || outlook.length === 0) return { rain_next_6h: null, rain_chance_6h: null, attrs: null };
    const six = outlook.slice(0, 6);
    return {
        rain_next_6h: Math.round(six.reduce((s, h) => s + h.mm, 0) * 10) / 10,
        rain_chance_6h: Math.max(...six.map(h => h.chance)),
        attrs: { hourly: outlook, place: place ?? null, source: OUTLOOK_SOURCE }
    };
}

function computeStates(NC, res, ims, nowMs, { soonLeadMin = 15, soonConfidence = 50, lang = 'en', addon = null, warnings = null } = {}) {
    if (!res) return null;
    const slots = res.slots || [];
    const firstWet = slots.findIndex(s => s.wet);
    const raining = slots.length > 0 && slots[0].wet === true;

    const starts_in = firstWet < 0 ? null
        : raining ? 0
        : Math.max(1, Math.round((slots[firstWet].time.getTime() - nowMs) / 60000));   // never 0 unless raining

    let stops_in = null;
    if (raining) {
        const i = NC.dryRunStart(slots, 0, NC.RAIN_MIN_DRY_MIN);
        if (i < slots.length) stops_in = Math.max(0, Math.round((slots[i].time.getTime() - nowMs) / 60000));
    }

    const start = firstWet < 0 ? null : slots[raining ? 0 : firstWet];
    let confidence = null;
    if (start) confidence = start.src === 'model' ? MODEL_CONFIDENCE : Math.round((start.frac || 0) * 100);
    const intensity = start ? intensityOf(start.mm * 60 / start.dur) : 'none';
    const rain_soon = starts_in !== null && starts_in <= soonLeadMin && confidence >= soonConfidence;

    const { headline, detail } = NC.describeRain(slots, lang);   // text in the add-on's `language`
    const horizon = nowMs + HORIZON_MIN * 60000;
    const attrSlots = slots.filter(s => s.time.getTime() < horizon).map(s => {
        const o = { time: s.time.toISOString(), dur: s.dur, mm: s.mm, wet: s.wet, src: s.src };
        if (s.frac !== undefined) o.frac = s.frac;
        return o;
    });

    const { outlook, ...imsAttr } = ims || {};   // the 24 h outlook is published on its own entity, not on the summary
    const wState = warningStates(warnings, lang);
    const oState = outlookStates(outlook, ims && ims.place);

    return {
        raining, rain_soon, starts_in, stops_in, intensity, confidence,
        summary: String(headline == null ? '' : headline).slice(0, 255),
        warning_level: wState.warning_level,
        warning_summary: wState.warning_summary,
        rain_next_6h: oState.rain_next_6h,
        rain_chance_6h: oState.rain_chance_6h,
        entityAttributes: { warning_summary: wState.attrs, rain_next_6h: oState.attrs },
        attributes: {
            detail,
            walk_windows: NC.findWalkWindows(slots, lang),
            slots: attrSlots,
            source: res.radarOk ? 'radar+model' : 'model only',
            updated: new Date(nowMs).toISOString(),
            ims: ims === undefined || ims === null ? null : imsAttr,
            // The add-on's slug, so the dashboard map card can open its ingress page without admin rights
            ...(addon ? { addon } : {})
        }
    };
}

const NAMES = {
    en: { raining: 'Raining', rain_soon: 'Rain soon', starts_in: 'Rain starts in', stops_in: 'Rain stops in',
          intensity: 'Rain intensity', confidence: 'Forecast confidence', summary: 'Rain summary',
          warning_level: 'Weather warning', warning_summary: 'Warning summary',
          rain_next_6h: 'Rain next 6 hours', rain_chance_6h: 'Rain chance next 6 hours' },
    he: { raining: 'יורד גשם', rain_soon: 'גשם בקרוב', starts_in: 'גשם מתחיל בעוד', stops_in: 'גשם נפסק בעוד',
          intensity: 'עוצמת גשם', confidence: 'ודאות התחזית', summary: 'תחזית גשם',
          warning_level: 'אזהרת מזג אוויר', warning_summary: 'תקציר אזהרות',
          rain_next_6h: 'גשם ב-6 השעות הקרובות', rain_chance_6h: 'סיכוי לגשם ב-6 השעות הקרובות' }
};

function entityDefs(lang) {
    const n = NAMES[lang] || NAMES.en;
    return [
        { component: 'binary_sensor', key: 'raining', name: n.raining, device_class: 'moisture', icon: 'mdi:weather-pouring' },
        { component: 'binary_sensor', key: 'rain_soon', name: n.rain_soon, device_class: 'moisture', icon: 'mdi:weather-cloudy-clock' },
        { component: 'sensor', key: 'starts_in', name: n.starts_in, unit: 'min', device_class: 'duration', icon: 'mdi:timer-sand' },
        { component: 'sensor', key: 'stops_in', name: n.stops_in, unit: 'min', device_class: 'duration', icon: 'mdi:timer-sand-complete' },
        { component: 'sensor', key: 'intensity', name: n.intensity, device_class: 'enum', options: ['none', 'light', 'moderate', 'heavy'], icon: 'mdi:weather-rainy' },
        { component: 'sensor', key: 'confidence', name: n.confidence, unit: '%', icon: 'mdi:gauge' },
        { component: 'sensor', key: 'summary', name: n.summary, icon: 'mdi:message-text', attrs: true },
        { component: 'sensor', key: 'warning_level', name: n.warning_level, device_class: 'enum', options: WARNING_LEVELS, icon: 'mdi:alert-outline' },
        { component: 'sensor', key: 'warning_summary', name: n.warning_summary, icon: 'mdi:alert-circle-outline', attrs: true },
        { component: 'sensor', key: 'rain_next_6h', name: n.rain_next_6h, unit: 'mm', device_class: 'precipitation', icon: 'mdi:weather-rainy', attrs: true },
        { component: 'sensor', key: 'rain_chance_6h', name: n.rain_chance_6h, unit: '%', icon: 'mdi:water-percent' }
    ];
}

module.exports = { intensityOf, computeStates, entityDefs, MODEL_CONFIDENCE };
