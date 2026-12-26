# API Gateway Design: Kong in Front of the BFFs

Companion to `blueflames_v2_plan.md`, which covers login and logout. This covers what happens after a spoke has its token.

**Status:** design only. The Kong config below uses field names from Kong's published schema but has not been run.

## Decision

The proposal works with four changes:

| Proposed | Change | Why |
|---|---|---|
| One user token audience, `api://api_access` | One audience per app, reusing today's Titan, Phoenix and Falcon registrations | The gateway must know which app is calling |
| Use `azp` to pick the client ID and secret | Use the audience (`aud`), fixed per route | `azp` is the app that *requested* the token. With the hub, that is AuthWeb for every spoke. AuthWeb is also a public client, so it has no secret to look up. |
| First swap to learn which APIs the app may call, second swap to call one | One swap, straight to the target API | Entra already stores which app may call which API, and can refuse the token if it is not allowed |
| Treat `api://order_api/.default` as a role | Use named roles, such as `Order.Invoke` | `.default` is only something you *ask for*. It never appears in the token, which carries `aud` plus `roles` or `scp`. |

## How a call works

```
Titan UI ──user token──▶ Kong ──app token + user headers──▶ Titan BFF
         aud  = Titan-App      aud   = Titan-BFF
         azp  = AuthWeb        azp   = Titan-App
         scp  = access_as_user roles = Titan.Invoke
         roles = Titan.Viewer  X-User-Id, X-User-Roles
```

For `GET /titan/data`, Kong:

1. Validates the token's signature, issuer and expiry.
2. Checks that `aud` is Titan-App, `azp` is AuthWeb, and `scp` contains `access_as_user`. App-only tokens have no `scp`, so this proves it is a user token.
3. Checks that the user has a Titan role. If not, it returns 403.
4. Removes any `X-User-*` headers the browser sent, then sets its own from the token.
5. Gets a token for Titan-BFF using Titan-App's credentials. Kong caches it, so most calls make no request to Entra.
6. Calls the BFF. The user's token goes no further than Kong.

**Step 3 is essential.** After the swap, the token carries the app's rights, not the user's. If Kong skips the role check, any signed-in user gets whatever Titan can do.

`azp` proves AuthWeb requested the token, not that a browser sent the call. Anyone holding a user's token can replay it from another client, so permissions must rest on the user's roles.

## Registrations

Seven in total: four exist, three are new.

| Registration | Status | Purpose |
|---|---|---|
| AuthWeb | Exists, unchanged | The only sign-in client |
| Titan-App, Phoenix-App, Falcon-App | Exist as `BlueFlames-*-API`; rename for clarity | Audience of the user token, home of the **user** roles, and Kong's identity for that app. Add a credential, held only by Kong. |
| Titan-BFF, Phoenix-BFF, Falcon-BFF | **New** | Audience of the swapped token. Each has one **application** role, such as `Titan.Invoke`. |

The BFFs need their own registrations so that a user token can never be accepted by a BFF directly. The audience is simply wrong.

Settings that matter:

- Set `requestedAccessTokenVersion` to `2` on all App and BFF registrations. An `aud` in `api://...` form suggests a v1 token, and v1 tokens have `appid` instead of `azp`. In v2, `aud` is always the client ID.
- Grant each App its BFF's application role, with admin consent.
- Turn on **Assignment required** for each BFF's enterprise application. Without it, Entra issues tokens to apps that hold no role.

**Adding Order later:** register `Order-API` with an `Order.Invoke` role, grant it to the apps that need it, and add one route per app, such as `/titan/order`. A route per app keeps the client ID and secret fixed in config, with no lookup based on token contents.

## Roles in the UI, and reusing the ID token

The ID token can be reused to show *who* the user is, and the hub already passes it to spokes. It does not contain Titan's roles: Entra puts in each token only the roles defined on the registration the token is for, and the ID token is for AuthWeb.

