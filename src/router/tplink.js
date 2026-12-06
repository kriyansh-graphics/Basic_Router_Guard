const axios = require("axios");
const net = require("net");
const http = require("http");
const config = require("../config");

// ============================================================
// TP-LINK ROUTER (TL-WR820N v2, FW 1.12.30) - home router driver
//
// Exports:  getConnectedDevices(), getWifiOnOffStatus(), disableWifi(isEnabled, wifiType)
//
//   wifiType 1 -> main SSID
//   wifiType 2 -> guest SSID
//
// Protocol: every call is POST /?code=<N>&asyn=<0|1>&id=<session>, plain-text body.
//   code 7 = auth, 2 = read, 1 = write, 11 = logout.  No cookies: the session is the `id` query param.
// ============================================================

// ============================================================
// CONFIGURATION
// ============================================================

const ROUTER_IP = config.router.ip;
const ROUTER_PORT = config.router.port;
// TP-Link login uses the admin PASSWORD only (no username). Set it in .env (ROUTER_PASSWORD).
const ROUTER_PASSWORD = config.router.password;

const BASE_URL = `http://${ROUTER_IP}:${ROUTER_PORT}`;
const LOG_ROUTER_RESPONSE = config.debug;

// wifiType -> TP-Link SSID layers
const WIFI_TYPE_MAP = {
    1: { layers: "1,1,0", label: "MAIN" },
    2: { layers: "1,2,0", label: "GUEST" }
};

// getConnectedDevices(): the router's client table also remembers devices that connected before.
// Like the router's own web UI, a client counts as connected only when online === "1".
// By default only WIRELESS clients are returned; set true to also include wired devices.
const INCLUDE_WIRED_CLIENTS = false;
// Set true to also return remembered/offline entries (they get isOnline:false). Normally leave false.
const INCLUDE_OFFLINE_CLIENTS = false;
// Run with TPLINK_DEBUG=1 to print every raw client-table row (mac/ip/type/online) for diagnosis.
const DEBUG_CLIENT_TABLE = process.env.TPLINK_DEBUG === "1";

// After a wrong-password reply, stop trying for this long. The router locks logins after ~10
// failures, and a monitoring loop with a bad password would otherwise lock you out.
const AUTH_FAIL_COOLDOWN_MS = 5 * 60 * 1000;

const OID_CLIENTS = 13;
const OID_MBSSID = 33;
const ZERO_MAC = "00:00:00:00:00:00";

// ============================================================
// HTTP SESSION SETUP
// ============================================================

const session = axios.create({
    baseURL: BASE_URL,
    timeout: 10000,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    responseType: "text",
    transformResponse: [(d) => d], // keep raw text, never JSON-parse
    headers: { "Connection": "close" }
});

let sessionId = null;          // the obfuscated-password token used as `id=` on every call
let authBlockedUntil = 0;      // cooldown timestamp after a wrong-password reply

// ============================================================
// HELPER LOGGING & UTILS
// ============================================================

function logRouterResponse(operation, responseCode, responseBody) {
    if (!LOG_ROUTER_RESPONSE) return;
    // Bodies are intentionally not printed (they can contain Wi-Fi passwords).
    console.log(`
==================== ROUTER RESPONSE ====================
Operation : ${operation}
HTTP Code : ${responseCode}
Length    : ${responseBody ? responseBody.length : 0}



==========================================================
    `.trim());
}

// ============================================================
// TP-LINK PROTOCOL HELPERS
// ============================================================

const DEFAULT_KEY =
    "yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4rBL3cD02KZciXTysVXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro510qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoouyFhdysuRMO51yY5ZlOZZLEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW";

/** Port of $.su.encrypt from the router's /js/libs/tpEncrypt.new.js */
function encryptPassword(nonce, password, key) {
    key = key || DEFAULT_KEY;
    const pwd = password || "RDpbLfCPsJZ7fiv";
    const n = nonce.length, p = pwd.length, len = Math.max(n, p);
    let out = "";
    for (let c = 0; c < len; c++) {
        let s = 187, x = 187;
        if (n <= c) x = pwd.charCodeAt(c);
        else if (p <= c) s = nonce.charCodeAt(c);
        else { s = nonce.charCodeAt(c); x = pwd.charCodeAt(c); }
        out += key.charAt((s ^ x) % key.length);
    }
    return out;
}

