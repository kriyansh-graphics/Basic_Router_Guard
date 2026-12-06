// Run with:  npm test      (uses Node's built-in test runner, no extra packages)
const test = require("node:test");
const assert = require("node:assert");
const { createMonitor } = require("../src/monitor");

const quiet = { info() {}, warn() {}, error() {} };
const cfg = { wifiType: 1, scanIntervalMinutes: 2 };

function setup({ rows, online = [], wifi = true }) {
    const calls = { activity: [], duration: [], wifi: [], alerts: [] };
    const world = { rows, online, wifi, dbDown: false, time: new Date("2026-01-10T10:00:00Z") };

    const router = {
        getConnectedDevices: async () => world.online.map((m) => ({ MACAddress: m })),
        getWifiOnOffStatus: async () => [{ frequency: 1, ssid: "MAIN", isEnabled: world.wifi }],
        disableWifi: async (on) => { calls.wifi.push(on); world.wifi = on; return true; },
    };
    const db = {
        fetchMacUsageSummary: async () => (world.dbDown ? null : world.rows),
        logActivity: async (...a) => { calls.activity.push(a); return true; },
        logDuration: async (...a) => { calls.duration.push(a); return true; },
        closeAllOpenSessionsWithDuration: async () => true,
    };
    const monitor = createMonitor({
        router, db, config: cfg, log: quiet,
        alert: (m) => calls.alerts.push(m), now: () => world.time,
    });
    return { monitor, calls, world };
}

const tv = (used, max = 50) => ({ mac_address: "A0:D0:5B:92:83:31", nick_name: "TV", max_allowed_time: max, on_time_today: used });

test("records a session start when a device appears on the router", async () => {
    const { monitor, calls } = setup({ rows: [tv(0)], online: ["a0-d0-5b-92-83-31"] });
    await monitor.runCycle();
    assert.strictEqual(calls.activity.length, 1);
    assert.strictEqual(calls.activity[0][0], "A0:D0:5B:92:83:31");
});

test("records minutes while connected and closes the session on disconnect", async () => {
    const { monitor, calls, world } = setup({ rows: [tv(0)], online: ["a0:d0:5b:92:83:31"] });
    await monitor.runCycle();
    world.time = new Date("2026-01-10T10:05:00Z");
    await monitor.runCycle();
    assert.deepStrictEqual(calls.duration.at(-1).slice(2), [null, 5]);

    world.online = [];
    world.time = new Date("2026-01-10T10:08:00Z");
    await monitor.runCycle();
    const last = calls.duration.at(-1);
    assert.strictEqual(last[3], 8);
    assert.ok(last[2] instanceof Date, "off_time is set on disconnect");
});

test("switches Wi-Fi OFF when a limit is reached, and ON again afterwards", async () => {
    const { monitor, calls, world } = setup({ rows: [tv(50)] });
    await monitor.runCycle();
    assert.deepStrictEqual(calls.wifi, [false]);
    assert.deepStrictEqual(calls.alerts, ["Wifi Disabled due to Limit Exceeded"]);

    world.rows = [tv(10)]; // next day / limit raised
    await monitor.runCycle();
    assert.deepStrictEqual(calls.wifi, [false, true]);
});

test("a database outage never flips the Wi-Fi", async () => {
    const { monitor, calls, world } = setup({ rows: [tv(50)] });
    await monitor.runCycle();                 // Wi-Fi goes OFF (limit reached)
    world.dbDown = true;
    await monitor.runCycle();                 // DB down: must NOT turn Wi-Fi back on
    assert.deepStrictEqual(calls.wifi, [false]);
});

test("closes yesterday's row at midnight (UTC) and continues today", async () => {
    const { monitor, calls, world } = setup({ rows: [tv(0)], online: ["a0:d0:5b:92:83:31"] });
    world.time = new Date("2026-01-10T23:58:00Z");
    await monitor.runCycle();
    world.time = new Date("2026-01-11T00:03:00Z");
    await monitor.runCycle();

    const closed = calls.duration.find((c) => c[1] === "2026-01-10" && c[2] instanceof Date);
    assert.strictEqual(closed[3], 2, "2 minutes belong to the old day");
    assert.strictEqual(calls.activity.at(-1)[1].toISOString(), "2026-01-11T00:00:00.000Z");
});

test("stops watching a device that was disabled in Settings", async () => {
    const { monitor, world, calls } = setup({ rows: [tv(0)], online: ["a0:d0:5b:92:83:31"] });
    await monitor.runCycle();
    world.rows = [];
    world.time = new Date("2026-01-10T10:04:00Z");
    await monitor.runCycle();
    assert.strictEqual(monitor._devices.size, 0);
    assert.ok(calls.duration.some((c) => c[2] instanceof Date), "open session was closed");
});
