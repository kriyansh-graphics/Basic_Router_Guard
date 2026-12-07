// Interactive setup commands (run through ./router.sh):
//   connect        link to the database (Vercel URL + PIN, or Supabase URL + key)
//   setup-router   choose router type, IP, password, which Wi-Fi to control
//   show-router    print the saved router settings (password hidden)
//   reset-router   erase the saved router settings, then set them up again
// Add --if-missing to skip a step that is already configured.
const path = require("path");
const readline = require("readline");
const { Writable } = require("stream");
const config = require("./config");
const drivers = require("./router/drivers");
const { setEnv, removeEnv, syncMissing } = require("./envfile");
const { checkNetwork, detectGateway } = require("./network");

const ENV_FILE = path.join(config.root, ".env");
const ENV_EXAMPLE = path.join(config.root, ".env.example");
const ROUTER_KEYS = ["ROUTER_TYPE", "ROUTER_IP", "ROUTER_USERNAME", "ROUTER_PASSWORD", "CONTROLLED_SSID"];

// ---------- prompts (typed text can be hidden for passwords) ----------

let rl = null;
let muted = false;

function openPrompt() {
    const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
    rl = readline.createInterface({ input: process.stdin, output: out, terminal: !!process.stdin.isTTY });
}
const closePrompt = () => rl && rl.close();

function ask(question, { hidden = false, def = "" } = {}) {
    return new Promise((resolve) => {
        process.stdout.write(def ? `${question} [${def}]: ` : `${question}: `);
        muted = hidden;
        rl.question("", (answer) => {
            muted = false;
            if (hidden) process.stdout.write("\n");
            resolve(answer.trim() || def);
        });
    });
}

const yes = async (question) => /^y(es)?$/i.test(await ask(`${question} (y/N)`));

// ---------- connect ----------

/** Asks the Vercel site for the Supabase URL + key. Throws a readable error. */
async function fetchConnection(baseUrl, pin, fetchImpl = fetch) {
    let base = baseUrl.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) base = "https://" + base;
    const url = base + "/api/config";

    let res;
    try {
        res = await fetchImpl(url, { headers: { "x-app-pin": pin } });
    } catch (err) {
        throw new Error(`Cannot reach ${url} (${err.message})`);
    }
    let body = {};
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(body.error || `Server answered HTTP ${res.status}`);
    if (!body.url || !body.key) throw new Error("Unexpected answer from the server");
    return { url: body.url, key: body.key, base };
}

async function checkDatabase(url, key) {
    try {
        const { createClient } = require("@supabase/supabase-js");
        const { error } = await createClient(url, key).from("setting_data").select("mac_address").limit(1);
        return error ? error.message : null;
    } catch (err) {
        return err.message || String(err);
    }
}

async function connect(args) {
    if (args.includes("--if-missing") && config.supabase.url && config.supabase.key) return 0;

    if (config.supabase.url && !args.includes("--if-missing")) {
        console.log(`Already connected to ${config.supabase.url}`);
        if (!(await yes("Replace it?"))) return 0;
    }

    console.log("\nLink to your database.");
    console.log("Easiest: enter your Vercel site address and PIN (the database details are fetched for you).");
    console.log("Or press Enter to type the Supabase URL and key yourself.\n");

    let conn = null;
    let appUrl = null;
    const site = await ask("Vercel site address (e.g. my-guard.vercel.app)");
    if (site) {
        const pin = await ask("PIN (hidden)", { hidden: true });
        try {
            conn = await fetchConnection(site, pin);
            appUrl = conn.base;
            console.log("PIN accepted.");
        } catch (err) {
            console.log(`Could not fetch details: ${err.message}\nLet's enter them by hand instead.\n`);
        }
    }
    if (!conn) {
        const url = await ask("Supabase project URL");
        const key = await ask("Supabase publishable (anon) key");
        if (!url || !key) { console.log("Nothing saved."); return 1; }
        conn = { url, key };
    }

    const problem = await checkDatabase(conn.url, conn.key);
    if (problem) {
        console.log(`Database check failed: ${problem}\n(Did you run sql/schema.sql in the Supabase SQL editor?)`);
        if (!(await yes("Save anyway?"))) { console.log("Nothing saved."); return 1; }
    } else {
        console.log("Database reachable.");
    }

    const pairs = { SUPABASE_URL: conn.url, SUPABASE_KEY: conn.key };
    if (appUrl) pairs.APP_URL = appUrl;
    setEnv(ENV_FILE, pairs, ENV_EXAMPLE);
    console.log("Saved.");
    return 0;
}

// ---------- router ----------

const routerIsSet = () => !!(config.router.ip && config.router.password);

/** Numbered menu: the user can only pick what the code supports. Returns the chosen index, or -1. */
async function pick(title, labels, defIndex = 0) {
    console.log(`\n${title}`);
    labels.forEach((l, i) => console.log(`  ${i + 1}) ${l}`));
    for (let tries = 0; tries < 3; tries++) {
        const n = Number(await ask("Enter a number", { def: String(defIndex + 1) }));
        if (Number.isInteger(n) && n >= 1 && n <= labels.length) return n - 1;
        console.log(`Please type a number from 1 to ${labels.length}.`);
    }
    return -1;
}

