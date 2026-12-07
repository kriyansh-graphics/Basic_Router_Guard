// Digi (Realtek-based) home router driver. Ported from the original digiRouter.cjs.
const axios = require("axios");
const tough = require("tough-cookie");
const http = require("http");
const config = require("../config");
const { routerReachable } = require("../reach");

const ROUTER_IP = config.router.ip;
const ROUTER_PORT = config.router.port;
const ROUTER_USERNAME = config.router.username;
const ROUTER_PASSWORD = config.router.password;

const BASE_URL = `http://${ROUTER_IP}:${ROUTER_PORT}`;
const LOG_ROUTER_RESPONSE = config.debug;

// Wi-Fi ids used by Router Guard: 1 -> VAP0, 2 -> VAP1
const VAP_MIN = 0;
const VAP_MAX = 1;

const cookieJar = new tough.CookieJar();

const session = axios.create({
    baseURL: BASE_URL,
    timeout: 10000,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    headers: {
        "Connection": "close"
    }
});

// Axios Interceptor to manage Cookie Jar safely
session.interceptors.request.use(async (config) => {
    try {
        const fullUrl = config.url.startsWith("http") 
            ? config.url 
            : `${BASE_URL}${config.url.startsWith("/") ? "" : "/"}${config.url}`;

        const cookieString = await cookieJar.getCookieString(fullUrl);
        if (cookieString) {
            config.headers["Cookie"] = cookieString;
        }
    } catch (err) {
        console.warn("⚠️ Cookie interceptor request warning:", err.message);
    }
    return config;
});

session.interceptors.response.use(async (response) => {
    try {
        const setCookieHeaders = response.headers["set-cookie"];
        if (setCookieHeaders) {
            const requestUrl = response.config.url.startsWith("http")
                ? response.config.url
                : `${BASE_URL}${response.config.url.startsWith("/") ? "" : "/"}${response.config.url}`;

            for (const cookieStr of setCookieHeaders) {
                await cookieJar.setCookie(cookieStr, requestUrl);
            }
        }
    } catch (err) {
        // Ignore invalid cookies safely
    }
    return response;
});

// ============================================================
// HELPER LOGGING & UTILS
// ============================================================

function logRouterResponse(operation, responseCode, responseBody) {
    if (!LOG_ROUTER_RESPONSE) return;

//     console.log(`
// ==================== ROUTER RESPONSE ====================
// Operation : ${operation}
// HTTP Code : ${responseCode}
// Length    : ${responseBody ? responseBody.length : 0}

//  ${responseBody}

// ==========================================================
//     `.trim());

console.log(`
==================== ROUTER RESPONSE ====================
Operation : ${operation}
HTTP Code : ${responseCode}
Length    : ${responseBody ? responseBody.length : 0}



==========================================================
    `.trim());

}

// ============================================================
// ROUTER CONNECTIVITY & LOGIN DETECTION
// ============================================================

async function checkRouter() {
    const r = await routerReachable(ROUTER_IP, ROUTER_PORT, { attempts: config.routerCheckTries });
    if (!r.ok) console.warn(`⚠️ Router did not answer at ${ROUTER_IP}:${ROUTER_PORT} after ${r.attempts} tries (${r.reason})`);
    return r.ok;
}

function isLoginPage(html) {
    if (!html || typeof html !== "string") return false;
    return html.toLowerCase().includes("login.htm");
}

function isFieldEnabled(html, fieldName) {
    try {
        const pattern = new RegExp(`<input\\b[^>]*\\bname\\s*=\\s*["']${fieldName}["'][^>]*>`, "i");
        const match = pattern.exec(html);

        if (!match) {
            console.warn(`⚠️ Wi-Fi field not found: ${fieldName}`);
            return false;
        }

        const inputTag = match[0];
        const enabled = /\bchecked\b/i.test(inputTag);

        console.log(`Wi-Fi field ${fieldName}: enabled=${enabled}, tag=${inputTag}`);
        return enabled;
    } catch (err) {
        console.error(`❌ Unable to parse router field ${fieldName}:`, err.message);
        return false;
    }
}

// ============================================================
// AUTHENTICATION
// ============================================================

async function authenticate() {
    try {
        const params = new URLSearchParams();
        params.append("username", ROUTER_USERNAME);
        params.append("password", ROUTER_PASSWORD);
        params.append("submit.htm?login.htm", "Send");

        const res = await session.post("/login.cgi", params.toString(), {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Referer": `${BASE_URL}/login.htm`,
                "User-Agent": "Mozilla/5.0"
            }
        });

        const html = res.data || "";
        logRouterResponse("AUTHENTICATE", res.status, html);

        if (res.status !== 200) {
            console.warn(`⚠️ Router authentication HTTP error: ${res.status}`);
            return false;
        }

        if (isLoginPage(html)) {
            console.warn("⚠️ Router authentication failed: login page returned");
            return false;
        }

        console.log("✅ Router authentication successful");
        return true;
    } catch (err) {
        console.error("❌ Router authentication network error:", err.message);
        return false;
    }
}

