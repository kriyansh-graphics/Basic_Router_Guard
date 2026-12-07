# Router Guard

Limits how long chosen devices (TV, phones...) may use your home Wi-Fi each day.

- **Monitor** (Node.js, runs on an Android phone in Termux): every 2 minutes it asks the router who is connected, records on/off times, and switches Wi-Fi off when a device passes its daily limit.
- **Dashboard** and **Settings** (two web pages, hosted on Vercel): see today's usage; add/edit/remove devices and limits.
- **Database**: Supabase (`setting_data`, `activity_data`, view `mac_usage_summary`).

```
 Browser / Android app ──►  Vercel (pages + PIN)  ──┐
                                                    ├──► Supabase ◄── Monitor (Termux) ──► Router
 (the pages read Supabase directly)  ───────────────┘
```

The pages and the monitor never talk to each other; they only share the database.

---

## 1. Test on your computer first (Mac / Linux)

```bash
npm install
npm test                  # logic tests - no router or internet needed
```

Then link your database and router, and try the monitor in **dry-run** mode:

```bash
node src/cli.js connect          # Supabase (see section 3 for the Vercel shortcut)
node src/cli.js setup-router     # tests the router login once, saves only if it works
npm run dry-run                  # reads router + database, changes NOTHING
```

Dry-run prints what it sees and what it *would* do (for example "would switch the Wi-Fi OFF"). To see that line, temporarily set a device's limit below its usage today. Stop with Ctrl+C.

Real test (small and safe): in `setup-router` choose the **guest** Wi-Fi (or a network you can spare), give one test device a 2-minute limit, run `npm start`, and watch the guest Wi-Fi switch off. If your computer is on the Wi-Fi being switched off, it loses connection too, so use the guest network for tests.

To preview the pages locally: `npm run web`, then open http://localhost:8080.

## 2. One-time: database

1. Supabase -> **SQL Editor** -> New query -> paste `sql/schema.sql` -> **Run**.
2. Supabase -> **Project Settings -> API**: note the **Project URL** and the **publishable (anon) key**.

## 3. Host the pages on Vercel

1. Put the project on GitHub (section 7).
2. vercel.com -> **Add New -> Project** -> import the repository. Leave the build settings alone (`vercel.json` already points to the `docs` folder). Deploy.
3. In the project: **Settings -> Environment Variables**, add three values, then **Redeploy**:

| Name | Value |
|---|---|
| `SUPABASE_URL` | your Project URL |
| `SUPABASE_KEY` | your publishable (anon) key |
| `APP_PIN` | a PIN or passphrase only you know. **Make it long** (8+ characters): it is the only lock |

4. Open `https://your-project.vercel.app`. Enter the PIN once per browser; it then remembers the connection. If you ever change the key in Vercel, use "change connection" at the bottom of the page and enter the PIN again.

The Supabase URL and key now exist only in Vercel's settings: not in the code, not in GitHub.

**Android app (Kotlin):** don't build the key into the app. On first launch ask for the PIN and call
`GET https://your-project.vercel.app/api/config` with the header `x-app-pin: <PIN>`. The reply is `{"url": "...", "key": "..."}`; store both (e.g. in `EncryptedSharedPreferences`) and use them for Supabase.

## 4. Install the monitor on Android (Termux)

1. Install **Termux**, **Termux:API** and **Termux:Boot** from **F-Droid** (the Play Store Termux is outdated). Open Termux:Boot once.
2. Phone settings -> Apps -> Termux -> Battery -> **Unrestricted**.
3. In Termux (the repository is public, so no login is needed):

```bash
pkg install -y git
git clone https://github.com/YOUR-USER/router-guard.git
cd router-guard
bash install.sh
```

`install.sh` installs what is needed and then asks only for what is missing:

- **Database:** your Vercel address and PIN (it fetches the Supabase details itself), or the Supabase URL and key by hand.
- **Router:** you pick the router type and the Wi-Fi to control from numbered lists (nothing to type wrongly); the phone's current Wi-Fi router address is shown as a hint (you may control a different, second router); user name only for routers that have one; the password is hidden. It checks the phone is on Wi-Fi, then tests the login **once**. If anything fails, nothing is saved.

Then:

```bash
./router.sh dry-run       # safe look: changes nothing
./router.sh start
```

The whole project is only ~100 KB, so the full clone is fine; updating later is one command.

### Commands

| Command | What it does |
|---|---|
| `./router.sh start` | start the monitor (`start web` also serves the pages from the phone - optional) |
| `./router.sh stop` / `restart` / `status` | control and check |
| `./router.sh logs` | live log |
| `./router.sh dry-run` | try without changing anything |
| `./router.sh setup-router` | choose router type, IP, password |
| `./router.sh show-router` | show saved router settings (password hidden) |
| `./router.sh reset-router` | erase router settings and enter them again |
| `./router.sh connect` | link to the database again (e.g. after rotating the key) |
| `./router.sh update` | pull the latest code and restart |

If the monitor is running when you change settings, it restarts by itself. After a phone reboot it starts automatically (Termux:Boot).

## 5. Supported routers

| Router | Wi-Fi networks you can choose to switch off |
|---|---|
| TP-Link (TL-WR820N and similar) | Main, Guest |
| Digi (Realtek-based home router) | Wi-Fi name 1 (VAP0), Wi-Fi name 2 (VAP1) |
| Huawei (HG-series gateway) | 2.4 GHz, 5 GHz |

