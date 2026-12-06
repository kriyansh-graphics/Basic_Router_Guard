// Vercel serverless function:  GET /api/config   (header: x-app-pin: <PIN>)
// Returns the Supabase URL + key only when the PIN is correct.
// Set SUPABASE_URL, SUPABASE_KEY and APP_PIN in Vercel -> Project -> Settings -> Environment Variables.
const crypto = require("crypto");

const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");

    const { SUPABASE_URL, SUPABASE_KEY, APP_PIN } = process.env;
    if (!SUPABASE_URL || !SUPABASE_KEY || !APP_PIN) {
        return res.status(500).json({ error: "Server not configured: set SUPABASE_URL, SUPABASE_KEY and APP_PIN in Vercel" });
    }

    const pin = req.headers["x-app-pin"] || "";
    if (!crypto.timingSafeEqual(digest(pin), digest(APP_PIN))) {
        await sleep(Number(process.env.PIN_DELAY_MS ?? 1000)); // slows down guessing
        return res.status(401).json({ error: "Wrong PIN" });
    }

    return res.status(200).json({ url: SUPABASE_URL, key: SUPABASE_KEY });
};
