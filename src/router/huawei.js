// Huawei (HG-series gateway) driver. Ported from the original indexRefined.cjs.
const axios = require("axios");
const cheerio = require("cheerio");
const crypto = require("crypto");
const tough = require("tough-cookie");
const https = require("https");
const constants = require("constants");
const config = require("../config");

const baseUrl = `https://${config.router.ip}${config.router.port === 443 ? "" : ":" + config.router.port}`;
const ROUTER_USERNAME = config.router.username;
const ROUTER_PASSWORD = config.router.password;
const ROUTER_TIMEOUT = 15000;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================
// COOKIE / AXIOS
// ============================================================

const cookieJar = new tough.CookieJar();

const session = axios.create({
    baseURL: baseUrl,

    httpsAgent: new https.Agent({
        rejectUnauthorized: false,
        secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT,
    }),

    timeout: ROUTER_TIMEOUT,
});


// ============================================================
// UTILITY
// ============================================================

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}


function chunks(buffer, chunkSize) {

    const result = [];

    for (let i = 0; i < buffer.length; i += chunkSize) {
        result.push(buffer.slice(i, i + chunkSize));
    }

    return result;
}


// ============================================================
// ROUTER RSA ENCRYPTION
// ============================================================

function jsStyleRouterEncrypt(payloadJson, nHex, eHex) {

    try {

        const base64Payload =
            Buffer.from(payloadJson, "utf-8").toString("base64");

        const payloadBuffer =
            Buffer.from(base64Payload, "ascii");

        const NodeRSA = require("node-rsa");

        const key = new NodeRSA();

        key.importKey(
            {
                n: Buffer.from(nHex, "hex"),
                e: parseInt(eHex, 16),
            },
            "components-public"
        );

        key.setOptions({
            encryptionScheme: "pkcs1"
        });

        const keyBytes =
            Math.ceil(key.getKeySize() / 8);

        const maxPlainPerBlock =
            keyBytes - 11;

        const outHexParts = [];

        let blockCount = 0;

        for (const part of chunks(
            payloadBuffer,
            maxPlainPerBlock
        )) {

            const ct = key.encrypt(part);

            outHexParts.push(
                ct.toString("hex")
            );

            blockCount++;
        }

        return {
            hexCiphertext: outHexParts.join(""),
            blockCount
        };

    } catch (err) {

        console.error(
            "❌ Router RSA encryption failed:",
            err.message || err
        );

        return null;
    }
}


// ============================================================
// JSON / HOST PARSING
// ============================================================

function getActiveHosts(responseText) {

    if (!responseText) {

        console.warn(
            "⚠️ Router HostInfo response is empty."
        );

        return [];
    }

    let jsonStr;

    try {

        jsonStr = responseText
            .replace(/^while\(1\);\s*\/\*|\*\/$/g, "")
            .trim();

    } catch (err) {

        console.error(
            "❌ Unable to process HostInfo response:",
            err.message || err
        );

        return [];
    }


    if (!jsonStr) {

        console.warn(
            "⚠️ Router HostInfo response contains no JSON."
        );

        return [];
    }


    let hosts;

    try {

        hosts = JSON.parse(jsonStr);

    } catch (err) {

        console.error(
            "❌ Failed to parse HostInfo JSON:",
            err.message || err
        );

        return [];
    }


    if (!Array.isArray(hosts)) {

        console.warn(
            "⚠️ Router HostInfo JSON is not an array."
        );

        return [];
    }


    const activeHosts = hosts
        .filter(h => h && h.WlanActive)
        .map(h => ({
            hostname: h.HostName || "",
            MACAddress: h.MACAddress || "",
            ipAddress: h.IPAddress || "",
        }))
        .filter(h => h.MACAddress);


    console.log(
        `Host List Parsed... ${activeHosts.length} active device(s)`
    );


    if (activeHosts.length === 0) {

        console.log(
            "No active hosts found."
        );

    } else {

        activeHosts.forEach(h => {

            console.log(
                `${h.hostname} — ${h.MACAddress} — ${h.ipAddress}`
            );

        });
    }


    return activeHosts;
}