The lists live in `src/router/drivers.js`. The Digi and Huawei drivers are the project's earlier working code moved into this structure; they have not been re-tested since the move, so check them with `./router.sh dry-run` first.

## 6. Alternative ways to open the pages

- **From the phone, no Vercel:** `./router.sh start web`, then open `http://<phone-ip>:8080` on your home Wi-Fi (find the IP with `ifconfig`, interface `wlan0`). No PIN needed: the phone supplies the connection.
- **GitHub Pages:** works too (Settings -> Pages -> branch `main`, folder `/docs`), but there is no PIN endpoint there, so you paste the Supabase URL and key into the page once per browser.

## 7. Put the project on GitHub

You need a free account at github.com. The repository is **public**: it contains no secrets (they live in `.env`, which Git ignores, and in Vercel).

**No commands:** github.com -> New repository -> `router-guard` -> Public -> Create -> **uploading an existing file** -> drag in the contents of this folder -> Commit.

**With Git:**

```bash
cd router-guard
git init
git add .
git status                 # check: .env must NOT be listed
git commit -m "Router Guard"
git branch -M main
git remote add origin https://github.com/YOUR-USER/router-guard.git
git push -u origin main
```

GitHub does not accept your account password on `git push`: use **GitHub Desktop**, `gh auth login`, or a Personal Access Token. Later: `git add . && git commit -m "change" && git push` (Vercel redeploys automatically), then `./router.sh update` on the phone.

## 8. Things worth knowing

- **Day boundary is UTC.** The database view uses `CURRENT_DATE` (UTC), so "today" resets at **05:30 AM IST**. The monitor uses the same UTC day on purpose so both agree.
- **Who can change settings?** Anyone with the PIN (via Vercel) or with your Supabase URL + key. Keep the PIN long and private.
- **The phone must be on Wi-Fi.** Every cycle the monitor first checks that the phone has a Wi-Fi connection (not just mobile data). If not, it shows a notification ("This phone is not connected to Wi-Fi. Please connect it to your home Wi-Fi network (router: ...)"), speaks it once, and skips everything else that cycle: no database reads, no router scan. The message clears by itself when Wi-Fi is back. It needs the Termux:API app; without it the check is skipped and the router check below still catches real problems.
- **Primary and secondary routers.** The monitor only needs to *reach the controlled router's admin page*; it does not matter which router the phone's Wi-Fi belongs to. Enter the controlled router's address in setup. (Quick test: open that address in the phone's browser; you should see its login page.)
- **"Router not answering".** On Wi-Fi but the router does not respond: the check tries several times (it used to be one 2-second try, which gave false "offline" results on slow routers), stops the cycle early, and after a few cycles in a row shows a notification that clears when the router answers again.
- **Gaps are not counted.** Time when the monitor cannot see the router (no Wi-Fi, router unreachable) is not added to anyone's usage, and limits cannot be enforced during it, so the Dashboard may show less than the real usage. After a few such cycles in a row, today's open sessions are closed at the minutes already recorded; devices still online afterwards start a fresh session.
- **Which Wi-Fi is switched off?** If the phone running the monitor is on the Wi-Fi that gets switched off, it can't reach the router to switch it back on. Put the phone on the other network.
- **Tuning** (in `.env`; defaults shown; a "cycle" is one scan every `SCAN_INTERVAL_MINUTES`):

  | Setting | Default | Meaning |
  |---|---|---|
  | `ROUTER_CHECK_TRIES` | 3 | connection attempts for each "is the router answering?" check |
  | `ROUTER_ALERT_AFTER_CYCLES` | 3 | failed cycles in a row before the "router not answering" notification |
  | `CLOSE_SESSIONS_AFTER_CYCLES` | 3 | cycles in a row without a scan before open sessions are closed (1 = immediately, but one failed check then splits a session in two) |

  After editing `.env`, run `./router.sh restart`.

  You never have to add new settings yourself: each time the monitor starts (and on `./router.sh update`), any setting that a newer version added to `.env.example` is appended to your `.env` with its default. Your existing values are never changed.
- **Router lockout:** routers lock logins after ~10 wrong passwords. `setup-router` tries once, and the monitor pauses 5 minutes after a wrong-password reply.
- **Voice alerts** need the Termux:API app. Set `VOICE_ALERTS=off` in `.env` to silence.
- **Adding another router:** write `src/router/<name>.js` (see `tplink.js`) and add one entry (label, Wi-Fi list, port) to `src/router/drivers.js`; it then appears in the `setup-router` menu.

## Folder map

```
src/index.js         monitor entry point (also dry-run)
src/monitor.js       the logic: sessions, limits, Wi-Fi on/off
src/cli.js           connect / setup-router / show-router / reset-router
src/router/          drivers.js (menu data), tplink.js, digi.js, huawei.js
src/network.js       is this phone on the home network?
src/reach.js         patient "is the router answering?" check
src/db.js            Supabase calls
src/server.js        optional web server on the phone
docs/                Dashboard + Settings pages (named docs/ so GitHub Pages can also use it)
api/config.js        Vercel function: PIN -> Supabase details
vercel.json          tells Vercel to publish docs/
sql/schema.sql       database setup
router.sh, install.sh
test/                automated tests (npm test)
```
