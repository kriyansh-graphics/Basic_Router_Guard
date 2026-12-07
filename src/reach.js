// Is the router's web server answering?
// The old check made ONE connection attempt with a 2 second limit. Small routers are often slow
// to accept a connection (busy serving another request, or just waking up), which produced
// false "Router is offline" messages. This tries up to 3 times with a longer limit.
const net = require("net");

function tryOnce(host, port, timeoutMs) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        let done = false;
        const finish = (result) => {
            if (done) return;
            done = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(timeoutMs);
        socket.on("connect", () => finish({ ok: true }));
        socket.on("timeout", () => finish({ ok: false, reason: "timeout" }));
        socket.on("error", (err) => finish({ ok: false, reason: err.code || err.message }));
        socket.connect(port, host);
    });
}

/** Returns { ok, reason?, attempts }. Stops at the first success. */
async function routerReachable(host, port, { attempts = 3, timeoutMs = 4000, pauseMs = 1500 } = {}) {
    let last = { ok: false, reason: "no attempt" };
    for (let i = 1; i <= attempts; i++) {
        last = await tryOnce(host, port, timeoutMs);
        if (last.ok) return { ok: true, attempts: i };
        if (i < attempts) await new Promise((r) => setTimeout(r, pauseMs));
    }
    return { ok: false, reason: last.reason, attempts };
}

module.exports = { routerReachable };
