const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const { setEnv, removeEnv } = require("../src/envfile");

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rg-")), ".env");

test("setEnv replaces existing lines and appends new ones", () => {
    const f = tmp();
    fs.writeFileSync(f, "A=1\nROUTER_IP=\n# note\n");
    setEnv(f, { ROUTER_IP: "192.168.0.1", NEW: 'p|a&ss"w' });
    const text = fs.readFileSync(f, "utf8");
    assert.match(text, /^A=1$/m);
    assert.match(text, /^ROUTER_IP="192\.168\.0\.1"$/m);
    assert.match(text, /^NEW="p\|a&ss"w"$/m);
    assert.match(text, /# note/);
});

test("removeEnv deletes only the named keys", () => {
    const f = tmp();
    fs.writeFileSync(f, 'SUPABASE_URL="u"\nROUTER_IP="x"\nROUTER_PASSWORD="y"\n');
    removeEnv(f, ["ROUTER_IP", "ROUTER_PASSWORD"]);
    assert.strictEqual(fs.readFileSync(f, "utf8"), 'SUPABASE_URL="u"\n');
});

// ---- /api/config and the Termux "connect" fetch, against a real local server ----
process.env.SUPABASE_URL = "https://demo.supabase.co";
process.env.SUPABASE_KEY = "demo-key";
process.env.APP_PIN = "correct horse";
process.env.PIN_DELAY_MS = "0";

const handler = require("../api/config");
const { fetchConnection } = require("../src/cli");

function serve() {
    const server = http.createServer((req, res) => {
        res.status = (code) => { res.statusCode = code; return res; };
        res.json = (obj) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };
        Promise.resolve(handler(req, res));
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("api/config gives the connection only for the right PIN", async () => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const ok = await fetchConnection(base, "correct horse");
        assert.strictEqual(ok.url, "https://demo.supabase.co");
        assert.strictEqual(ok.key, "demo-key");

        await assert.rejects(() => fetchConnection(base, "wrong"), /Wrong PIN/);
        await assert.rejects(() => fetchConnection(base, ""), /Wrong PIN/);
    } finally {
        server.close();
    }
});

test("api/config refuses to run when Vercel variables are missing", async () => {
    const saved = process.env.APP_PIN;
    delete process.env.APP_PIN;
    const server = await serve();
    try {
        await assert.rejects(() => fetchConnection(`http://127.0.0.1:${server.address().port}`, "x"), /not configured/);
    } finally {
        process.env.APP_PIN = saved;
        server.close();
    }
});

// ---- .env stays up to date when new versions add settings ----
const { syncMissing } = require("../src/envfile");

test("syncMissing adds only missing settings, with their comments, and keeps existing values", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-"));
    const example = path.join(dir, ".env.example");
    const env = path.join(dir, ".env");
    fs.writeFileSync(example, [
        "# header", "SUPABASE_URL=", "ROUTER_IP=",
        "# how often", "SCAN_INTERVAL_MINUTES=2",
        "# new tuning value", "ROUTER_CHECK_TRIES=3", "",
    ].join("\n"));
    fs.writeFileSync(env, 'SUPABASE_URL="https://x"\nROUTER_IP="10.0.0.1"\nSCAN_INTERVAL_MINUTES=5\n');

    assert.deepStrictEqual(syncMissing(env, example), ["ROUTER_CHECK_TRIES"]);
    const text = fs.readFileSync(env, "utf8");
    assert.match(text, /SCAN_INTERVAL_MINUTES=5/, "existing value untouched");
    assert.match(text, /# new tuning value\nROUTER_CHECK_TRIES=3/);
    assert.doesNotMatch(text, /how often/, "comments of existing settings are not repeated");

    assert.deepStrictEqual(syncMissing(env, example), [], "second run changes nothing");
});

test("syncMissing does nothing when there is no .env yet", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-"));
    fs.writeFileSync(path.join(dir, ".env.example"), "A=1\n");
    assert.deepStrictEqual(syncMissing(path.join(dir, ".env"), path.join(dir, ".env.example")), []);
    assert.strictEqual(fs.existsSync(path.join(dir, ".env")), false);
});
