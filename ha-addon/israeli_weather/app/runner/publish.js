'use strict';

const { entityDefs } = require('./entities');

const AVAILABILITY_TOPIC = 'rain_radar/status';
const ONLINE = 'online';
const OFFLINE = 'offline';
const attrTopic = d => `rain_radar/${d.key}/attributes`;
// Attributes of an entity: the summary keeps the legacy `attributes`, the others come from `entityAttributes`.
const attrsOf = (d, states) => (d.key === 'summary' ? states.attributes : states.entityAttributes && states.entityAttributes[d.key]) || null;

const entityId = d => `${d.component}.rain_radar_${d.key}`;
const stateTopic = d => `rain_radar/${d.key}/state`;

function discoveryConfig(d, version) {
    const cfg = {
        name: d.name,
        unique_id: `rain_radar_${d.key}`,
        default_entity_id: entityId(d),
        has_entity_name: true,
        state_topic: stateTopic(d),
        availability_topic: AVAILABILITY_TOPIC,
        payload_available: ONLINE,
        payload_not_available: OFFLINE,
        expire_after: 1200,
        device: {
            identifiers: ['rain_radar'],
            name: 'Rain radar',
            manufacturer: 'israeliWeather2day',
            model: 'IMS nowcast add-on',
            sw_version: version
        }
    };
    if (d.unit !== undefined) cfg.unit_of_measurement = d.unit;
    if (d.device_class !== undefined) cfg.device_class = d.device_class;
    if (d.state_class !== undefined) cfg.state_class = d.state_class;
    if (d.options !== undefined) cfg.options = d.options;
    if (d.icon !== undefined) cfg.icon = d.icon;
    if (d.component === 'binary_sensor') { cfg.payload_on = 'ON'; cfg.payload_off = 'OFF'; }
    if (d.attrs) cfg.json_attributes_topic = attrTopic(d);
    return cfg;
}

function mqttState(d, v) {
    if (v === null || v === undefined) return 'None';
    if (d.component === 'binary_sensor') return v ? 'ON' : 'OFF';
    return String(v);
}

function restState(d, v) {
    if (v === null || v === undefined) return 'unknown';
    if (d.component === 'binary_sensor') return v ? 'on' : 'off';
    return String(v);
}

function restAttributes(d, states) {
    const a = { friendly_name: 'Rain radar ' + d.name };
    if (d.unit !== undefined) a.unit_of_measurement = d.unit;
    if (d.device_class !== undefined) a.device_class = d.device_class;
    if (d.icon !== undefined) a.icon = d.icon;
    if (d.state_class !== undefined) a.state_class = d.state_class;
    if (d.options !== undefined) a.options = d.options;
    if (d.attrs) Object.assign(a, attrsOf(d, states) || {});
    return a;
}

function createPublisher({ mode, mqtt, rest, lang, version }) {
    const defs = entityDefs(lang);

    if (mode === 'mqtt') {
        let last = null;
        const pubStates = states => {
            for (const d of defs) mqtt.publish(stateTopic(d), mqttState(d, states[d.key]), { retain: true });
            for (const d of defs) if (d.attrs) mqtt.publish(attrTopic(d), JSON.stringify(attrsOf(d, states) || {}), { retain: true });
        };
        mqtt.on('connect', () => {
            for (const d of defs) {
                mqtt.publish(`homeassistant/${d.component}/rain_radar/${d.key}/config`,
                    JSON.stringify(discoveryConfig(d, version)), { retain: true });
            }
            mqtt.publish(AVAILABILITY_TOPIC, ONLINE, { retain: true });
            if (last) pubStates(last);
        });
        return {
            async publish(states) {
                if (!states) return;
                last = states;
                pubStates(states);
            },
            async close() {
                mqtt.publish(AVAILABILITY_TOPIC, OFFLINE, { retain: true });
                mqtt.end();
            }
        };
    }

    const base = (rest && rest.base) || 'http://supervisor';
    const token = rest && rest.token;
    const fetchFn = (rest && rest.fetchFn) || fetch;
    return {
        async publish(states) {
            if (!states) return;
            for (const d of defs) {
                const id = entityId(d);
                try {
                    const res = await fetchFn(`${base}/core/api/states/${id}`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ state: restState(d, states[d.key]), attributes: restAttributes(d, states) })
                    });
                    if (!res.ok) console.error(`rest publish failed: ${id} status ${res.status}`);
                } catch (e) {
                    console.error(`rest publish failed: ${id} network error`);
                }
            }
        },
        async markUnknown() {
            for (const d of defs) {
                const id = entityId(d);
                try {
                    const res = await fetchFn(`${base}/core/api/states/${id}`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ state: 'unknown', attributes: restAttributes(d, {}) })
                    });
                    if (!res.ok) console.error(`rest publish failed: ${id} status ${res.status}`);
                } catch (e) {
                    console.error(`rest publish failed: ${id} network error`);
                }
            }
        },
        async close() {}
    };
}

module.exports = { createPublisher, AVAILABILITY_TOPIC, ONLINE, OFFLINE };