async function withSessionRetry(actionBlock) {
    const isOnline = await checkRouter();
    if (!isOnline) {
        console.error("❌ Router not reachable");
        return null;
    }

    let authSuccess = await authenticate();
    if (!authSuccess) {
        console.error("❌ Router authentication failed");
        return null;
    }

    let result = await actionBlock();

    // Check for expired session and retry once
    if (result === "SESSION_EXPIRED") {
        console.warn("⚠️ Router session expired. Re-authenticating once...");
        authSuccess = await authenticate();
        if (!authSuccess) {
            console.error("❌ Session expired and re-authentication failed");
            return null;
        }
        result = await actionBlock();
    }

    return result;
}

// ============================================================
// EXPORTED SERVICE METHODS
// ============================================================

async function getConnectedDevices() {
    return await withSessionRetry(async () => {
        try {
            const res = await session.get("/wlstatbl.htm", {
                headers: {
                    "Referer": `${BASE_URL}/index.htm`,
                    "User-Agent": "Mozilla/5.0"
                }
            });

            const html = res.data || "";

            if (isLoginPage(html)) {
                return "SESSION_EXPIRED";
            }

            logRouterResponse("GET_CONNECTED_DEVICES", res.status, html);

            if (res.status !== 200 || !html.trim()) {
                console.warn("⚠️ Empty or erroneous response for connected devices");
                return null;
            }

            const macPattern = /([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}/g;
            const matches = html.match(macPattern) || [];
            const uniqueMACs = [...new Set(matches.map(m => m.toUpperCase()))];

            const devices = uniqueMACs.map(mac => ({
                hostname: "",
                MACAddress: mac,
                ipAddress: ""
            }));

            console.log(`Connected devices found: ${devices.length}`);
            return devices;
        } catch (err) {
            console.error("❌ Failed to read connected devices:", err.message);
            return null;
        }
    });
}

async function getWifiOnOffStatus() {
    return await withSessionRetry(async () => {
        try {
            const res = await session.get("/wlmbssid.htm", {
                headers: {
                    "Referer": `${BASE_URL}/index.htm`,
                    "User-Agent": "Mozilla/5.0"
                }
            });

            const html = res.data || "";

            if (isLoginPage(html)) {
                return "SESSION_EXPIRED";
            }

            logRouterResponse("GET_WIFI_STATUS", res.status, html);

            if (res.status !== 200 || !html.trim()) {
                console.warn("⚠️ Router returned an empty Wi-Fi status page");
                return null;
            }

            const vap0Enabled = isFieldEnabled(html, "En_vap0");
            const vap1Enabled = isFieldEnabled(html, "En_vap1");

            return [
                { frequency: 1, ssid: "VAP0", isEnabled: vap0Enabled },
                { frequency: 2, ssid: "VAP1", isEnabled: vap1Enabled }
            ];
        } catch (err) {
            console.error("❌ Failed to read Wi-Fi status:", err.message);
            return null;
        }
    });
}

async function disableWifi(isEnabled, wifiType = 1) {
    // Map wifiType to VAP index (wifiType 1 -> VAP0, wifiType 2 -> VAP1)
    const frequency = wifiType - 1;

    if (frequency < VAP_MIN || frequency > VAP_MAX) {
        console.error(`❌ Invalid Wi-Fi frequency/VAP: ${frequency}`);
        return null;
    }

    return await withSessionRetry(async () => {
        try {
            const params = new URLSearchParams();
            if (isEnabled) {
                params.append(`En_vap${frequency}`, "1");
            }
            params.append("save", "Apply Changes");
            params.append("submit.htm?wlmbssid.htm", "Send");

            console.log(`DigiRouter Wi-Fi request: VAP${frequency} enabled=${isEnabled}`);

            const res = await session.post("/form2WlanMBSSID.cgi", params.toString(), {
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Referer": `${BASE_URL}/wlmbssid.htm`,
                    "User-Agent": "Mozilla/5.0"
                }
            });

            const html = res.data || "";

            if (isLoginPage(html)) {
                return "SESSION_EXPIRED";
            }

            logRouterResponse(`SET_WIFI_VAP${frequency}_${isEnabled ? "ENABLE" : "DISABLE"}`, res.status, html);

            if (res.status !== 200) {
                console.error(`❌ HTTP error while setting Wi-Fi: ${res.status}`);
                return null;
            }

            console.log(`✅ DigiRouter VAP${frequency} set to enabled=${isEnabled}`);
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

/** One login attempt, used by `setup-router`. */
async function testLogin() {
    if (!(await checkRouter())) {
        return { ok: false, reason: `Router not reachable at ${ROUTER_IP}:${ROUTER_PORT} (wrong IP, or not on the same Wi-Fi?)` };
    }
    const ok = await authenticate();
    return ok ? { ok: true } : { ok: false, reason: "Login was refused (wrong user name or password?)" };
}

module.exports = {
    testLogin,
    getConnectedDevices,
    getWifiOnOffStatus,
    disableWifi
};
