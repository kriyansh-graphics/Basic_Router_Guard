// Loads .env (no extra dependency) and exposes one typed config object.
const fs = require("fs");
const path = require("path");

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

const ssid = env("CONTROLLED_SSID", "main").toLowerCase();

const config = {
    root: ROOT,
    supabase: {
        url: env("SUPABASE_URL"),
        key: env("SUPABASE_KEY"),
    },
    router: {
        type: env("ROUTER_TYPE", "tplink").toLowerCase(),
        ip: env("ROUTER_IP"),
        port: num("ROUTER_PORT", 80),
        password: env("ROUTER_PASSWORD"),
    },
    // Which Wi-Fi network gets switched off when a limit is reached: 1 = main, 2 = guest
    wifiType: ssid === "guest" ? 2 : 1,
    scanIntervalMinutes: num("SCAN_INTERVAL_MINUTES", 2),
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
