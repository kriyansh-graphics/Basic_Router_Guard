// Supabase access for the monitor. Same tables / view / function as before:
//   setting_data, activity_data, mac_usage_summary, close_open_sessions_with_duration()
const { createClient } = require("@supabase/supabase-js");
const config = require("./config");
const { logger } = require("./util");

let client = null;
const supabase = () => (client ||= createClient(config.supabase.url, config.supabase.key));

/**
 * Today's usage per enabled device.
 * Returns an ARRAY on success and null on failure - callers must treat null as
 * "unknown" (an empty array legitimately means "no device is being monitored").
 */
async function fetchMacUsageSummary() {
    const { data, error } = await supabase().from("mac_usage_summary").select("*");
    if (error) {
        logger.error("DB read failed (mac_usage_summary):", error.message);
        return null;
    }
    return data;
}

async function logActivity(mac, onTime, offTime = null, duration = null) {
    const { error } = await supabase().from("activity_data").insert([{
        mac_address: mac,
        on_time: onTime,
        off_time: offTime,
        duration,
        activity_date: onTime.toISOString().slice(0, 10),
    }]);
    if (error) {
        logger.error(`DB insert failed for ${mac}:`, error.message);
        return false;
    }
    return true;
}

/** Update the open session (off_time IS NULL) of `mac` on `day`. */
async function logDuration(mac, day, offTime, duration) {
    try {
        const { data: open, error } = await supabase()
            .from("activity_data")
            .select("id")
            .eq("mac_address", mac)
            .eq("activity_date", day)
            .is("off_time", null)
            .limit(1);
        if (error) throw error;
        if (!open || open.length === 0) {
            logger.warn(`No open session for ${mac} on ${day}`);
            return false;
        }
        const patch = { duration };
        if (offTime) patch.off_time = offTime.toISOString();
        const { error: upErr } = await supabase().from("activity_data").update(patch).eq("id", open[0].id);
        if (upErr) throw upErr;
        return true;
    } catch (err) {
        logger.error(`DB update failed for ${mac}:`, err.message || err);
        return false;
    }
}

async function closeAllOpenSessionsWithDuration() {
    const { error } = await supabase().rpc("close_open_sessions_with_duration");
    if (error) {
        logger.error("Could not close old sessions:", error.message);
        return false;
    }
    return true;
}

module.exports = { fetchMacUsageSummary, logActivity, logDuration, closeAllOpenSessionsWithDuration };
