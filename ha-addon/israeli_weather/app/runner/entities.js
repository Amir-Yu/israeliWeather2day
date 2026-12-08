'use strict';

const MODEL_CONFIDENCE = 30;
const HORIZON_MIN = 360;

function intensityOf(rateMmH) {
    if (!(rateMmH > 0)) return 'none';
    if (rateMmH < 2.5) return 'light';
    if (rateMmH < 10) return 'moderate';
    return 'heavy';
}

function computeStates(NC, res, ims, nowMs, { soonLeadMin = 15, soonConfidence = 50, lang = 'en', addon = null } = {}) {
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

    return {
        raining, rain_soon, starts_in, stops_in, intensity, confidence,
        summary: String(headline == null ? '' : headline).slice(0, 255),
        attributes: {
            detail,
            walk_windows: NC.findWalkWindows(slots, lang),
            slots: attrSlots,
            source: res.radarOk ? 'radar+model' : 'model only',
            updated: new Date(nowMs).toISOString(),
            ims: ims === undefined ? null : ims,
            // The add-on's slug, so the dashboard map card can open its ingress page without admin rights
            ...(addon ? { addon } : {})
        }
    };
}

const NAMES = {
    en: { raining: 'Raining', rain_soon: 'Rain soon', starts_in: 'Rain starts in', stops_in: 'Rain stops in',
          intensity: 'Rain intensity', confidence: 'Forecast confidence', summary: 'Rain summary' },
    he: { raining: 'יורד גשם', rain_soon: 'גשם בקרוב', starts_in: 'גשם מתחיל בעוד', stops_in: 'גשם נפסק בעוד',
          intensity: 'עוצמת גשם', confidence: 'ודאות התחזית', summary: 'תחזית גשם' }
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
        { component: 'sensor', key: 'summary', name: n.summary, icon: 'mdi:message-text' }
    ];
}

module.exports = { intensityOf, computeStates, entityDefs, MODEL_CONFIDENCE };
