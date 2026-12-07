// Is THIS device (the one running the monitor) on Wi-Fi - and not just on mobile data?
//
// status:
//   "ok"       connected to Wi-Fi (or a wired network)
//   "no-wifi"  no Wi-Fi connection (e.g. only mobile data)
//   "unknown"  could not find out (the monitor then just carries on; the router check still catches real problems)
//
// Deliberately NOT compared with the router's address: the phone may be on one router while the
// controlled router is a second one behind it.
const os = require("os");
const { execFile } = require("child_process");
const { isTermux } = require("./util");

const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s || "");

function termuxJson(command) {
    return new Promise((resolve) => {
        execFile(command, [], { timeout: 8000 }, (err, stdout) => {
            if (err) return resolve(null);
            try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
        });
    });
}

// Wi-Fi / wired interface names (Android: wlan0; Linux: eth0/enp..; macOS: en0). Mobile data is rmnet/ccmni.
const LAN_NAME = /^(wlan|wifi|eth|en)/i;

async function checkNetwork() {
    if (isTermux()) {
        const info = await termuxJson("termux-wifi-connectioninfo"); // needs the Termux:API app
        if (info) return { status: isIPv4(info.ip) && info.ip !== "0.0.0.0" ? "ok" : "no-wifi" };
    }
    try {
        const entries = Object.entries(os.networkInterfaces());
        const lan = entries.some(([name, list]) =>
            LAN_NAME.test(name) && (list || []).some((i) => i.family === "IPv4" && !i.internal));
        return { status: lan ? "ok" : "no-wifi" };
    } catch {
        return { status: "unknown" }; // some Android versions block this call
    }
}

/** Router address of the phone's current Wi-Fi (only a hint during setup). */
async function detectGateway() {
    if (!isTermux()) return null;
    const dhcp = await termuxJson("termux-wifi-dhcpinfo");
    return dhcp && isIPv4(dhcp.gateway) && dhcp.gateway !== "0.0.0.0" ? dhcp.gateway : null;
}

module.exports = { checkNetwork, detectGateway, isIPv4 };
