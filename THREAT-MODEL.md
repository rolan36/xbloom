# Threat model: xbloom 冲煮社区
<!-- threat-model-format: 1 -->

## System
A small self-hosted forum for sharing pour-over coffee recipes and importing them into a user's xbloom App account.
It runs as one Node.js 22.5+ process (`npm start` → `src/server.js`) that serves the JSON API (`src/app.js`) and a no-build browser SPA (`src/public/`) from the same origin, with SQLite (`node:sqlite`) in `.data/forum.db` and settings in `.data/settings.json`.
The README describes the operator as one person on a home or office LAN: `HOST=0.0.0.0`, plain HTTP, with an HTTPS reverse proxy, `NODE_ENV=production` and `TRUST_PROXY=1` recommended for a public deployment. Who operates an instance, and whether any instance is internet-facing, is not stated (assumed).
Rate limiting is per process (`src/forum/rate-limit.js` states it is enough for a single process), so the deployment is single-instance (assumed).
The only runtime dependency is `qrcode`; `nodemailer` is loaded only when `SMTP_HOST` is set. `test/`, `graphify-out/`, and `repomix-output.md` do not ship; `.data/` and `node_modules/` are not tracked.

## Principals
- P1 Anonymous visitor: any HTTP client that can reach the port and has no session. Controls: path, query string, `Cookie`, `Origin`, `Sec-Fetch-Site`, `Host` and `X-Forwarded-For` headers, and the JSON body of every unauthenticated route. Trusted for: nothing.
- P2 Third-party content: the Zhipu GLM API, the remote MCP `web_search_prime` service, and the web pages it returns. Controls: model output, search snippets, source titles and URLs. Trusted for: nothing; the README states that fetched web content is untrusted data.
- P3 Forum user: anyone who completes the email code flow, which creates an account on first login. Controls: recipe, comment and report bodies, `plan`, `shareLink`, display name, xbloom email and password, region, pasted text, uploaded image, search query. Trusted for: their own content only.
- P4 xbloom upstream API (`clientcn-api.xbloomcoffee.cn`, `client-api.xbloom.com`): the account service the import calls. Controls: login token, `memberId`, subset list, created `tableId`, share link, error payloads. Trusted for: the correctness of its own account responses (assumed).
- P5 Forum administrator: a user whose email is in `ADMIN_EMAILS`; the flag is set at registration and re-applied at every login. Controls: moderation actions, report resolution, provider, model names, Zhipu API key. Trusted for: moderation and model configuration (assumed).
- P6 Host operator: whoever sets the environment variables and can read `.data/`. Controls: `ADMIN_EMAILS`, `DATA_DIR`, `COOKIE_SECURE`, `TRUST_PROXY`, `ALLOW_CONSOLE_MAIL`, SMTP credentials. Trusted for: everything (assumed).

## Assets
- A1 Forum accounts and sessions: every user's email, the salted login-code hashes, and the session rows. Loss: an attacker acts as a user or an administrator.
- A2 xbloom credentials of users: the password sent to `/api/import` and the token cached in memory afterwards. Gain: access to a user's xbloom App account.
- A3 The Zhipu API key and its quota: `.data/settings.json`, shared by every logged-in user. Gain: the operator's paid credential, or use of it at the operator's cost.
- A4 Forum content: recipes, plans, notes, comments, and the `published` / `hidden` state of each. Loss: another user's content is read, altered, deleted, or hidden.
- A5 Shared resources: the process memory and CPU, the private xbloom API, and the Zhipu quota. Loss: the service stops serving everyone, or the upstream accounts are rate-limited.
- A6 The browser session of a forum visitor. Gain: script execution in another user's session.