| Option | Result |
|---|---|
| **A. `GET /titan/me` through the gateway (recommended)** | Returns the roles Kong verified plus any fine-grained permissions from the DB. One source of truth, one extra call per login. Cache it with the session. |
| B. Read `roles` from the access token in the browser | No extra call. Microsoft advises clients not to parse access tokens, but it is workable because you own the API. |
| C. Define every app's roles on AuthWeb, and make AuthWeb the API audience too | The ID token and access token then carry the same roles. But all apps share one audience, so a token stolen from one app works on all of them, and Kong cannot tell which app is calling. |

Whichever is used:

- UI roles only show or hide things. Kong and the BFF enforce them.
- Never send the ID token to the gateway as a credential. It is not issued for an API.

## Moving permissions from the DB to Entra

Split them first, because not everything belongs in Entra:

| Kind | Example | Where |
|---|---|---|
| What kind of user | `Titan.Viewer`, `Titan.Admin` | App roles on Titan-App |
| Which data | "Can edit store 214" | Stays in the DB, checked by the BFF using `X-User-Id` |

- `X-User-Id` is the Entra object ID (`oid`). The DB needs a mapping from its current user key.
- Assign roles to groups rather than individuals. That needs Entra ID P1 and direct group membership.
- During migration, compare DB permissions with token roles and log differences before switching enforcement.

## Does the BFF need proof of the user?

With the design above, the BFF trusts `X-User-Id` because the request carries a token only Kong can obtain. That holds only if BFFs are unreachable except through Kong and app credentials stay in Kong.

The alternative is Entra's **on-behalf-of** flow, where the swapped token itself contains the user. Kong's OpenID Connect plugin supports it from version 3.16.

| | App token + headers (recommended) | On-behalf-of |
|---|---|---|
| User identity | Header set by Kong | Signed, inside the token |
| Tokens to fetch | One per app and API | One per user, app and API |
| User roles | Assigned once, on the App | Also needed on each target API that checks them |
| Fits your current edge service | Yes | Bigger change |

Start with app tokens. Use on-behalf-of for an API that must verify the user itself, for example for audit. It can be chosen per route.

## Kong setup

**You do not need Datakit for this.** OpenID Connect and Upstream OAuth cover every step with configuration only. Keep Datakit for real orchestration, such as calling today's permissions service during the migration or combining several APIs.

All three plugins require Kong Enterprise. Minimum versions: Upstream OAuth 3.8, Datakit 3.11, on-behalf-of 3.16.

```yaml
_format_version: "3.0"

consumers:
  - username: authweb-spa
    custom_id: 7df9ecfb-32cd-4a38-ada0-d796349cac68   # AuthWeb client ID

services:
  - name: titan-bff
    url: http://host.docker.internal:6060/api
    routes:
      - name: titan
        paths: [/titan]
        strip_path: true
    plugins:
      - name: cors
        config:
          origins: ["http://localhost:3000"]
          methods: [GET, POST, PUT, DELETE, OPTIONS]
          headers: [Authorization, Content-Type]

      # Remove identity headers sent by the browser, before anything else runs
      - name: pre-function
        config:
          access:
            - |
              kong.service.request.clear_header("X-User-Id")
              kong.service.request.clear_header("X-User-Roles")

      # Check the user's token
      - name: openid-connect
        config:
          issuer: https://login.microsoftonline.com/e5d00c4d-eacb-4b8c-bd6e-4e57a780ce5d/v2.0/.well-known/openid-configuration
          client_id: ["69271258-d8bd-42d0-bed7-7079829e91a2"]
          auth_methods: [bearer]
          bearer_token_param_type: [header]
          audience_required: ["69271258-d8bd-42d0-bed7-7079829e91a2"]   # Titan-App
          scopes_claim: [scp]
          scopes_required: [access_as_user]                             # user tokens only
          consumer_claims: [[azp]]                                      # must come from AuthWeb
          consumer_by: [custom_id]
          roles_claim: [roles]
          roles_required: [Titan.Viewer, Titan.Admin]                   # either role
          upstream_headers_claims: [oid, roles]
          upstream_headers_names: [X-User-Id, X-User-Roles]
          upstream_access_token_header: null                            # do not forward the user token

      # Swap to Titan-App's own token for the BFF (cached by Kong)
      - name: upstream-oauth
        config:
          client:
            auth_method: client_secret_post
          oauth:
            token_endpoint: https://login.microsoftonline.com/e5d00c4d-eacb-4b8c-bd6e-4e57a780ce5d/oauth2/v2.0/token
            grant_type: client_credentials
            client_id: 69271258-d8bd-42d0-bed7-7079829e91a2
            client_secret: "{vault://env/titan-app-secret}"
            scopes: ["api://TITAN_BFF_CLIENT_ID/.default"]
```

