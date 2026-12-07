// All supported routers. The setup menu is built from this list, so nobody has to type a
// router type or a Wi-Fi id by hand.
//
//   ssids[].id   the number the driver uses internally to pick a Wi-Fi network
//   needsUsername  whether the router's login has a user name (besides the password)
//
// To add a router: create src/router/<name>.js (getConnectedDevices, getWifiOnOffStatus,
// disableWifi, testLogin) and add one entry here.
module.exports = {
    tplink: {
        label: "TP-Link (TL-WR820N and similar)",
        defaultPort: 80,
        needsUsername: false,
        ssids: [
            { id: 1, label: "Main Wi-Fi" },
            { id: 2, label: "Guest Wi-Fi" },
        ],
        load: () => require("./tplink"),
    },
    digi: {
        label: "Digi (Realtek-based home router)",
        defaultPort: 80,
        needsUsername: true,
        ssids: [
            { id: 1, label: "Wi-Fi name 1 (VAP0)" },
            { id: 2, label: "Wi-Fi name 2 (VAP1)" },
        ],
        load: () => require("./digi"),
    },
    huawei: {
        label: "Huawei (HG-series gateway)",
        defaultPort: 443,
        needsUsername: true,
        ssids: [
            { id: 2, label: "2.4 GHz Wi-Fi" },
            { id: 5, label: "5 GHz Wi-Fi" },
        ],
        load: () => require("./huawei"),
    },
};
