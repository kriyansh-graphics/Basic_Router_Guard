// Monitor entry point:  node src/index.js
const config = require("./config");
const { logger, speak, notify } = require("./util");
const { checkNetwork } = require("./network");

const problems = config.validateForMonitor();
if (problems.length) {
    logger.error("Configuration problems:\n  - " + problems.join("\n  - ") + "\nEdit the .env file (see .env.example).");
    process.exit(1);
}

const realRouter = require("./router");
const realDb = require("./db");
const { createMonitor } = require("./monitor");

let router = realRouter;
let db = realDb;
let alert = speak;

if (config.dryRun) {
    // Reads real data, but never changes the router and never writes to the database.
    const say = (m) => logger.info(`[DRY RUN] ${m}`);
    say("Nothing will be changed or saved. To see a 'would switch OFF' line, set a device's limit below its usage today.");
    router = {
        ...realRouter,
        disableWifi: async (on) => { say(`would switch the Wi-Fi ${on ? "ON" : "OFF"}`); return true; },
    };
    db = {
        ...realDb,
        logActivity: async (mac) => { say(`would record a new session for ${mac}`); return true; },
        logDuration: async () => true,
        closeAllOpenSessionsWithDuration: async () => true,
    };
    alert = () => {};
}

const network = { check: () => checkNetwork() };
const monitor = createMonitor({ router, db, alert, config, log: logger, network, notify });

// Safety nets: log and keep running rather than dying silently at night.
process.on("uncaughtException", (err) => logger.error("Uncaught exception:", err));
process.on("unhandledRejection", (err) => logger.error("Unhandled rejection:", err));

for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
        logger.info(`${sig} received - stopping`);
        monitor.stop();
        process.exit(0);
    });
}

monitor.start().catch((err) => {
    logger.error("Fatal error while starting:", err);
    process.exit(1);
});
