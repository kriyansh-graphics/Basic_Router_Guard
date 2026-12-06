// Loads the driver chosen by ROUTER_TYPE (see drivers.js).
const config = require("../config");
const drivers = require("./drivers");

const entry = drivers[config.router.type];
if (!entry) {
    throw new Error(`Unknown ROUTER_TYPE "${config.router.type}". Supported: ${Object.keys(drivers).join(", ")}`);
}

module.exports = entry.load();