/** "00000\r\nid 13|1,0,0\r\nmac 0 aa-..\r\nssid foo\r\n" -> { status, blocks:[{id, layers, data}] } */
function parseResponse(text) {
    const lines = String(text || "").split("\r\n");
    const status = lines.shift();
    const blocks = [];
    let cur = null;
    for (const line of lines) {
        if (!line) continue;
        const parts = line.split(" ");
        if (parts[0] === "id" && parts.length === 2) {
            const [oid, layers] = parts[1].split("|");
            cur = { id: Number(oid), layers, data: {} };
            blocks.push(cur);
        } else if (cur) {
            const dec = (v) => { try { return decodeURIComponent(v); } catch (e) { return v; } };
            if (parts.length === 2) cur.data[parts[0]] = dec(parts[1]);
            else (cur.data[parts[0]] ||= [])[Number(parts[1])] = dec(parts.slice(2).join(" "));
        }
    }
    return { status, blocks };
}

/** Field order exactly as the router UI sends the SSID block (33|x,y,0) on write. */
const SSID_FIELDS = [
    "uUnit", "cSsidPrefix", "uRadiusIp", "uRadiusGKUpdateIntvl", "uPskGKUpdateIntvl",
    ["uKeyLength", "cKeyVal"], // 4 interleaved entries (index 0..3)
    "uRadiusPort", "uKeyType", "uDefaultKey", "bEnable", "bBcastSsid", "cSsid", "bSecurityEnable",
    "uAuthType", "uWEPSecOpt", "uRadiusSecOpt", "uPSKSecOpt", "uRadiusEncryptType", "uPSKEncryptType",
    "cRadiusSecret", "cPskSecret", "bSecCheck", "bEnabled", "cUsrPIN", "bConfigured", "bIsLocked",
    "bEnRtPIN", "bWifiBtnRecEnable", "SecurityType", "uVid", "bMumimo", "bMwdsEnable"
];

/** Rebuild the full SSID block from a fresh read, changing only bEnable. */
function buildSsidBlock(layers, data, bEnable) {
    const v = { ...data, bEnable: String(bEnable) };
    let s = `id ${OID_MBSSID}|${layers}\r\n`;
    for (const f of SSID_FIELDS) {
        if (Array.isArray(f)) {
            for (let i = 0; i < 4; i++) {
                for (const k of f) s += `${k} ${i} ${encodeURIComponent((v[k] || [])[i] ?? "")}\r\n`;
            }
        } else {
            s += `${f} ${encodeURIComponent(v[f] ?? "")}\r\n`;
        }
    }
    return s;
}

async function postCode(code, asyn, body = "", useSession = true) {
    let url = `/?code=${code}&asyn=${asyn}`;
    if (useSession && sessionId) url += `&id=${encodeURIComponent(sessionId)}`;
    const res = await session.post(url, body, {
        headers: {
            "Content-Type": "text/plain;charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
            "Origin": BASE_URL,
            "Referer": `${BASE_URL}/`
        }
    });
    return { status: res.status, text: typeof res.data === "string" ? res.data : String(res.data ?? "") };
}

/** Read one or more "<oid>|<layers>" blocks. Returns blocks, or "SESSION_EXPIRED". */
async function readBlocks(...specs) {
    const res = await postCode(2, 1, specs.join("#"));
    if (res.status === 401) return "SESSION_EXPIRED";
    const parsed = parseResponse(res.text);
    if (res.status !== 200 || parsed.status !== "00000") {
        throw new Error(`read ${specs.join(",")} failed: HTTP ${res.status} ${JSON.stringify(res.text.slice(0, 40))}`);
    }
    return parsed.blocks;
}

const AUTH_STATE_TEXT = {
    "00000": "full (too many sessions open)",
    "00001": "locked (too many wrong attempts)",
    "00002": "timeout",
    "00003": "wrong password",
    "00004": "normal",
    "00005": "invalid",
    "00006": "illegal password"
};

// ============================================================
// ROUTER CONNECTIVITY & AUTHENTICATION
// ============================================================

async function checkRouter() {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2000);
        socket.on("connect", () => { socket.destroy(); resolve(true); });
        socket.on("timeout", () => { socket.destroy(); resolve(false); });
        socket.on("error", () => { socket.destroy(); resolve(false); });
        socket.connect(ROUTER_PORT, ROUTER_IP);
    });
}

