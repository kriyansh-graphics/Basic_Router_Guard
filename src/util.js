const { execFile } = require("child_process");
const config = require("./config");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isTermux = () => !!process.env.PREFIX && process.env.PREFIX.includes("com.termux");

/** Day key used for activity_date. UTC on purpose: it must match the DB's CURRENT_DATE (see README). */
const dayKey = (date) => date.toISOString().slice(0, 10);

/** Speak a short message (Termux:API on Android, `say` on macOS). Never throws. */
function speak(message) {
    if (!config.voiceAlerts) return;
    try {
        // execFile (not exec) => the message is never interpreted by a shell
        if (isTermux()) execFile("termux-tts-speak", [message], () => {});
        else if (process.platform === "darwin") execFile("say", [message], () => {});
    } catch (err) {
        console.error("Voice alert failed:", err.message || err);
    }
}

/** Show (or clear, when text is null) a status-bar notification via Termux:API. Never throws. */
function notify(text, title = "Router Guard") {
    if (!isTermux()) return;
    try {
        if (text) execFile("termux-notification", ["--id", "router-guard-net", "--title", title, "--content", text], () => {});
        else execFile("termux-notification-remove", ["router-guard-net"], () => {});
    } catch (err) {
        console.error("Notification failed:", err.message || err);
    }
}

const stamp = () => new Date().toLocaleString("en-GB", { hour12: false });
const logger = {
    info: (...a) => console.log(`[${stamp()}]`, ...a),
    warn: (...a) => console.warn(`[${stamp()}] WARN`, ...a),
    error: (...a) => console.error(`[${stamp()}] ERROR`, ...a),
};

module.exports = { sleep, isTermux, dayKey, speak, notify, logger };