// ============================================================
// ROUTER HASH
// ============================================================

function generateRouterHash(
    username,
    password,
    csrfParam,
    csrfToken
) {

    const pwHex =
        crypto
            .createHash("sha256")
            .update(password)
            .digest("hex");

    const pwB64 =
        Buffer
            .from(pwHex, "utf-8")
            .toString("base64");

    const combined =
        username +
        pwB64 +
        csrfParam +
        csrfToken;

    return crypto
        .createHash("sha256")
        .update(combined)
        .digest("hex");
}


// ============================================================
// HTML META
// ============================================================

function getMetaContent(html, name) {

    if (!html) {
        return "";
    }

    try {

        const $ = cheerio.load(html);

        return $(`meta[name="${name}"]`)
            .attr("content") || "";

    } catch (err) {

        console.error(
            `❌ Unable to read meta '${name}':`,
            err.message || err
        );

        return "";
    }
}


// ============================================================
// WIFI STATUS PARSER
// ============================================================

function getWifiStatus(responseText) {

    if (!responseText) {

        console.warn(
            "⚠️ Empty WiFi status response."
        );

        return [];
    }


    let jsonStr;

    try {

        jsonStr = responseText
            .replace(/^while\(1\);\s*\/\*|\*\/$/g, "")
            .trim();

    } catch (err) {

        console.error(
            "❌ Unable to process WiFi response:",
            err.message || err
        );

        return [];
    }


    if (!jsonStr) {

        return [];
    }


    let wifiData;

    try {

        wifiData = JSON.parse(jsonStr);

    } catch (err) {

        console.error(
            "❌ Failed to parse WiFi status JSON:",
            err.message || err
        );

        return [];
    }


    if (!Array.isArray(wifiData)) {

        console.warn(
            "⚠️ WiFi status response is not an array."
        );

        return [];
    }


    return wifiData.map(entry => ({

        frequency: String(entry?.WifiFrequency ?? "").startsWith("5") ? 5 : 2,

        ssid: entry?.WifiSsid || "",

        isEnabled: !!entry?.WifiEnable

    }));
}


// ============================================================
// CSRF
// ============================================================

function getCSRF(html) {

    if (!html) {

        console.warn(
            "⚠️ Cannot obtain CSRF information: router response empty."
        );

        return null;
    }


    const csrfParam =
        getMetaContent(html, "csrf_param");

    const csrfToken =
        getMetaContent(html, "csrf_token");

    const nHex =
        getMetaContent(html, "n");

    const eHex =
        getMetaContent(html, "e");


    if (!csrfParam || !csrfToken) {

        console.warn(
            "⚠️ Router response does not contain valid CSRF information."
        );

        return null;
    }


    return {
        csrfParam,
        csrfToken,
        nHex,
        eHex
    };
}


// ============================================================
// ROUTER GET
// ============================================================

async function routeGet(
    path,
    printResponse = false
) {

    try {

        const fullUrl =
            baseUrl + path;


        const cookies =
            await cookieJar.getCookieString(fullUrl);


        const res =
            await session.get(
                path,
                {
                    headers: {
                        Cookie: cookies
                    }
                }
            );


        if (res.headers["set-cookie"]) {

            res.headers["set-cookie"].forEach(c => {

                try {

                    cookieJar.setCookieSync(
                        c,
                        fullUrl
                    );

                } catch (cookieErr) {

                    console.warn(
                        "⚠️ Unable to store router cookie:",
                        cookieErr.message || cookieErr
                    );

                }

            });
        }


        if (printResponse) {

            console.log(
                res.data
            );

        }


        return res.data;


    } catch (err) {

        console.error(
            `❌ Router GET failed: ${baseUrl + path}`
        );

        console.error(
            "   Reason:",
            err.message || err
        );


        // VERY IMPORTANT:
        // Never throw router communication errors.
        return null;
    }
}


// ============================================================
// ROUTER POST
// ============================================================