async function authenticate() {
    if (!ROUTER_PASSWORD || false) {
        console.error("❌ TP-Link password not set (set ROUTER_PASSWORD in .env)");
        return false;
    }
    if (Date.now() < authBlockedUntil) {
        const mins = Math.ceil((authBlockedUntil - Date.now()) / 60000);
        console.warn(`⚠️ Skipping login: paused ${mins} min after a wrong-password reply (avoids router lockout)`);
        return false;
    }

    try {
        // Step 1: the router answers 401 on purpose with [code, state, attempts, nonce, key]
        const info = await postCode(7, 1, "", false);
        const l = info.text.split("\r\n");
        if (l.length < 5 || !l[3] || !l[4]) {
            console.warn("⚠️ Unexpected TP-Link auth-info response");
            return false;
        }

        // Step 2: stage-1 = password field encryption (default key); stage-2 = nonce/key from router
        const stage1 = encryptPassword(ROUTER_PASSWORD);
        const token = encryptPassword(l[3], stage1, l[4]);

        const res = await session.post(`/?code=7&asyn=0&id=${encodeURIComponent(token)}`, "", {
            headers: {
                "Content-Type": "text/plain;charset=UTF-8",
                "X-Requested-With": "XMLHttpRequest",
                "Origin": BASE_URL,
                "Referer": `${BASE_URL}/`
            }
        });
        const text = typeof res.data === "string" ? res.data : "";
        logRouterResponse("AUTHENTICATE", res.status, text);

        if (res.status === 200 && text.startsWith("00000")) {
            sessionId = token;
            console.log("✅ Router authentication successful");
            return true;
        }

        const state = text.split("\r\n")[1] || "";
        console.warn(`⚠️ Router authentication failed: ${AUTH_STATE_TEXT[state] || `HTTP ${res.status}`}`);
        if (state === "00003" || state === "00006" || state === "00001") {
            authBlockedUntil = Date.now() + AUTH_FAIL_COOLDOWN_MS;
        }
        return false;
    } catch (err) {
        console.error("❌ Router authentication network error:", err.message);
        return false;
    }
}

async function logout() {
    if (!sessionId) return;
    try {
        await postCode(11, 0);
    } catch (err) {
        // best effort - the router also times sessions out by itself
    }
    sessionId = null;
}

async function withSessionRetry(actionBlock) {
    const isOnline = await checkRouter();
    if (!isOnline) {
        console.error("❌ Router is offline");
        return null;
    }

    let authSuccess = await authenticate();
    if (!authSuccess) {
        console.error("❌ Router authentication failed");
        return null;
    }

    try {
        let result = await actionBlock();

        // Check for expired session and retry once
        if (result === "SESSION_EXPIRED") {
            console.warn("⚠️ Router session expired. Re-authenticating once...");
            sessionId = null;
            authSuccess = await authenticate();
            if (!authSuccess) {
                console.error("❌ Session expired and re-authentication failed");
                return null;
            }
            result = await actionBlock();
        }
        return result;
    } finally {
        // The router only allows a few simultaneous sessions - always free the slot.
        await logout();
    }
}

/** One login attempt, used by `setup-router` to check IP + password. Never retries (router lockout). */
async function testLogin() {
    if (!(await checkRouter())) {
        return { ok: false, reason: `Router not reachable at ${ROUTER_IP}:${ROUTER_PORT} (wrong IP, or not on the same Wi-Fi?)` };
    }
    const ok = await authenticate();
    if (ok) await logout();
    return ok ? { ok: true } : { ok: false, reason: "Login was refused (wrong password?)" };
}

// ============================================================
// EXPORTED SERVICE METHODS
// ============================================================