For real environments, keep the credential in a proper vault such as Azure Key Vault rather than an environment variable. Upstream OAuth also supports `private_key_jwt`, which avoids shared secrets.

## Build order

Do Phase 1 of the v2 plan (security fixes) first. The gateway can then be built alongside the session work.

### Phase A: Entra
- [ ] Create the three BFF registrations, each with an `Invoke` application role and Assignment required on.
- [ ] Add user roles and a credential to each App registration, and grant each its BFF role.
- [ ] Set token version 2, then decode a real user token and confirm `aud`, `azp`, `scp` and `roles`.

**Done when:** a client-credentials request as Titan-App gets a Titan-BFF token containing `Titan.Invoke`, and is refused for Phoenix-BFF.

### Phase B: Titan through Kong
- [ ] Run Kong locally with the config above, on port 8000.
- [ ] `API-Titan`: accept only `aud` = Titan-BFF, `azp` = Titan-App and role `Titan.Invoke`; read the user from the headers. Replace the deprecated `passport-azure-ad` library here.
- [ ] `apps.js`: change Titan's `apiEndpoint` to `http://localhost:8000/titan/data`. Set `API_ORIGIN` in Titan's `server.js` to `http://localhost:8000`, or the Content Security Policy will block the calls.
- [ ] Add `/me` to the BFF and use it to show or hide one UI element.

**Done when these all hold:**

| Request | Expected |
|---|---|
| Titan user calls `/titan/data` | 200, and the BFF logs the right user |
| No token, or an expired one | 401 |
| User without a Titan role | 403 |
| Phoenix token sent to `/titan` | Rejected by Kong |
| ID token sent to `/titan` | Rejected by Kong |
| User token sent straight to the BFF | 401 |
| Browser sends its own `X-User-Roles: Titan.Admin` | Ignored |

### Phase C: Phoenix and Falcon
- [ ] Repeat for both, moving the shared Kong settings into a template.
- [ ] Block network access to the BFFs except from Kong.

### Phase D: Permissions, then shared APIs
- [ ] Migrate DB permissions as described above, then retire the edge service's token swap.
- [ ] Add Order and Location.

## Things to know

- **Logout does not cancel tokens.** Kong accepts a user token until it expires, typically 60 to 90 minutes. The browser deletes its copy at logout, which covers the shared-tablet case.
- **Role changes** apply when the user next gets a token.
- **Microsoft Graph** calls for job title and photo stay direct from the browser, since they use a Graph token rather than a gateway one.

## Decisions

| Question | Answer |
|---|---|
| Kong version and edition? | Enterprise, moving to 3.16 |
| Do any APIs need to verify the user themselves? | Not today, so use app tokens plus headers. 3.16 supports on-behalf-of if that changes. |
| Will other clients, such as mobile or partners, use the same routes? | Open. Assumed no, only the SPAs. |

## References

- [Access token claims](https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference) and [token versions](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens)
- [App roles in tokens](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-app-roles-in-apps)
- [Client credentials and Assignment required](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow)
- [On-behalf-of flow](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow)
- Kong: [OpenID Connect](https://developer.konghq.com/plugins/openid-connect/), [Upstream OAuth](https://developer.konghq.com/plugins/upstream-oauth/), [Datakit](https://developer.konghq.com/plugins/datakit/)
