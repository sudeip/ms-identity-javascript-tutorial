# AuthWeb Hub-and-Spoke v2: Session Plan

Builds on the v1 demo (`blueflames_demo_plan.md`). Titan, Phoenix and Falcon stand in for the real apps, such as Game Plan (GP) and MSE.

## Decision

Adopt the proposed design: tokens move to `localStorage`, and a session UUID is held both in a shared cookie and in each app's `localStorage`. Add five things to it:

1. **Check the cookie continuously, not only on page load.** This logs out apps already open in other tabs, across subdomains, which BroadcastChannel cannot do.
2. **Share the idle timer across apps.** Otherwise an idle Titan tab signs out someone who is busy in Phoenix.
3. **Allow-list the hub's return URLs, and validate what spokes accept.** v1 has two security holes that `localStorage` makes worse (see Phase 1).
4. **Guard against redirect loops** when the cookie cannot be read.
5. **Return the Graph token in the same round trip**, so job title and photo need no second redirect.

**Precondition:** the hub and every app must share a parent domain, such as `authweb.company.com` and `gp.company.com`. One set of notes says "different domains" and the other says "sub domains", and the team has since confirmed they share one. Phase 0 still proves it on real hosts. The shared cookie does not work across unrelated domains, or across default Azure hostnames such as `*.azurewebsites.net`, where browsers block parent-domain cookies.

## How it works

| Item | Where | Purpose |
|---|---|---|
| `bf_sid` (UUID) | Session cookie on the parent domain; `Secure; SameSite=Lax; Path=/` | Says which session is live. No cookie means signed out. |
| `bf_last_active` (timestamp) | Same kind of cookie | Shared idle timer |
| MSAL cache | Hub `localStorage` | Lets any new tab get tokens silently |
| `{ sid, tokens, profile }` | Each spoke's `localStorage`, under one key | The app's copy, valid only while `sid` equals `bf_sid` |
| Pending request, `state` value | `sessionStorage` (hub and spoke) | Belongs to one tab's redirect, so must not be shared |

`bf_sid` has to be readable by JavaScript, so it is not `HttpOnly`. It is only a marker: it grants no access, and APIs must never accept it as proof of identity.

**The one rule every spoke follows:** if the stored `sid` differs from the cookie, delete the stored session.

The check runs:

- on page load, and on `pageshow` (Back button)
- when the tab becomes visible or gains focus
- before every API call
- on the browser's `cookieStore` change event where available, plus a 2-second poll as the fallback

Browsers slow down timers in hidden tabs, so a background tab may take up to about a minute to clear. It is always checked as soon as the user returns to it.

After the session is deleted:

- **On page load:** redirect to the hub.
- **In a tab that was already open:** show a "You've been signed out" screen with a Sign-in button. This stops every open tab from jumping to the login page at once.
- **If the cookie holds a different UUID** (someone signed in again): get a new token through the hub.

**The hub's rules:**

- Cookie missing but MSAL account cached: clear the cache and require sign-in.
- Sign-in completed: keep the current UUID if it is the same user, otherwise create a new one.
- Sign-out: delete the cookie first, then clear the cache, then go to Entra. Apps are then signed out even if the user closes the tab on Entra's page.

## The flows

| Flow | v1 today | v2 |
|---|---|---|
| **New tab, not logged in** | App redirects to hub, which shows Sign-in | Same. After sign-in the hub creates the UUID and returns it with the token. |
| **New tab, logged in on another tab** | Hub shows Sign-in again, because its cache is per tab | Same app: opens immediately from `localStorage`. Different app: silent redirect through the hub. |
| **Two hub tabs, log out in one** | Works through BroadcastChannel | Works through the cookie check |
| **Two app tabs, log out in one** | Works only when both tabs are the same app | Works for any mix of apps through the cookie check |
| **Same tab, go to a new app** | Silent redirect through the hub | Same, and the new app stores the UUID |
| **Same tab, log out from a different app** | The first app stays signed in | The first app sees the cookie is gone, clears itself and goes to the hub |
| **Browser closed without logging out** | `sessionStorage` is cleared | The session cookie is normally gone, so old tokens are deleted on the next load. If the browser restores its session, the idle timestamp catches it. |
| **Idle for 15 minutes** | Each tab has its own timer | One shared timer. It is also checked on load, before any stored token is used. |

The browser-close row matters because v1 tried `localStorage` in September (`414538a`) and reverted it (`01ed059`) over shared tablets: the next person could reopen a tab and inherit the session. The cookie and shared idle check address that.

**Remaining limit:** logout removes tokens from the browser but does not revoke them. A token copied beforehand works at the API until it expires, typically in 60 to 90 minutes.

## User permissions

**Recommendation: Entra app roles, defined on each app's API registration.**

1. Define roles on the API registration, for example `Titan.Viewer` and `Titan.Admin`.
2. Assign users or groups to them in that registration's Enterprise Application.
3. The roles arrive in the `roles` claim of the access token the hub already returns, so no extra call is needed.
4. Kong checks them and returns 403 if the role is missing. The spoke gets them from `GET /<app>/me`, only to show or hide UI. See `blueflames_gateway_plan.md`.

Before choosing this, note:

- Assigning *groups* needs Entra ID P1, and users must be direct members because nested groups are not included.
- Role changes take effect when the next token is issued, not immediately.
- Fine-grained rules, such as "can edit store 214", do not belong in a token. Serve those from the app's own API, for example `GET /me/permissions`.

App roles are a better fit than group claims, which Entra leaves out of a JWT when the user is in more than 200 groups.

## Job title and picture

Both come from Microsoft Graph using the `User.Read` permission v1 already has:

- `GET /me?$select=displayName,jobTitle`
- `GET /me/photos/96x96/$value`