async function routerPost(
    path,
    data,
    printResponse = true
) {

    try {

        const fullUrl =
            baseUrl + path;


        const cookies =
            await cookieJar.getCookieString(fullUrl);


        const res =
            await session.post(
                path,
                data,
                {
                    headers: {
                        Cookie: cookies,
                        "Content-Type": "application/json",
                    },
                }
            );


        if (res.headers["set-cookie"]) {

            res.headers["set-cookie"].forEach(c => {

                try {

                    cookieJar.setCookieSync(
                        c,
                        fullUrl
                    );

                } catch (cookieErr) {

                    console.warn(
                        "⚠️ Unable to store router cookie:",
                        cookieErr.message || cookieErr
                    );

                }

            });
        }


        if (printResponse) {

            console.log(
                "\t",
                res.data
            );

        }


        return res.data;


    } catch (err) {

        console.error(
            `❌ Router POST failed: ${path}`
        );

        console.error(
            "   Reason:",
            err.message || err
        );


        return null;
    }
}


// ============================================================
// TERMUX / ALERT
// ============================================================

async function processLogin() {

    try {

        console.log(
            "--------- Getting Router Main Page -------------"
        );


        const mainPageHtml =
            await routeGet("/");


        if (!mainPageHtml) {

            console.error(
                "❌ Router main page unavailable."
            );

            return false;
        }


        const csrf =
            getCSRF(mainPageHtml);


        if (!csrf) {

            console.error(
                "❌ Unable to obtain CSRF information."
            );

            return false;
        }


        const {
            csrfParam,
            csrfToken
        } = csrf;


        console.log(
            "\tCSRF Param:",
            csrfParam
        );


        console.log(
            "--------- Calling Login POST API -------------"
        );


        const finalPasswordHash =
            generateRouterHash(
                ROUTER_USERNAME,
                ROUTER_PASSWORD,
                csrfParam,
                csrfToken
            );


        const loginData = {

            csrf: {
                csrf_param: csrfParam,
                csrf_token: csrfToken
            },

            data: {
                UserName: ROUTER_USERNAME,
                Password: finalPasswordHash
            }
        };


        const loginResp =
            await routerPost(
                "/api/system/user_login",
                loginData
            );


        if (loginResp == null) {

            console.error(
                "❌ Router login failed: no response."
            );

            return false;
        }


        


        return true;


    } catch (err) {

        console.error(
            "❌ Router login exception:",
            err.message || err
        );

        return false;
    }
}


// ============================================================
// LOGOUT
// ============================================================

async function processLogOut() {

    try {

        console.log(
            "---------- Processing logout from router --------------"
        );


        const wizardPageHtml =
            await routeGet(
                "/html/wizard/wizard.html"
            );


        if (!wizardPageHtml) {

            console.warn(
                "⚠️ Unable to obtain logout CSRF page."
            );

            return false;
        }


        const csrf =
            getCSRF(wizardPageHtml);


        if (!csrf) {

            console.warn(
                "⚠️ Unable to obtain logout CSRF information."
            );

            return false;
        }


        const logout_data = {

            csrf: {
                csrf_param: csrf.csrfParam,
                csrf_token: csrf.csrfToken
            }

        };


        const logoutresp =
            await routerPost(
                "/api/system/user_logout",
                logout_data,
                false
            );


        if (logoutresp == null) {

            console.warn(
                "⚠️ Router logout received no response."
            );

            return false;
        }


        console.log(
            "logout response:",
            logoutresp
        );


        return true;


    } catch (err) {

        console.error(
            "⚠️ Router logout failed:",
            err.message || err
        );

        return false;
    }
}


// ============================================================
// GET CONNECTED DEVICES
// ============================================================

async function getConnectedDevices() {

    try {

        console.log(
            "============================================================"
        );

        console.log(
            "GET CONNECTED DEVICES"
        );

        console.log(
            "============================================================"
        );


        const isLogin =
            await processLogin();


        if (!isLogin) {

            console.warn(
                "⚠️ Router login failed. Skipping device scan."
            );

            return null;
        }


        console.log(
            "--------- Getting HostInfo -------------"
        );


        const hostInfoPageHtml =
            await routeGet(
                "/api/system/HostInfo"
            );


        if (!hostInfoPageHtml) {

            console.warn(
                "⚠️ HostInfo unavailable."
            );

            await processLogOut();

            return null;
        }


        const activeHosts =
            getActiveHosts(
                hostInfoPageHtml
            );


        await sleep(500);


        await processLogOut();


        return activeHosts;


    } catch (err) {

        console.error(
            "❌ getConnectedDevices failed:",
            err.message || err
        );


        // Monitoring service receives null
        // and can safely skip this cycle.
        return null;
    }
}