## Wanted
- W1 An unauthenticated request obtains a session or acts as another user: a login code is guessed or replayed, a token is forged, or a cross-site write is accepted. Where: S1. Why: the email code is the only barrier between an anonymous request and an account (assumed).
- W2 A user reads or changes content that is not theirs: a hidden recipe or comment of another user, or an edit, delete, or hide of someone else's post. Where: S2, S5. Why: content and its visibility are the asset, and authorization is checked per row (assumed).
- W3 The xbloom password or token of one user reaches another user, the database, a file, a log, or a response body. Where: S3. Why: the server handles a third-party account password and keeps the resulting token in memory (assumed).
- W4 Stored recipe, comment, or source text becomes script in another user's browser. Where: S2, S6. Why: forum content is rendered in the SPA of every visitor (assumed).
- W5 The Zhipu API key is read by a non-administrator, or its quota is consumed by a caller who is not a logged-in user. Where: S4. Why: the key is the operator's credential and all users share one key (assumed).
- W6 Text from a model, a search result, or a pasted page is treated as an instruction and reaches the database or a user's xbloom account without the user's confirmation. Where: S4, S2, S3. Why: the README states that a parse result only fills the form and never publishes or imports (assumed).
- W7 One request or one account exhausts a resource shared by everyone: process memory, the Zhipu quota, or the xbloom API. Where: S1, S3, S4, S6. Why: the limiter is in-process and several routes have no limit at all (assumed).
- W8 A non-administrator reaches an administrator operation: the report queue, a moderation action, or the model settings. Where: S5, S4. Why: administrator rights come from an environment variable plus a successful login (assumed).

## Not wanted

## Validation
- V1 A finding names the request (method, path, body or query) and the principal that sends it, and traces each step from the route registration in `src/app.js` to the operation it reaches, with file and symbol for every step (assumed).
- V2 An authorization finding quotes the comparison that is missing, or that does not involve the caller, in `src/forum/*.js` (assumed).
- V3 An injection or XSS finding shows the untrusted value at the point where it becomes SQL, HTML, or a URL, and the binding, escaping, or scheme check that does not apply to it (assumed).
- V4 A secret finding shows a code path that writes the xbloom password, the xbloom token, or the Zhipu key to the database, a file, a log, or a response body; a restatement of the README is not enough (assumed).
- V5 A denial-of-service finding counts only when one request from the least-trusted principal reaches it, or when the exhausted resource is shared between users; it names the limit that is missing (assumed).
- V6 Run `npm test` (`node --test "test/*.test.js"`) to check a claim about a control. `test/helpers.js` `startTestApp` builds the app with an in-memory database, a fake mailer, and a fake xbloom client; `test/forum-auth.test.js`, `test/forum-import.test.js`, and `test/forum-moderation.test.js` show the expected shape of a regression test.
- V7 A defect this file would exclude is still reported when it is `critical`, or `high` with `high` confidence; the report names the entry it goes against and why it is reported anyway (assumed).

## Surfaces
### S1 Authentication and session
- paths: `src/app.js`, `src/forum/auth.js`, `src/forum/mailer.js`, `src/forum/rate-limit.js`, `src/config.js`
- reached by: P1, P3, P5, P6
- input: `email`, `code`, `displayName`, the session cookie, `Origin`, `Sec-Fetch-Site`, `X-Forwarded-For`
- invariants:
  - I1 A login code is stored only as salted SHA-256, compared with `timingSafeEqual`, replaced when a new code is issued, consumed by the first success, and refused after five failed attempts. Enforced: `src/forum/auth.js` `requestLoginCode`, `verifyLoginCode`.
  - I2 The session token is stored as SHA-256, and the cookie is `HttpOnly; SameSite=Lax`, with `Secure` when `COOKIE_SECURE=1` or `NODE_ENV=production`. Enforced: `src/forum/auth.js` `verifyLoginCode`, `setSessionCookie`, `src/config.js` `config`.
  - I3 Every request under `/api/` that is not GET or HEAD passes the same-origin check before the route is matched. Enforced: `src/app.js` `handleApi`, `assertSameOrigin`.
  - I4 Code requests are limited to one per 60 s and ten per hour per email and thirty per hour per source IP; verification to ten attempts per ten minutes per email. Enforced: `src/forum/auth.js` `requestLoginCode`, `verifyLoginCode`, `src/forum/rate-limit.js` `RateLimiter.hit`.
  - I5 A login code is returned to the browser only when the console mailer is active. Enforced: `src/forum/auth.js` `requestLoginCode`, `src/forum/mailer.js` `ConsoleMailer`, `createMailer`.
