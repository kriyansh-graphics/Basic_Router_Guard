// Tiny static web server for the Dashboard + Settings pages (no dependencies).
//   node src/server.js   ->  http://<phone-ip>:8080
// It also serves /config.js so the pages on your home network need no setup.
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("./config");
const { logger } = require("./util");

const WEB_DIR = path.join(config.root, "docs");
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".png": "image/png",
};

const server = http.createServer((req, res) => {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
        res.writeHead(400).end("Bad request");
        return;
    }

    if (pathname === "/config.js") {
        res.writeHead(200, { "Content-Type": TYPES[".js"], "Cache-Control": "no-store" });
        res.end(`window.RG_CONFIG = ${JSON.stringify({ url: config.supabase.url, key: config.supabase.key })};`);
        return;
    }

    if (pathname === "/") pathname = "/index.html";
    const file = path.normalize(path.join(WEB_DIR, pathname));
    if (!file.startsWith(WEB_DIR + path.sep)) {
        res.writeHead(403).end("Forbidden");
        return;
    }

    fs.readFile(file, (err, data) => {
        if (err) {
            res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
            return;
        }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
        res.end(data);
    });
});

function lanAddresses() {
    try {
        return Object.values(os.networkInterfaces()).flat()
            .filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);
    } catch {
        return []; // some Android versions block this call
    }
}

server.listen(config.webPort, "0.0.0.0", () => {
    logger.info(`Web pages running on port ${config.webPort}`);
    const ips = lanAddresses();
    if (ips.length) ips.forEach((ip) => logger.info(`  Open:  http://${ip}:${config.webPort}`));
    else logger.info(`  Find this phone's IP with:  ifconfig   (then open http://<ip>:${config.webPort})`);
});

server.on("error", (err) => {
    logger.error(err.code === "EADDRINUSE" ? `Port ${config.webPort} is already in use` : err.message);
    process.exit(1);
});