// ============================================================
// GET WIFI ON/OFF STATUS
// ============================================================

async function getWifiOnOffStatus() {

    try {

        console.log(
            "--------- Getting Wifi Status -------------"
        );


        const wifiStatusAPIResponse =
            await routeGet(
                "/api/system/wizard_wifi",
                true
            );


        if (!wifiStatusAPIResponse) {

            console.warn(
                "⚠️ Router did not return WiFi status."
            );

            return null;
        }


        const wifiStatus =
            getWifiStatus(
                wifiStatusAPIResponse
            );


        if (
            !Array.isArray(wifiStatus) ||
            wifiStatus.length === 0
        ) {

            console.warn(
                "⚠️ WiFi status could not be determined."
            );

            return null;
        }


        return wifiStatus;


    } catch (err) {

        console.error(
            "❌ getWifiOnOffStatus failed:",
            err.message || err
        );

        return null;
    }
}


// ============================================================
// DISABLE / ENABLE WIFI
// ============================================================

async function disableWifi(
    isEnabled,
    wifiType = 1
) {

    try {

        console.log(
            "============================================================"
        );

        console.log(
            `${isEnabled ? "ENABLE" : "DISABLE"} WIFI`
        );

        console.log(
            "============================================================"
        );


        const isLogin =
            await processLogin();


        if (!isLogin) {

            console.warn(
                "⚠️ Router login failed. WiFi operation skipped."
            );

            return null;
        }


        console.log(
            "--------- Getting Wifi Page -------------"
        );


        const wifiPageResponse =
            await routeGet(
                "/html/wizard/wifi.html"
            );


        if (!wifiPageResponse) {

            console.warn(
                "⚠️ Router WiFi page unavailable."
            );

            await processLogOut();

            return null;
        }


        const csrf =
            getCSRF(
                wifiPageResponse
            );


        if (!csrf) {

            console.warn(
                "⚠️ Unable to obtain WiFi CSRF information."
            );

            await processLogOut();

            return null;
        }


        const settingData = {

            csrf: {

                csrf_param:
                    csrf.csrfParam,

                csrf_token:
                    csrf.csrfToken
            },

            action: "BasicSettings",

            data: {}
        };


        if (wifiType !== 5) {

            settingData.data["config2g"] = {

                ID:
                    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.",

                enable:
                    isEnabled
            };

        } else {

            settingData.data["config5g"] = {

                ID:
                    "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.",

                enable:
                    isEnabled
            };
        }


        const result =
            await routerPost(
                "/api/ntwk/WlanBasic",
                settingData
            );


        if (result == null) {

            console.error(
                "❌ WiFi operation failed: no router response."
            );

            await processLogOut();

            return null;
        }


        console.log(
            `${wifiType !== 5 ? "2.4G" : "5G"} WiFi has been ${
                isEnabled ? "enabled" : "disabled"
            }`
        );


        await processLogOut();


        return result;


    } catch (err) {

        console.error(
            "❌ disableWifi failed:",
            err.message || err
        );


        // Try logout, but logout itself must not crash.
        try {
            await processLogOut();
        } catch (_) {
        }


        return null;
    }
}


// ============================================================
// EXPORTS
// ============================================================

/** One login attempt, used by `setup-router`. */
async function testLogin() {
    const ok = await processLogin();
    if (ok) await processLogOut();
    return ok
        ? { ok: true }
        : { ok: false, reason: `Login failed at ${baseUrl} (wrong IP, user name or password?)` };
}

module.exports = {
    testLogin,
    getConnectedDevices,
    getWifiOnOffStatus,
    disableWifi
};