async function getConnectedDevices() {
    return await withSessionRetry(async () => {
        try {
            const blocks = await readBlocks(`${OID_CLIENTS}|1,0,0`);
            if (blocks === "SESSION_EXPIRED") return "SESSION_EXPIRED";

            const d = (blocks[0] && blocks[0].data) || {};
            const macs = d.mac || [];
            const devices = [];

            const rawRows = [];

            for (let i = 0; i < macs.length; i++) {
                const mac = (macs[i] || "").replace(/-/g, ":").toUpperCase();
                if (!mac || mac === ZERO_MAC) continue;

                const type = String((d.type || [])[i] ?? "");
                const online = String((d.online || [])[i] ?? "");
                const ip = (d.ip || [])[i] || "";
                rawRows.push({ mac, ip, type, online, blocked: (d.blocked || [])[i], rssi: (d.aveRssi || [])[i] });

                const isOnline = online === "1";
                const isWireless = type !== "0";
                if (!isOnline && !INCLUDE_OFFLINE_CLIENTS) continue;
                if (!isWireless && !INCLUDE_WIRED_CLIENTS) continue;

                devices.push({
                    hostname: (d.name || [])[i] || (d.reserved_name || [])[i] || "",
                    MACAddress: mac,
                    ipAddress: ip,
                    ...(INCLUDE_OFFLINE_CLIENTS ? { isOnline } : {})
                });
            }

            if (DEBUG_CLIENT_TABLE) {
                console.log("TP-Link raw client table (type 0=wired, >0=wireless; online 1=connected):");
                console.table(rawRows);
            }

            logRouterResponse("GET_CONNECTED_DEVICES", 200, JSON.stringify(devices));
            console.log(`Connected devices found: ${devices.length}`);
            return devices;
        } catch (err) {
            console.error("❌ Failed to read connected devices:", err.message);
            return [];
        }
    });
}

async function getWifiOnOffStatus() {
    return await withSessionRetry(async () => {
        try {
            const blocks = await readBlocks(`${OID_MBSSID}|1,1,0`, `${OID_MBSSID}|1,2,0`);
            if (blocks === "SESSION_EXPIRED") return "SESSION_EXPIRED";

            const find = (layers) => blocks.find(b => b.layers === layers);
            const main = find(WIFI_TYPE_MAP[1].layers);
            const guest = find(WIFI_TYPE_MAP[2].layers);

            if (!main || !guest) {
                console.warn("⚠️ Router returned an incomplete Wi-Fi status");
                return [];
            }

            logRouterResponse("GET_WIFI_STATUS", 200, "");
            return [
                { frequency: 1, ssid: "MAIN", isEnabled: main.data.bEnable === "1", name: main.data.cSsid || "" },
                { frequency: 2, ssid: "GUEST", isEnabled: guest.data.bEnable === "1", name: guest.data.cSsid || "" }
            ];
        } catch (err) {
            console.error("❌ Failed to read Wi-Fi status:", err.message);
            return [];
        }
    });
}

/**
 * Same signature as digiRouter: isEnabled = the state you want (true = turn ON, false = turn OFF).
 * wifiType 1 = main SSID, 2 = guest SSID.
 */
async function disableWifi(isEnabled, wifiType = 1) {
    const target = WIFI_TYPE_MAP[wifiType];
    if (!target) {
        console.error(`❌ Invalid Wi-Fi type: ${wifiType} (use 1 = main, 2 = guest)`);
        return null;
    }

    return await withSessionRetry(async () => {
        try {
            console.log(`TP-Link Wi-Fi request: ${target.label} enabled=${isEnabled}`);

            // The router UI writes the whole SSID block; read it first and change only bEnable.
            const blocks = await readBlocks(`${OID_MBSSID}|${target.layers}`);
            if (blocks === "SESSION_EXPIRED") return "SESSION_EXPIRED";

            const cur = blocks.find(b => b.layers === target.layers);
            if (!cur || !cur.data.cSsid) {
                console.error("❌ Could not read current SSID settings - refusing to write");
                return null;
            }

            const body = buildSsidBlock(target.layers, cur.data, isEnabled ? 1 : 0);
            const res = await postCode(1, 0, body);

            if (res.status === 401) return "SESSION_EXPIRED";
            logRouterResponse(`SET_WIFI_${target.label}_${isEnabled ? "ENABLE" : "DISABLE"}`, res.status, res.text);

            if (res.status !== 200 || !res.text.startsWith("00000")) {
                console.error(`❌ Router rejected Wi-Fi change: HTTP ${res.status} ${JSON.stringify(res.text.slice(0, 40))}`);
                return null;
            }

            console.log(`✅ TP-Link ${target.label} Wi-Fi set to enabled=${isEnabled}`);
            return true;
        } catch (err) {
            console.error("❌ Wi-Fi change communication failed:", err.message);
            return null;
        }
    });
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
    testLogin,
    getConnectedDevices,
    getWifiOnOffStatus,
    disableWifi
};