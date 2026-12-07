// Small helper to change single lines of the .env file without touching the rest.
const fs = require("fs");

function ensureFile(file, examplePath) {
    if (fs.existsSync(file)) return;
    if (examplePath && fs.existsSync(examplePath)) fs.copyFileSync(examplePath, file);
    else fs.writeFileSync(file, "");
}

const lineKey = (line) => {
    const i = line.indexOf("=");
    return i > 0 ? line.slice(0, i).trim() : null;
};

function write(file, lines) {
    fs.writeFileSync(file, lines.join("\n").replace(/\n*$/, "\n"));
    try { fs.chmodSync(file, 0o600); } catch { /* not supported everywhere */ }
}

/** setEnv(file, { KEY: "value" }) - replaces the KEY line or appends it. */
function setEnv(file, pairs, examplePath) {
    ensureFile(file, examplePath);
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (const [key, value] of Object.entries(pairs)) {
        const entry = `${key}="${value}"`;
        const idx = lines.findIndex((l) => lineKey(l) === key);
        if (idx >= 0) lines[idx] = entry;
        else lines.push(entry);
    }
    write(file, lines);
}

/** removeEnv(file, ["KEY1", "KEY2"]) - deletes those lines. */
function removeEnv(file, keys) {
    if (!fs.existsSync(file)) return;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !keys.includes(lineKey(l)));
    write(file, lines);
}

/**
 * Adds settings that exist in .env.example but are missing from .env (new versions of the program
 * bring new settings). Existing values are never changed, and settings whose example value is
 * empty (passwords, IPs...) are not added. Returns the names of the added settings.
 */
function syncMissing(file, examplePath) {
    if (!fs.existsSync(file) || !fs.existsSync(examplePath)) return [];

    const have = new Set(fs.readFileSync(file, "utf8").split(/\r?\n/).map(lineKey).filter(Boolean));
    const add = [];
    const added = [];
    let comments = [];

    for (const raw of fs.readFileSync(examplePath, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith("#")) { comments.push(raw); continue; }
        const key = lineKey(line);
        const value = key ? line.slice(line.indexOf("=") + 1).trim() : "";
        if (key && value && !have.has(key)) {
            add.push("", ...comments, line);
            added.push(key);
        }
        comments = [];
    }

    if (added.length) {
        const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
        write(file, lines.concat(add));
    }
    return added;
}

module.exports = { setEnv, removeEnv, syncMissing };
