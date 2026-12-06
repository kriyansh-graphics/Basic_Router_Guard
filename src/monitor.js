// The monitoring logic. All outside dependencies (router, database, voice alerts,
// clock) are passed in, so the same code runs for real and in tests.
//
// One cycle every SCAN_INTERVAL_MINUTES:
//   1. read the device list + today's usage from the DB
//   2. ask the router who is connected, and record on/off sessions
//   3. read usage again and, if any device is over its limit, switch Wi-Fi off
//      (and switch it back on once nobody is over the limit)

const { dayKey, sleep } = require("./util");

const normMac = (mac) => String(mac).toLowerCase().trim().replace(/-/g, ":");
const startOfNextDayUtc = (date) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));

function createMonitor({ router, db, alert, config, log = console, now = () => new Date() }) {
    const devices = new Map(); // normalised MAC -> state
    let wifiOn = null;         // real state of the controlled SSID (null = not known yet)
    let lastLoadOk = false;
    let busy = false;
    let timer = null;

    // ---------- 1. device list + usage from the DB ----------

    async function loadDevices() {
        const rows = await db.fetchMacUsageSummary();
        if (!Array.isArray(rows)) {
            lastLoadOk = false;
            return false; // DB unreachable: keep what we know, never act on it
        }

        const seen = new Set();
        for (const row of rows) {
            if (!row || !row.mac_address) continue;
            const key = normMac(row.mac_address);
            seen.add(key);

            const max = Number(row.max_allowed_time) || 0;
            const used = Number(row.on_time_today) || 0;
            const state = devices.get(key) || {
                mac: row.mac_address, connected: false, sessionStart: null, sessionDay: null,
            };
            state.nick = row.nick_name || "Unnamed device";
            state.max = max;
            state.used = used;
            state.limitReached = used >= max;
            devices.set(key, state);
        }

        // Device was disabled / removed in Settings: finish its session and stop watching it
        for (const [key, state] of devices) {
            if (seen.has(key)) continue;
            if (state.connected) await closeSession(state, now());
            devices.delete(key);
            log.info(`Stopped monitoring ${state.nick}`);
        }

        lastLoadOk = true;
        return true;
    }

    // ---------- 2. router scan + sessions ----------

    async function openSession(state, at) {
        state.connected = true;
        state.sessionStart = at;
        state.sessionDay = dayKey(at);
        await db.logActivity(state.mac, at, null, 0);
    }

    async function closeSession(state, at) {
        const minutes = Math.max(0, Math.floor((at - state.sessionStart) / 60000));
        await db.logDuration(state.mac, state.sessionDay, at, minutes);
        state.connected = false;
        state.sessionStart = null;
        return minutes;
    }

    async function scan() {
        const list = await router.getConnectedDevices();
        if (!Array.isArray(list)) {
            log.warn("Router scan skipped (no valid answer from router)");
            return false;
        }

        const online = new Set(list.filter((d) => d && d.MACAddress).map((d) => normMac(d.MACAddress)));
        const t = now();
        const today = dayKey(t);

        for (const [key, state] of devices) {
            const isOn = online.has(key);

            if (isOn && !state.connected) {
                await openSession(state, t);
                log.info(`[+] ${state.nick} connected`);
            } else if (isOn && state.connected) {
                if (state.sessionDay !== today) {
                    // Crossed the day boundary while connected: close yesterday's row exactly
                    // at the boundary and start today's row from there.
                    const boundary = startOfNextDayUtc(new Date(state.sessionStart));
                    await closeSession(state, boundary);
                    await openSession(state, boundary);
                }
                const minutes = Math.floor((t - state.sessionStart) / 60000);
                if (minutes > 0) await db.logDuration(state.mac, state.sessionDay, null, minutes);
            } else if (!isOn && state.connected) {
                const minutes = await closeSession(state, t);
                log.info(`[-] ${state.nick} disconnected (session ${minutes} min)`);
            }
        }
        return true;
    }

    // ---------- 3. Wi-Fi on / off ----------

    async function readWifiState() {
        const status = await router.getWifiOnOffStatus();
        if (!Array.isArray(status) || status.length === 0) return false;
        const entry = status.find((e) => e && e.frequency === config.wifiType);
        if (!entry) return false;
        wifiOn = !!entry.isEnabled;
        return true;
    }

    async function applyWifiPolicy() {
        if (!lastLoadOk) return; // don't change Wi-Fi on stale/unknown data
        if (wifiOn === null && !(await readWifiState())) return;

        const over = [...devices.values()].filter((d) => d.limitReached);
        const shouldBeOn = over.length === 0;
        if (wifiOn === shouldBeOn) return;

        log.info(shouldBeOn
            ? "Nobody is over the limit -> turning Wi-Fi ON"
            : `Limit reached by ${over.map((d) => d.nick).join(", ")} -> turning Wi-Fi OFF`);

        const result = await router.disableWifi(shouldBeOn, config.wifiType);
        if (result === true) {
            wifiOn = shouldBeOn;
            alert(shouldBeOn ? "Wifi Enabled Again" : "Wifi Disabled due to Limit Exceeded");
        } else {
            log.error("Router did not confirm the Wi-Fi change - will retry next cycle");
        }
    }

    // ---------- cycle + lifecycle ----------

    async function runCycle() {
        if (busy) {
            log.warn("Previous cycle still running - skipping this one");
            return;
        }
        busy = true;
        try {
            await loadDevices();
            await scan();
            await loadDevices(); // fresh usage numbers, including the minutes just recorded
            await applyWifiPolicy();
            log.info(`Cycle done: ${[...devices.values()]
                .map((d) => `${d.nick} ${d.used}/${d.max}min${d.connected ? " (online)" : ""}`)
                .join(" | ") || "no devices enabled"}`);
        } catch (err) {
            log.error("Cycle failed:", err.message || err);
        } finally {
            busy = false;
        }
    }

    async function start() {
        log.info("Monitor starting...");
        for (let attempt = 1; ; attempt++) {
            if (await readWifiState()) break;
            log.warn(`Router not reachable (attempt ${attempt}) - retrying in 60 s`);
            await sleep(60 * 1000);
        }
        log.info(`Router OK. Controlled Wi-Fi is currently ${wifiOn ? "ON" : "OFF"}`);

        await db.closeAllOpenSessionsWithDuration();
        await runCycle();
        timer = setInterval(runCycle, config.scanIntervalMinutes * 60 * 1000);
        log.info(`Monitoring every ${config.scanIntervalMinutes} minute(s)`);
    }

    function stop() {
        if (timer) clearInterval(timer);
        timer = null;
    }

    return { start, stop, runCycle, _devices: devices, _state: () => ({ wifiOn }) };
}

module.exports = { createMonitor, normMac };