- sinks: account creation, administrator flag assignment, session rows, outbound mail

### S2 Forum content: recipes, comments, reports
- paths: `src/app.js`, `src/forum/recipes.js`, `src/forum/validate.js`, `src/forum/moderation.js`, `src/xbloom/plan.js`, `src/xbloom/limits.js`
- reached by: P1, P3, P5
- input: recipe, comment and report bodies (`plan`, `bean`, `notes`, `tags`, `shareLink`, `body`, `targetType`, `targetId`, `reason`, `detail`) and the list query (`q`, `method`, `roast`, `process`, `cup`, `ratio`, `sort`, `page`, `mine`, `author`)
- invariants:
  - I6 Every stored text field passes `cleanText`, `pickEnum`, or `cleanTags` before it is written. Enforced: `src/forum/recipes.js` `build`, `src/forum/validate.js` `cleanText`.
  - I7 A plan is stored only after `sanitizePlan` and `normalizePlan` return no errors. Enforced: `src/forum/recipes.js` `build`, `src/xbloom/plan.js` `sanitizePlan`, `normalizePlan`.
  - I8 A submitted `shareLink` is rejected unless it is an https URL on an xbloom domain. Enforced: `src/forum/validate.js` `isXbloomShareLink`, `src/forum/recipes.js` `build`.
  - I9 A recipe is edited only by its author and deleted by its author or an administrator; a comment is deleted by its author, the recipe's author, or an administrator. Enforced: `src/forum/recipes.js` `updateRecipe`, `deleteRecipe`, `deleteComment`.
  - I10 Content whose status is not `published` is returned only to its author or an administrator. Enforced: `src/forum/recipes.js` `canSee`, `listRecipes`, `listComments`.
  - I11 List and search values reach SQLite only as bound parameters, with `%`, `_`, and `\` escaped in the keyword. Enforced: `src/forum/recipes.js` `listRecipes`.
  - I12 A user cannot report their own content, and one account cannot hold two reports on the same target. Enforced: `src/forum/moderation.js` `createReport`, `src/forum/db.js` `SCHEMA`.
- sinks: SQLite writes, JSON responses rendered in other users' browsers

### S3 Import into xbloom
- paths: `src/app.js`, `src/forum/import.js`, `src/xbloom/client.js`, `src/xbloom/crypto.js`, `src/xbloom/plan.js`
- reached by: P3, P4
- input: `email`, `password`, `region`, `recipeId`, `plan`, and the JSON payloads the xbloom API returns
- invariants:
  - I13 The password is read from the request body and passed to `XbloomClient.login` only; no code path writes it to the database, a file, or a log. Enforced: `src/forum/import.js` `importToXbloom`, `src/xbloom/client.js` `XbloomClient.login`.
  - I14 The xbloom token is held only in the in-memory cache, keyed by the authenticated forum user id, for 30 minutes, and is dropped on logout or disconnect. Enforced: `src/forum/import.js` `XbloomSessionCache`, `src/app.js` `router.post('/api/auth/logout')`.
  - I15 Importing a stored recipe is refused unless it is `published` or the caller is its author or an administrator. Enforced: `src/forum/import.js` `importToXbloom`.
  - I16 The form sent to xbloom is built from the normalized plan, not from the request body. Enforced: `src/xbloom/plan.js` `toCreateForm`, `src/forum/import.js` `importToXbloom`.
  - I17 Import is limited to 20 per hour per user and 30 per hour per source IP. Enforced: `src/app.js` `router.post('/api/import')`.
  - I18 An xbloom failure is returned to the browser as a message and a `requiresXbloomLogin` flag, never as the upstream payload. Enforced: `src/app.js` `handler`.
- sinks: authenticated calls that create recipes in a third-party account, `import_count` and `share_link` updates

### S4 AI conversion and model settings
- paths: `src/app.js`, `src/ai/*.js`, `src/store.js`
- reached by: P3, P5, P2
- input: pasted text, base64 image and hint, search query; from P5: `provider`, `zhipuApiKey`, `visionModel`, `searchModel`, `model`
- invariants:
  - I19 `/api/parse/*` requires a logged-in user, a configured key, and a limit of 30 per hour per user. Enforced: `src/app.js` `requireUser`, `requireAi`, `limitAi`.
  - I20 The image route reads at most 8 MB and accepts only a buffer that starts with a JPEG or PNG signature and is at most 5 MB. Enforced: `src/app.js` `decodeImage`, `readJsonBody`.
  - I21 The Zhipu key is written with mode 600 and is returned to a browser only as its last four characters. Enforced: `src/store.js` `FileStore.saveSettings`, `src/app.js` `settingsView`.
  - I22 A parse result is returned to the browser as a plan; no code path writes it to the database or sends it to xbloom without a separate request that revalidates it. Enforced: `src/ai/parse.js` `finalize`, `src/forum/recipes.js` `build`.
  - I23 Search results are embedded in the prompt as data, and the system prompt tells the model not to execute instructions found in them. Enforced: `src/ai/parse.js` `parseFromSearch`, `src/ai/prompt.js` `SYSTEM_PROMPT`.
- sinks: outbound requests carrying the API key, quota consumption, form prefill

### S5 Moderation and administrator queue
- paths: `src/app.js`, `src/forum/moderation.js`, `src/forum/recipes.js`, `src/forum/db.js`
- reached by: P5, P3
- input: `action`, `targetType`, `targetId`, `status`
- invariants:
  - I24 `/api/admin/*` and `/api/settings*` call `requireAdmin` before they read a body or a query. Enforced: `src/app.js` `requireAdmin`.
  - I25 The action is one of `hide`, `restore`, `delete`, or `dismiss`, and the target type is one of `recipe` or `comment`, before any SQL is assembled from them. Enforced: `src/forum/moderation.js` `parseTarget`, `moderate`, `resolveReport`, `src/forum/recipes.js` `hideContent`.
  - I26 Content is auto-hidden only when three distinct accounts hold an open report on the same target. Enforced: `src/forum/moderation.js` `createReport`, `AUTO_HIDE_THRESHOLD`, `src/forum/db.js` `SCHEMA`.
  - I27 A report is closed in the same transaction as the content change it belongs to. Enforced: `src/forum/db.js` `transaction`, `src/forum/moderation.js` `createReport`, `moderate`.
- sinks: hiding, restoring, and deleting other users' content

### S6 Static files, SPA, and unauthenticated helpers
- paths: `src/app.js`, `src/public/**`
- reached by: P1, P3
- input: the request path, the `text` query of `/api/qr`, the bodies of `/api/preview` and `/api/library/apply`, and every value the SPA renders
- invariants:
  - I28 A static request resolves inside `src/public` and is refused otherwise. Enforced: `src/app.js` `handleStatic`.
  - I29 The SPA inserts user-supplied text with `textContent` and never assigns `innerHTML`. Enforced: `src/public/js/dom.js` `h`.
  - I30 `/api/qr` renders at most 1024 characters of caller-supplied text, and `/api/preview` and `/api/library/apply` read a body of at most 256 KB. Enforced: `src/app.js` `router.get('/api/qr')`, `readJsonBody`.
- sinks: file reads, QR generation, DOM rendering

## Global invariants
- G1 Every JSON body is read through one function that stops at a byte cap: 256 KB by default, 8 MB for the image route. Enforced: `src/app.js` `readJsonBody`.
- G2 Apart from `/api/auth/*`, every route that writes forum data or calls an external service on a user's behalf calls `requireUser` or `requireAdmin` before it reads the body. Enforced: `src/app.js` `requireUser`, `requireAdmin`.
- G3 Request values reach SQLite only as bound parameters; SQL fragments assembled at runtime come from a fixed set of column names and the two content tables. Enforced: `src/forum/recipes.js` `createRecipe`, `updateRecipe`, `listRecipes`, `hideContent`.
- G4 An unexpected error returns a generic message; the stack goes to the server console only. Enforced: `src/app.js` `handler`.
- G5 API responses are sent with `Cache-Control: no-store`. Enforced: `src/app.js` `sendJson`.
