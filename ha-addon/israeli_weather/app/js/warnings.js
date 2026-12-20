// Official IMS weather warnings that apply to one IMS town: one copy, shared by the web page and the Home Assistant runner.
//   Browser: <script src="js/warnings.js"> defines imsWarnings.
//   Node:    require('../js/warnings') → { activeWarnings }.
// No DOM, no network: the caller fetches /<lang>/ims_alerts and knows the town.
(function (root) {
    'use strict';

    // IMS severity ids: 2-3 yellow, 4-5 orange, 6-7 red (early warnings count at their colour); 0 green and 8 grey are not warnings.
    const LEVEL_OF_SEVERITY = { 2: 'yellow', 3: 'yellow', 4: 'orange', 5: 'orange', 6: 'red', 7: 'red' };
    const LEVEL_RANK = { none: 0, yellow: 1, orange: 2, red: 3 };

    // 'YYYY-MM-DD HH:mm:ss' read in the machine's own time zone (the Node runner runs with TZ set to Israel's).
    // The page passes nowcast.js's Israel-time parser instead, so it is right in any browser time zone.
    function localMs(s) {
        const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(s || ''));
        return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : NaN;
    }

    // json: IMS /<lang>/ims_alerts response. town: { rid, seaRid }. Warnings come as region ids; a region may be a
    // parent (North, Center, All of Israel) whose child list holds the town's region.
    // parseMs: (IMS time string) → ms, default localMs.
    function activeWarnings(json, town, nowMs, lang = 'en', parseMs = localMs) {
        const data = json && json.data;
        const meta = (data && data.warnings_metadata) || {};
        const mine = [town && town.rid, town && town.seaRid].filter(Boolean).map(String);
        const covers = region => {
            const r = String(region);
            if (mine.includes(r)) return true;
            const kids = meta.parent_regions && meta.parent_regions['r-' + r] && meta.parent_regions['r-' + r].child_reglist;
            return !!kids && Object.values(kids).some(k => mine.includes(String(k)));
        };
        const warnings = [];
        for (const a of (data && data.alerts) || []) {
            const level = LEVEL_OF_SEVERITY[a.severity_id];
            if (!level) continue;
            const from = parseMs(a.valid_from), to = parseMs(a.valid_to);
            if (!(from <= nowMs && nowMs <= to)) continue;
            if (!(Array.isArray(a.regions) ? a.regions : []).some(covers)) continue;
            warnings.push({
                type: meta.ims_warning_type?.[a.warning_type_id]?.name ?? String(a.warning_type_id),
                severity: meta.warning_severity?.[a.severity_id]?.severity_name ?? String(a.severity_id),
                level,
                from: new Date(from).toISOString(),
                to: new Date(to).toISOString(),
                title: String((lang === 'he' ? a.full_he : a.full_en) ?? a.full_en ?? '').trim(),
                text: String(a.text ?? '').trim()
            });
        }
        warnings.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || (a.from < b.from ? -1 : 1));
        return { level: warnings.length ? warnings[0].level : 'none', count: warnings.length, warnings, stale: false };
    }

    const api = { activeWarnings };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.imsWarnings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
