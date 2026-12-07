// Loads .env (no extra dependency) and exposes one typed config object.
const fs = require("fs");
const path = require("path");

const drivers = require("./router/drivers");

const ROOT = path.join(__dirname, "..");

function loadEnvFile(file) {
    if (!fs.existsSync(file)) return;
    for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq < 1) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        const q = val[0];
        if ((q === '"' || q === "'") && val.length >= 2 && val.endsWith(q)) val = val.slice(1, -1);
        if (process.env[key] === undefined) process.env[key] = val; // real env vars win over .env
    }
}

loadEnvFile(path.join(ROOT, ".env"));

const env = (name, fallback = "") => (process.env[name] || fallback).toString();
const num = (name, fallback) => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

const routerType = env("ROUTER_TYPE", "tplink").toLowerCase();
const driverInfo = drivers[routerType];

// CONTROLLED_SSID holds the Wi-Fi id chosen in setup (e.g. 1, 2 or 5). The older words main/guest still work.
const ssidRaw = env("CONTROLLED_SSID").toLowerCase();
const legacy = { main: 1, guest: 2 };
const wifiType = Number(ssidRaw) || legacy[ssidRaw] || (driverInfo ? driverInfo.ssids[0].id : 1);

const config = {
    root: ROOT,
    supabase: {
        url: env("SUPABASE_URL"),
        key: env("SUPABASE_KEY"),
    },
    router: {
        type: routerType,
        ip: env("ROUTER_IP"),
        port: num("ROUTER_PORT", driverInfo ? driverInfo.defaultPort : 80),
        username: env("ROUTER_USERNAME", "admin"),
        password: env("ROUTER_PASSWORD"),
    },
    routerLabel: driverInfo ? driverInfo.label : routerType,
    // Which Wi-Fi network gets switched off when a limit is reached (id from drivers.js)
    wifiType,
    scanIntervalMinutes: num("SCAN_INTERVAL_MINUTES", 2),
    // The three tunable "3"s (see .env.example):
    routerCheckTries: num("ROUTER_CHECK_TRIES", 3),                    // connection attempts per router check
    routerAlertAfterCycles: num("ROUTER_ALERT_AFTER_CYCLES", 3),       // failed cycles before the "router not answering" notice
    closeSessionsAfterCycles: num("CLOSE_SESSIONS_AFTER_CYCLES", 3),   // blind cycles before open sessions are closed
    webPort: num("WEB_PORT", 8080),
    voiceAlerts: env("VOICE_ALERTS", "on").toLowerCase() !== "off",
    debug: env("DEBUG", "0") === "1",
    // DRY_RUN=1: read router + database, but change nothing and write nothing
    dryRun: env("DRY_RUN", "0") === "1",
};

/** Returns a list of human-readable problems (empty = OK). */
config.validateForMonitor = () => {
    const problems = [];
    if (!config.supabase.url || !config.supabase.key) problems.push("Database is not connected - run: ./router.sh connect");
    if (!config.router.ip || !config.router.password) problems.push("Router is not set up - run: ./router.sh setup-router");
    return problems;
};

module.exports = config;