The hub returns the Graph token alongside the app's token. The spoke calls Graph once, then caches the result with its session so logout deletes it too. Show initials when there is no photo (404), and hide the title when it is empty.

## Build order

### Phase 0: Confirm the foundations
- [ ] List the real hostnames for the hub and each app, per environment, and confirm the shared parent domain.
- [ ] Deploy two bare pages on real subdomains. Set the cookie on one, then read and delete it from the other in every supported browser.

*Localhost will not prove this. Cookies ignore ports, so `localhost:3000` and `localhost:4000` share them automatically.*

**Done when:** deleting the cookie on one subdomain is seen on the other.

### Phase 1: Close the v1 security holes (done)
- [x] **Token leak, `broker.js`:** `sendTokenBack` sends a token to any `return` URL. A signed-in user who opens `/?app=1&return=https://evil.example` gives that site their token. Allow only exact registered origins, matched to the requesting app.
- [x] **Script injection, `spoke.js` and `ui.js`:** `username` is read from the URL and written with `innerHTML`, so a crafted link can run code in the app. Use `textContent` there and in the claims tables.
- [x] **Forged sign-in, `spoke.js`:** spokes accept any token in the URL. Send a random `state` value to the hub and reject responses that do not match it.
- [x] Add a Content Security Policy to the hub and spokes.

**Done when:** a bad return URL, a missing `state` and a script in `username` are all rejected by tests.

Still to test: one real sign-in with an Entra account, including a Graph request.

When deploying, set the real URLs of the hub, apps and gateway in the environment file (`config/`). The hub's allowed return addresses and each app's Content Security Policy come from it. The hub and spokes must be released together, because the hub now rejects requests without `app` and `state`.

### Phase 2: Hub session (done, except the MSAL upgrade)
- [x] New `session.js`: creates, reads and deletes `bf_sid`; reads and updates `bf_last_active`; watches for changes. Has no hub-specific code, so spokes can use the same file.
- [x] `authConfig.js`: `cacheLocation` is `localStorage`.
- [x] `authRedirect.js`: applies the hub's rules above. BroadcastChannel removed.
- [x] `broker.js`: returns `sid` and the Graph token with the app token, and holds the token back if the session changed while it was being fetched.
- [x] Leftover tokens from a closed browser or an idle session trigger a full Entra sign-out, not only a local clear.
- [ ] Upgrade MSAL, as a separate change. The page loads 2.31.0 from a CDN that is unsupported from v3 onward, so bundle the current version from npm. v5 needs a dedicated redirect page.

**Deploy the hub and spokes together.** Phases 2 and 3 depend on each other.

When deploying, set `sessionCookieDomain` in the environment file (`config/`) to the shared parent domain. The cookie's full name is `bf_sid_<environment>`, so switching tenant on one machine starts signed out.

### Phase 3: Spoke session (done, except packaging)
- [x] Load `session.js` in each spoke.
- [x] `spoke.js`: tokens are stored under one `localStorage` key and count only while their `sid` matches the cookie. BroadcastChannel removed.
- [x] `spoke.js`: a reply whose `sid` no longer matches the cookie is discarded (the user logged out mid-redirect).
- [x] `spoke.js`: after two unusable replies in a row, stops with an error instead of looping.
- [x] `spoke.js`: sign-out deletes the cookie before going to the hub, so it works even if the hub is down.
- [x] Open tabs reload to a signed-out screen, so none of the previous user's data stays in the page.
- [x] `idleLogout.js`: counts down from the shared activity cookie.
- [x] `fetch.js`: any failed response is shown as an error.
- [x] The network log, which records tokens, is cleared on sign-out.
- [ ] Move the shared files into one package. Until then they are copies, and `AuthWeb-Hub/shared-files.test.js` fails if they differ.

The flows table passes in Chrome against a simulated Entra. Still to test: a real Entra account, other browsers, and real subdomains (Phase 0).

### Phase 4: Permissions and profile
- [x] Add app roles and the gateway, following `blueflames_gateway_plan.md`.
- [x] Add name, job title and photo to the spoke header (`profile.js`), in all three apps.

### Phase 5: Test and roll out
- [ ] Automate the flows table with Playwright, using two tabs and two apps.
- [ ] Also test: user A logs out and user B logs in, logout during a redirect, cookies blocked, and browser restart with tab restore on.
- [ ] Move one real app first, then the others. An app is not covered by shared logout until it has the v2 spoke code.

## Decisions made

| Question | Answer |
|---|---|
| Do all apps share a parent domain? | Yes |
| Shared tablets or personal devices? | Shared tablets. The 15-minute idle limit stays. |
| Where do permissions live? | In a DB today, moving to Entra app roles |
| Are tokens in `localStorage` acceptable? | Yes, with Phase 1 complete |
| How are APIs called? | Through Kong. See `blueflames_gateway_plan.md`. |

**Fallback if either of the first or fourth answers changes:** keep tokens on a server for each app and give the browser only an `HttpOnly` cookie (the backend-for-frontend pattern). A central session store then handles logout everywhere. It is more secure, but every app needs server-side work.

## References

- [MSAL.js caching](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/caching)
- [MSAL.js v4 to v5 migration](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/v4-migration)
- [Cookie change event](https://developer.mozilla.org/en-US/docs/Web/API/CookieStore/change_event)
- [Entra app roles](https://learn.microsoft.com/entra/identity-platform/howto-add-app-roles-in-apps)
- [Group claims and limits](https://learn.microsoft.com/en-us/entra/identity/hybrid/connect/how-to-connect-fed-group-claims)
- [Graph profile photo](https://learn.microsoft.com/en-us/graph/api/profilephoto-get)
