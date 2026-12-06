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
const { setEnv, removeEnv } = require("./envfile");

const ENV_FILE = path.join(config.root, ".env");
const ENV_EXAMPLE = path.join(config.root, ".env.example");
const ROUTER_KEYS = ["ROUTER_TYPE", "ROUTER_IP", "ROUTER_PASSWORD", "CONTROLLED_SSID"];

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

async function setupRouter(args) {
    if (args.includes("--if-missing") && routerIsSet()) return 0;

    console.log("\nRouter setup\n");

    // 1. type
    const types = Object.keys(drivers);
    let type = types[0];
    if (types.length === 1) {
        console.log(`Router type: ${drivers[type].label} (the only type supported right now)`);
    } else {
        types.forEach((t, i) => console.log(`  ${i + 1}) ${drivers[t].label}`));
        const pick = Number(await ask("Choose router type (number)", { def: "1" }));
        type = types[pick - 1];
        if (!type) { console.log("Invalid choice. Nothing saved."); return 1; }
    }

    // 2. ip, password, wifi
    const ip = await ask("Router IP address (the one you open in a browser)", { def: config.router.ip });
    if (!/^[\w.-]+$/.test(ip) || !ip) { console.log("That does not look like an IP address. Nothing saved."); return 1; }
    const password = await ask("Router admin password (hidden)", { hidden: true });
    if (!password) { console.log("Password is empty. Nothing saved."); return 1; }
    const ssidAnswer = (await ask("Which Wi-Fi should be switched off at the limit - main or guest", {
        def: config.wifiType === 2 ? "guest" : "main",
    })).toLowerCase();
    if (!["main", "guest"].includes(ssidAnswer)) { console.log("Please answer main or guest. Nothing saved."); return 1; }

    // 3. test the login ONCE (repeated wrong passwords lock the router)
    if (!args.includes("--skip-test")) {
        console.log("\nTesting the login (one attempt)...");
        config.router.type = type;
        config.router.ip = ip;
        config.router.password = password;
        const driver = require("./router"); // loaded only now, so it sees the values above
        if (typeof driver.testLogin === "function") {
            const result = await driver.testLogin();
            if (!result.ok) {
                console.log(`\nFailed: ${result.reason}\nNothing was saved. Run the command again to retry.`);
                return 1;
            }
            console.log("Login OK.");
        }
    }

    setEnv(ENV_FILE, { ROUTER_TYPE: type, ROUTER_IP: ip, ROUTER_PASSWORD: password, CONTROLLED_SSID: ssidAnswer }, ENV_EXAMPLE);
    console.log("Router settings saved.");
    return 0;
}

function showRouter() {
    if (!routerIsSet()) {
        console.log("No router saved yet. Run: ./router.sh setup-router");
        return 0;
    }
    const label = drivers[config.router.type] ? drivers[config.router.type].label : config.router.type;
    console.log(`Type      : ${label}`);
    console.log(`IP        : ${config.router.ip}`);
    console.log("Password  : ******** (saved)");
    console.log(`Wi-Fi     : ${config.wifiType === 2 ? "guest" : "main"} network is switched off at the limit`);
    return 0;
}

async function resetRouter(args) {
    if (!(await yes("Erase the saved router settings (type, IP, password, Wi-Fi choice)?"))) {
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

// ---------- main ----------

const COMMANDS = {
    connect,
    "setup-router": setupRouter,
    "show-router": showRouter,
    "reset-router": resetRouter,
};

async function main() {
    const [name, ...args] = process.argv.slice(2);
    const command = COMMANDS[name];
    if (!command) {
        console.log("Commands: " + Object.keys(COMMANDS).join(", "));
        return 1;
    }
    openPrompt();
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
