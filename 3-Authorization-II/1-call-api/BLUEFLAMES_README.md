# BlueFlames — MSAL Multi-App SSO Demo

A hub-and-spoke single sign-on demo on Microsoft Entra ID. One central auth app, **AuthWeb Hub**,
is the only app that talks to Entra ID. Three UI apps (**Titan**, **Phoenix**, **Falcon**) get
their tokens from it and hold **no Entra ID configuration of their own**.

1. [Architecture](#architecture)
1. [How the token gets from AuthWeb Hub to a spoke](#how-the-token-gets-from-authweb-hub-to-a-spoke)
1. [Prerequisites](#prerequisites)
1. [Install](#install)
1. [Register the apps in Entra ID](#register-the-apps-in-entra-id)
1. [Configure](#configure)
1. [Run](#run)
1. [Test](#test)
1. [Troubleshooting](#troubleshooting)
1. [Folder structure](#folder-structure)

> The original Microsoft sample README for this folder is still in [README.md](README.md).
> The `SPA/` and `API/` folders are that original sample and are not part of the BlueFlames demo.

---

## Architecture

| App | Port | Role | Entra ID config |
|---|---|---|---|
| **AuthWeb Hub** | 3900 | The only MSAL client. Signs the user in and issues tokens to the spokes. | Client ID, tenant, every spoke's scope |
| Titan-UI | 3000 | Spoke (`appId = 1`) | None: just `AUTHWEB_HUB_URL` |
| Phoenix-UI | 4000 | Spoke (`appId = 2`) | None |
| Falcon-UI | 4500 | Spoke (`appId = 3`) | None |
| API-Titan | 6060 | Protected API, `aud = api://<titan-client-id>` | Tenant + its own client ID |
| API-Phoenix | 5050 | Protected API, `aud = api://<phoenix-client-id>` | Tenant + its own client ID |
| API-Falcon | 7070 | Protected API, `aud = api://<falcon-client-id>` | Tenant + its own client ID |

```
                        ┌──────────────────────────────────────────┐
                        │              AuthWeb Hub (:3900)         │
                        │  the ONLY app with a real MSAL client    │
                        │  owns: client ID, tenant, every scope    │
                        └────────────────────┬─────────────────────┘
                                             │
                    GET /?app=<id>&return=<spoke URL>&state=<random>    (spoke → Hub)
                    location.replace back with #authweb_token=...    (Hub → spoke)
                                             │
        ┌────────────────────────────────────┼────────────────────────────────────┐
        ▼                                    ▼                                    ▼
 Titan-UI (:3000)                    Phoenix-UI (:4000)                   Falcon-UI (:4500)
        │ Bearer token                       │ Bearer token                       │ Bearer token
        ▼                                    ▼                                    ▼
 API-Titan (:6060)                   API-Phoenix (:5050)                  API-Falcon (:7070)
```

Microsoft Graph (`User.Read`) goes through the Hub the same way, with `&resource=graphMe` added. The Hub replies only to the origin registered for that app (`allowedReturnOrigins` in its `authConfig.js`), and echoes `state` so the spoke can reject replies it did not ask for.

---

## How the token gets from AuthWeb Hub to a spoke

**The token never goes directly from one app's storage to another's.** Browser storage
belongs to one origin, so AuthWeb Hub on `:3900` and Falcon on `:4500` can't read each other's
storage. The token is carried in the **URL fragment of a full-page redirect** in the same browser
tab. Falcon then reads the fragment and writes the token into its own localStorage.

```
 Falcon tab (:4500)                AuthWeb Hub (same tab, :3900)                  Entra ID
 ──────────────────                ─────────────────────────────                  ────────
 1. no token cached
    save pendingTab ──────────►  GET /?app=3&return=http://localhost:4500/&state=<random>
                                 2. save the request in Hub sessionStorage
                                    strip query string
                                 3. acquireTokenSilent(falcon scope) ─────────►  (only if refresh needed,
                                    (or show Sign-in / acquireTokenRedirect)       or first sign-in)
                ◄──────────────  4. location.replace(
                                    http://localhost:4500/#authweb_token=eyJ...&resource=falconApp
                                      &idToken=...&username=...&expiresOn=...
                                      &sid=...&graph_token=...&state=...)
 5. read #fragment, wipe it from the address bar
    check state and sid, then save to
    Falcon localStorage["blueflames.spoke.session"]
    render the pending tab
 6. later calls reuse the cached token until 60 s before expiry, then repeat from step 1
```

### Step by step (Falcon as the example)

1. **Falcon sends the browser to the Hub.** The page-load bootstrap in
   [Falcon-UI/public/switcher.js](Falcon-UI/public/switcher.js) finds no token in the fragment
   and none cached, so it calls `getTokenForResource` → `goToAuthWebForToken`
   ([Falcon-UI/public/spoke.js](Falcon-UI/public/spoke.js)). Before leaving, it saves which tab
   to reopen afterwards (`blueflames.spoke.pendingTab` = `'own'` or `'graph'`), then navigates to
   `http://localhost:3900/?app=3&return=http%3A%2F%2Flocalhost%3A4500%2F&state=<random>`.

2. **The Hub records the request.** `captureIncomingRequest()` in
   [AuthWeb-Hub/public/broker.js](AuthWeb-Hub/public/broker.js) runs before
   `handleRedirectPromise()`. It maps `app=3` to `falconApp` and saves `{ appKey, resourceKey, returnUrl, state }`
   under `authweb.broker.pending` in **the Hub's** sessionStorage, so the request survives a
   `loginRedirect` trip to Entra ID. Then it removes the query string from the address bar.

3. **The Hub gets the token from its MSAL cache.** `resolveBrokerRequest` handles three cases:
   - **Nobody signed in:** shows the Sign-in button. The pending request resumes after login.
   - **Signed in:** `acquireTokenSilent({ scopes: ['api://<falcon>/access_as_user'] })` returns
     a cached token or refreshes it silently.
   - **Interaction required:** calls `acquireTokenRedirect` and resumes the same request when the browser returns.

4. **The Hub redirects back with the token in the fragment.** `sendTokenBack` builds
   `#authweb_token=...` with the session id (`sid`), a Graph token and the echoed `state`, and uses
   `location.replace`, so the Hub's page doesn't stay in the back-button history.

5. **Falcon reads the fragment into its own storage.** `consumeIncomingToken()` in `spoke.js`
   parses `location.hash` and wipes it from the address bar right away with
   `history.replaceState`. It then saves `{ accessToken, idToken, username, expiresOn }` under
   `blueflames.spoke.session` in **Falcon's** localStorage, together with the session id. A reply
   whose `state` or `sid` doesn't match is not used.

6. **Later calls use the cached copy.** `getCachedToken` returns the stored token until 60 seconds
   before `expiresOn`. After that, steps 1–5 run again. The Hub still has a session, so the user
   only sees a brief page flash.

### What is stored where

| Storage | Key | Contents |
|---|---|---|
| Shared cookie (all apps) | `bf_sid` | A random id for the current session. Missing means signed out. Grants no access by itself. |
| Shared cookie (all apps) | `bf_last_active` | When the user last did something in any app |
| Hub localStorage (`:3900`) | MSAL cache keys | The real sign-in: accounts, ID/access/refresh tokens |
| Hub localStorage (`:3900`) | `authweb.session` | Which session and user the MSAL cache belongs to |
| Hub sessionStorage (`:3900`) | `authweb.broker.pending` | The spoke request being handled, kept across a sign-in trip |
| Spoke localStorage (e.g. `:4500`) | `blueflames.spoke.session` | `{ sid, tokens }`: access tokens for this spoke's API and Graph. **Never a refresh token.** |
| Spoke sessionStorage | `blueflames.spoke.pendingTab`, `.pendingRequest` | This tab's own round trip: which tab to reopen, and the `state` it expects back |
| Browser cookie (`login.microsoftonline.com`) | Entra session cookie | Entra ID's own session, ended by Sign-out |

### Why a URL fragment?

- The browser never sends the `#...` part to servers, so the token doesn't reach the spoke's
  server, the Hub's server, proxies or access logs.
- `spoke.js` removes it from the address bar as soon as it reads it.
- **Limits:** the fragment is still visible to the browser. It briefly sits in the URL, can reach
  browser history before `replaceState` runs, and any script on the spoke page can read it.
- **Production alternative:** the Hub returns a short-lived **one-time code**, and the spoke's
  server exchanges it for the token server-to-server. That keeps the token out of URLs entirely,
  but the Hub has to store state on its server and every spoke needs a backend call.

### Sharing one session across tabs and apps

localStorage is shared by every tab of one app, so a new tab is signed in straight away. It also
outlives the browser, which would be unsafe on a shared tablet. So stored tokens count only while
they match the `bf_sid` cookie, which normally disappears when the browser closes. The rules are in
`session.js`, which is identical in the Hub and every spoke.

Every app checks the cookie on load, on focus, before each API call, and every 2 seconds in an open
tab. Browsers slow that last check down in background tabs, to about once a minute at worst.
In production, set `SESSION_COOKIE_DOMAIN` in `session.js` to the parent domain all apps share.

### Sign-out

**Sign-out (End Shift)** in any app deletes the `bf_sid` cookie first, so every app is signed out
even if the Hub can't be reached. It then goes to `AuthWeb Hub/?signout=1`, which clears the MSAL
cache and ends the Entra session. Other open tabs notice, delete their tokens and show a
signed-out screen. 15 minutes without activity in any app does the same, after a one-minute warning.

Signing out does not cancel access tokens already issued. A copy taken beforehand would work at the
API until it expires.

---

## Prerequisites

- Node.js 18+ (`node -v`)
- VS Code, recommended extensions: `ms-vscode.vscode-js-debug`, `humao.rest-client`
- A Microsoft Entra ID tenant where you can create app registrations and grant admin consent

---

## Install

From the repository root:

```bash
cd 3-Authorization-II/1-call-api
for app in AuthWeb-Hub Titan-UI Phoenix-UI Falcon-UI API-Titan API-Phoenix API-Falcon; do
  (cd "$app" && npm install)
done
```

Among the UI apps, only `AuthWeb-Hub` uses `@azure/msal-browser`. The spokes don't ship MSAL at all.

---

## Register the apps in Entra ID

Go to [entra.microsoft.com](https://entra.microsoft.com) → **App registrations**.

### 1. BlueFlames-AuthWeb (the one SPA)

1. **New registration** → Name `BlueFlames-AuthWeb` → *Accounts in this organizational directory only*.
2. Redirect URI: platform **Single-page application** → `http://localhost:3900`.
3. Copy the **Application (client) ID** and **Directory (tenant) ID**.
4. **API permissions** → Microsoft Graph → Delegated → `User.Read`.

This is the **only** redirect URI in the whole demo. The spoke origins (`:3000`, `:4000`, `:4500`)
are never registered.

### 2. The three resource APIs

Do this for `BlueFlames-Titan-API`, `BlueFlames-Phoenix-API` and `BlueFlames-Falcon-API`:

1. **New registration**, this directory only, no redirect URI.
2. Copy the **Application (client) ID**.
3. **Expose an API** → set the Application ID URI (accept the `api://<client-id>` default).
4. **Add a scope** `access_as_user`, consent *Admins and users*, state *Enabled*.

### 3. Grant AuthWeb access to all three APIs

In **BlueFlames-AuthWeb** → **API permissions** → **Add a permission** → *My APIs* → add
`access_as_user` from each of the three APIs → **Grant admin consent for &lt;tenant&gt;**.

Final permissions list: `User.Read`, `Titan-API/access_as_user`, `Phoenix-API/access_as_user`, `Falcon-API/access_as_user`.

---

## Configure

| File | What to set |
|---|---|
| `AuthWeb-Hub/public/authConfig.js` | `clientId` (AuthWeb), `authority` (`https://login.microsoftonline.com/<tenant-id>`) and the `api://<client-id>/access_as_user` scope for `titanApp`, `phoenixApp` and `falconApp` |
| `API-Titan/authConfig.js` | `tenantID`, `clientID` = Titan-API's client ID |
| `API-Phoenix/authConfig.js` | `tenantID`, `clientID` = Phoenix-API's client ID |
| `API-Falcon/authConfig.js` | `tenantID`, `clientID` = Falcon-API's client ID |
| `<Spoke>-UI/public/authConfig.js` | Nothing to change, unless the Hub moves: `AUTHWEB_HUB_URL = 'http://localhost:3900'` |
| `*/public/apps.js` | Nothing to change: the same app list (id, name, port, `apiEndpoint`, `resourceKey`) in all four UI apps |

`resourceKey` links the two kinds of file. A spoke's `apps.js` entry says "I am `falconApp`", and the Hub's
`authConfig.js` says which scope `falconApp` needs. To add a 4th app, add one `apps.js` entry, one
`protectedResources` entry and one new API registration.

---

## Run

### Option A: VS Code (recommended)

The repository's `.vscode/launch.json` defines a **BlueFlames — Full Stack** compound. Open the
**repository root** in VS Code, press **F5** and pick **BlueFlames — Full Stack**. All seven
processes start, and **Stop** shuts them all down (`stopAll`).

### Option B: terminal

Run each command in its own terminal:

```bash
cd AuthWeb-Hub && npm start     # :3900
cd Titan-UI    && npm start     # :3000
cd Phoenix-UI  && npm start     # :4000
cd Falcon-UI   && npm start     # :4500
cd API-Titan   && npm start     # :6060
cd API-Phoenix && npm start     # :5050
cd API-Falcon  && npm start     # :7070
```

Each server reads `PORT` from the environment if you need to override the default.

---

## Test

### Automated tests

Each spoke and API has a Jest suite:

```bash
for app in Titan-UI Phoenix-UI Falcon-UI API-Titan API-Phoenix API-Falcon; do
  (cd "$app" && npm test)
done
```

| Suite | What it checks |
|---|---|
| `*-UI/sample.test.js` | `index.html` does **not** load `msal-browser`. `authConfig.js` only points at AuthWeb Hub and holds no Entra credentials. The index page is served. |
| `API-*/sample.test.js` | The config object exists. `clientID` and `tenantID` are **not** real GUIDs. `/api/data` rejects requests without a token. |

> **Expected failure after configuration:** once real IDs are in `API-*/authConfig.js`, the API
> suites' *"should not contain client Id"* test fails (3 passed, 1 failed). That test only stops
> real IDs being committed. Before you commit, put placeholders back or leave the API config files out of the commit.

AuthWeb Hub has no automated tests. Test it with the manual walkthrough below.

### Manual end-to-end walkthrough

| # | Do this | Expect |
|---|---|---|
| 1 | Open `http://localhost:3000` (Titan) in a fresh tab | Redirects to AuthWeb Hub, which shows **Sign-in** and the banner *"…Titan is waiting for a token — sign in to continue."* |
| 2 | Click **Sign-in** | Account picker, then **one** consent screen listing Graph, Titan, Phoenix and Falcon (`extraScopesToConsent`) |
| 3 | Finish sign-in | Back on `:3000`, signed in. `#authweb_token=…` appears briefly, then disappears from the address bar. Token info shows `aud = api://<titan-client-id>`. |
| 4 | Click **Open Phoenix →** (or open `http://localhost:4000` in the same tab) | Brief flash through `:3900` and back. **No sign-in, no consent.** `aud = api://<phoenix-client-id>` |
| 5 | Repeat for Falcon (`:4500`) | Same silent round trip, `aud = api://<falcon-client-id>` |
| 6 | Click **🧑‍💼 Get My Profile (Graph)** on any spoke | Profile data shown, with no round trip: the Graph token arrived with the app's own token |
| 7 | Open the spoke's **Network Log** card | Shows `GET http://localhost:3900/?app=<id>&return=…&state=…`. The Hub's own Network Log shows the real `/authorize` and `/token` calls to Entra. |
| 8 | DevTools → Application → Local Storage on `:4500` | `blueflames.spoke.session` contains only `falconApp` and `graphMe` tokens. No refresh token. |
| 9 | Click **Sign-out (End Shift)** on any spoke | Lands on the Hub, signed out. Visiting any spoke again shows the Hub's Sign-in button, not silent SSO. |
| 10 | Open Titan and Phoenix in two tabs, sign out in one | The other shows "You've been signed out" within a few seconds |
| 11 | While signed in, open another app in a **new tab** | Signed in with no prompt |

### Pre-demo checklist

- [ ] Only one redirect URI is registered anywhere: `http://localhost:3900`
- [ ] Admin consent granted for all three APIs on BlueFlames-AuthWeb
- [ ] IDs are filled in for `AuthWeb-Hub/public/authConfig.js` and each `API-*/authConfig.js`
- [ ] All seven servers start without errors
- [ ] A spoke with no session redirects to the Hub's Sign-in
- [ ] A second spoke after sign-in is silent
- [ ] `aud` is different on each spoke, and the `#authweb_token` fragment disappears immediately

---

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| `AADSTS700054: response_type 'token' is not enabled` | AuthWeb isn't registered as an SPA | Redirect URI platform must be **Single-page application** |
| Consent screen doesn't list Titan/Phoenix/Falcon | `extraScopesToConsent` is missing, or the permissions weren't granted | Check `loginRequest` in `AuthWeb-Hub/public/authConfig.js` and admin consent |
| Stuck on the Hub's `/redirect` page | `redirectUri` is `/redirect` instead of `/` | `redirect.html` is blank on purpose. `redirectUri` must be `/`. |
| Hub always needs interaction | Cookies are blocked, `SESSION_COOKIE_DOMAIN` is wrong, or `AUTHWEB_HUB_URL` points at the wrong host/port | Check that `bf_sid` is visible in DevTools on both the Hub and the spoke |
| API returns 401 | Audience mismatch | `clientID` in `API-*/authConfig.js` must match the `api://<client-id>` scope in the Hub's `protectedResources`. Also check that the API's registration has `requestedAccessTokenVersion` set to `2`. |
| Spoke never lands back with a token | `return` URL rejected, or a broker error | Check the spoke console for `[AuthWeb] Broker returned an error` and the Hub console for `[AuthWeb]` logs |

---

## Folder structure

```
3-Authorization-II/1-call-api/
├── AuthWeb-Hub/                  ← the ONE app with Entra config (:3900)
│   ├── server.js
│   └── public/
│       ├── authConfig.js         ← client ID, tenant, every app's scope
│       ├── apps.js               ← app list (copied into every spoke)
│       ├── authRedirect.js       ← the single MSAL instance; bootstrap order
│       ├── broker.js             ← handles spoke requests, sends the token back in the fragment
│       └── claimUtils.js, networkLog.js, index.html, redirect.html, styles.css
├── Titan-UI/ Phoenix-UI/ Falcon-UI/   ← identical spokes (:3000 / :4000 / :4500)
│   ├── server.js
│   ├── sample.test.js
│   └── public/
│       ├── authConfig.js         ← one line: AUTHWEB_HUB_URL
│       ├── apps.js
│       ├── spoke.js              ← redirect to Hub, read fragment, per-tab token cache, sign-out
│       ├── switcher.js           ← page-load bootstrap, picks up after the round trip
│       └── fetch.js, jwtUtils.js, ui.js, ui-identity.js, idleLogout.js, networkLog.js, claimUtils.js
├── API-Titan/ API-Phoenix/ API-Falcon/   ← protected APIs (:6060 / :5050 / :7070)
├── blueflames_demo_plan.md       ← presenter's demo plan / talking points
└── BLUEFLAMES_README.md          ← this file
```
