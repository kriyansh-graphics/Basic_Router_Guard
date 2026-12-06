// Shared code for the Dashboard and Settings pages.
// The pages talk straight to Supabase from the browser, so they can be served
// from the phone (LAN) or from GitHub Pages - no backend needed.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.55.0/+esm";

const STORE_KEY = "router-guard:connection";
let client = null;

/** Connection comes from /config.js (served by the phone) or from this browser's saved setup. */
export function getConnection() {
  if (window.RG_CONFIG?.url && window.RG_CONFIG?.key) return window.RG_CONFIG;
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved?.url && saved?.key) return saved;
  } catch { /* nothing saved */ }
  return null;
}

function db() {
  if (client) return client;
  const c = getConnection();
  if (!c) throw new Error("Not connected to Supabase yet");
  client = createClient(c.url, c.key);
  return client;
}

export const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export const normMac = (m) => m.trim().toLowerCase().replace(/-/g, ":");
export const isValidMac = (m) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m);

const SETUP_HTML = `
  <div class="card p-4" style="max-width: 520px">
    <h5>Sign in</h5>
    <p class="text-muted small">Enter your PIN once. This browser then remembers the connection.</p>
    <form id="pinForm">
      <input class="form-control mb-3" type="password" name="pin" placeholder="PIN" autocomplete="current-password" required />
      <button class="btn btn-primary">Open</button>
      <div id="pinMsg" class="small mt-2 text-danger"></div>
    </form>
    <details class="mt-4">
      <summary class="small text-muted">PIN not available on this site? Enter the database details by hand</summary>
      <form id="setupForm" class="mt-3">
        <label class="form-label small">Supabase project URL</label>
        <input class="form-control mb-2" name="url" placeholder="https://xxxx.supabase.co" required />
        <label class="form-label small">Publishable (anon) key</label>
        <input class="form-control mb-3" name="key" required />
        <button class="btn btn-outline-primary">Connect</button>
        <div id="setupMsg" class="small mt-2 text-danger"></div>
      </form>
    </details>
  </div>`;

/** Asks this site's /api/config (Vercel) for the connection details. */
async function loginWithPin(pin) {
  const res = await fetch("/api/config", { headers: { "x-app-pin": pin }, cache: "no-store" });
  if (res.status === 404) throw new Error("PIN sign-in is not available on this site. Use the manual option below.");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Sign-in failed");
  return body;
}

/**
 * Calls onReady() once a connection exists. Shows the sign-in card first when needed.
 * Needs <section id="setup"> and <div id="app"> in the page.
 */
export function start(onReady) {
  const setup = document.getElementById("setup");
  const app = document.getElementById("app");
  const reset = document.getElementById("resetConnection");

  const show = (connected) => {
    setup.hidden = connected;
    app.hidden = !connected;
    if (reset) reset.hidden = !connected || !!window.RG_CONFIG;
  };
  const connectWith = (conn) => {
    localStorage.setItem(STORE_KEY, JSON.stringify({ url: conn.url, key: conn.key }));
    client = null;
    show(true);
    onReady();
  };

  if (reset) {
    reset.addEventListener("click", (e) => {
      e.preventDefault();
      localStorage.removeItem(STORE_KEY);
      location.reload();
    });
  }

  if (getConnection()) {
    show(true);
    onReady();
    return;
  }

  setup.innerHTML = SETUP_HTML;
  show(false);

  document.getElementById("pinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("pinMsg");
    msg.textContent = "Checking...";
    try {
      connectWith(await loginWithPin(e.target.pin.value));
    } catch (err) {
      msg.textContent = err.message || String(err);
    }
  });

  document.getElementById("setupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const url = form.url.value.trim().replace(/\/+$/, "");
    const key = form.key.value.trim();
    const msg = document.getElementById("setupMsg");
    msg.textContent = "Checking connection...";
    try {
      const { error } = await createClient(url, key).from("setting_data").select("mac_address").limit(1);
      if (error) throw error;
      connectWith({ url, key });
    } catch (err) {
      msg.textContent = "Could not connect: " + (err.message || err);
    }
  });
}

// ---------- data access (same tables / view as the monitor) ----------

export async function fetchUsageSummary() {
  const { data, error } = await db().from("mac_usage_summary").select("*");
  if (error) throw error;
  return data;
}

export async function fetchAllSettings() {
  const { data, error } = await db().from("setting_data").select("*").order("nick_name");
  if (error) throw error;
  return data;
}

export async function upsertSetting(entry) {
  const { error } = await db().from("setting_data").upsert(entry, { onConflict: "mac_address" });
  if (error) throw error;
}

export async function setEnabled(mac, enabled) {
  const { error } = await db().from("setting_data")
    .update({ is_enabled_for_scanning: enabled ? 1 : -1 }).eq("mac_address", mac);
  if (error) throw error;
}

export async function deleteSetting(mac) {
  const { error } = await db().from("setting_data").delete().eq("mac_address", mac);
  if (error) throw error;
}