const isIp = (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split(".").every((n) => Number(n) <= 255);

async function setupRouter(args) {
    if (args.includes("--if-missing") && routerIsSet()) return 0;

    console.log("\nRouter setup");

    // 1. router type (from the supported list)
    const types = Object.keys(drivers);
    const currentType = Math.max(0, types.indexOf(config.router.type));
    const ti = await pick("Which router do you have?", types.map((t) => drivers[t].label), currentType);
    if (ti < 0) { console.log("No valid choice. Nothing saved."); return 1; }
    const type = types[ti];
    const info = drivers[type];

    // 2. router IP (suggested from this phone's Wi-Fi when possible)
    const gateway = await detectGateway();
    if (gateway) console.log(`\nFor information: the Wi-Fi this phone is on uses a router at ${gateway}. Enter the address of the router you want to control (it can be a different one).`);
    const ip = await ask("\nRouter IP address (the one you open in a browser)", { def: config.router.ip });
    if (!isIp(ip)) { console.log("That is not a valid IP address (example: 192.168.1.1). Nothing saved."); return 1; }

    // 3. login
    let username = "";
    if (info.needsUsername) username = await ask("Router user name", { def: config.router.username || "admin" });
    const password = await ask("Router password (hidden)", { hidden: true });
    if (!password) { console.log("Password is empty. Nothing saved."); return 1; }

    // 4. which Wi-Fi to switch off (from this router's list)
    const currentSsid = Math.max(0, info.ssids.findIndex((x) => x.id === config.wifiType));
    const si = await pick("Which Wi-Fi should be switched off when a limit is reached?", info.ssids.map((x) => x.label), currentSsid);
    if (si < 0) { console.log("No valid choice. Nothing saved."); return 1; }
    const ssid = info.ssids[si];

    // 5. check this phone is on the home network, then test the login ONCE
    if (!args.includes("--skip-test")) {
        const net = await checkNetwork();
        if (net.status === "no-wifi") {
            console.log("\nThis phone is not connected to Wi-Fi (mobile data only?).");
            console.log("Connect it to your home Wi-Fi first, then run the command again. Nothing saved.");
            return 1;
        }

        console.log("\nTesting the login (one attempt)...");
        config.router.type = type;
        config.router.ip = ip;
        config.router.username = username || "admin";
        config.router.password = password;
        config.router.port = process.env.ROUTER_PORT ? Number(process.env.ROUTER_PORT) : info.defaultPort;
        const driver = require("./router"); // loaded only now, so it sees the values above
        const result = await driver.testLogin();
        if (!result.ok) {
            console.log(`\nFailed: ${result.reason}\nNothing was saved. Run the command again to retry.`);
            return 1;
        }
        console.log("Login OK.");
    }

    const pairs = { ROUTER_TYPE: type, ROUTER_IP: ip, ROUTER_PASSWORD: password, CONTROLLED_SSID: String(ssid.id) };
    if (info.needsUsername) pairs.ROUTER_USERNAME = username;
    setEnv(ENV_FILE, pairs, ENV_EXAMPLE);
    console.log(`Saved: ${info.label}, ${ip}, switching off "${ssid.label}".`);
    return 0;
}

function showRouter() {
    if (!routerIsSet()) {
        console.log("No router saved yet. Run: ./router.sh setup-router");
        return 0;
    }
    const info = drivers[config.router.type];
    const ssid = info && info.ssids.find((x) => x.id === config.wifiType);
    console.log(`Router    : ${info ? info.label : config.router.type}`);
    console.log(`IP        : ${config.router.ip}`);
    if (info && info.needsUsername) console.log(`User name : ${config.router.username}`);
    console.log("Password  : ******** (saved)");
    console.log(`Wi-Fi off : ${ssid ? ssid.label : config.wifiType} (switched off at the limit)`);
    return 0;
}

async function resetRouter(args) {
    if (!(await yes("Erase the saved router settings (type, IP, login, Wi-Fi choice)?"))) {
        console.log("Cancelled.");
        return 0;
    }
    removeEnv(ENV_FILE, ROUTER_KEYS);
    for (const k of ROUTER_KEYS) delete process.env[k];
    config.router.ip = "";
    config.router.password = "";
    console.log("Erased. Let's enter them again.");
    return setupRouter(args.filter((a) => a !== "--if-missing"));
}

// ---------- keep .env up to date ----------

function syncEnv() {
    const added = syncMissing(ENV_FILE, ENV_EXAMPLE);
    if (added.length) console.log(`Added new settings to .env (defaults): ${added.join(", ")}`);
    return 0;
}

// ---------- main ----------

const COMMANDS = {
    connect,
    "setup-router": setupRouter,
    "show-router": showRouter,
    "reset-router": resetRouter,
    "sync-env": syncEnv,
};

async function main() {
    const [name, ...args] = process.argv.slice(2);
    const command = COMMANDS[name];
    if (!command) {
        console.log("Commands: " + Object.keys(COMMANDS).join(", "));
        return 1;
    }
    if (name !== "sync-env") openPrompt(); // sync-env asks nothing, so it also works at boot
    try {
        return await command(args);
    } finally {
        closePrompt();
    }
}

if (require.main === module) {
    main().then((code) => process.exit(code), (err) => { console.error(err.message || err); process.exit(1); });
}

module.exports = { fetchConnection };
