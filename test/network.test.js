const test = require("node:test");
const assert = require("node:assert");
const net = require("net");
const { routerReachable } = require("../src/reach");
const { checkNetwork } = require("../src/network");

test("routerReachable succeeds against a listening port", async () => {
    const server = net.createServer((s) => s.end());
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        const res = await routerReachable("127.0.0.1", server.address().port, { attempts: 2, timeoutMs: 1000, pauseMs: 10 });
        assert.strictEqual(res.ok, true);
    } finally { server.close(); }
});

test("routerReachable retries before giving up", async () => {
    const res = await routerReachable("127.0.0.1", 1, { attempts: 3, timeoutMs: 500, pauseMs: 10 });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.attempts, 3);
});

test("routerReachable recovers when the router answers on a later attempt", async () => {
    // find a free port, leave it closed, open it shortly after the first attempt fails
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, "127.0.0.1", r));
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));

    let server;
    setTimeout(() => { server = net.createServer((s) => s.end()).listen(port, "127.0.0.1"); }, 150);
    try {
        const res = await routerReachable("127.0.0.1", port, { attempts: 4, timeoutMs: 500, pauseMs: 200 });
        assert.strictEqual(res.ok, true);
        assert.ok(res.attempts >= 2, "needed more than one attempt");
    } finally { server && server.close(); }
});

test("checkNetwork answers with a known status", async () => {
    const res = await checkNetwork();
    assert.ok(["ok", "no-wifi", "unknown"].includes(res.status));
});
