// All supported router types. To add a brand: create src/router/<name>.js with
// getConnectedDevices(), getWifiOnOffStatus(), disableWifi(isEnabled, wifiType)
// and testLogin(), then add one line here.
module.exports = {
    tplink: { label: "TP-Link (TL-WR820N and similar)", load: () => require("./tplink") },
};
