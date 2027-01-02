# Security Policy

## Reporting a Vulnerability

Please report security issues to `firsemisphere@gmail.com`

## What this package is, and what holding the token means

`w-screenctl` is a developer / AI-agent tool: it exposes an HTTP API that drives **the host's real mouse, keyboard and desktop screenshot** (`/mouse/*`, `/keyboard/*`, `/screenshot`) and **a Chrome instance** (`/chrome/*`, including `file://` navigation and, when enabled, arbitrary JavaScript through `/chrome/evaluate`).

Whoever can call the API with a valid token therefore controls the machine at the privilege of the user running the service. **Treat the token like a password for that user account.** Run the service only on machines and accounts where you accept that.

## Secure defaults

Releases after 1.0.26 are secure by default (this is a breaking change, see README → *Upgrade Notes*):

| Area | Default |
|---|---|
| Listening address | `127.0.0.1` only. A non-loopback address (`0.0.0.0`, a LAN IP, a host name) **without a token makes the server refuse to start** and print why. |
| Authentication | Every endpoint except `GET /health` requires `Authorization: Bearer <token>`. Requests are verified by the `w-serv-gate` package before the body is read, and the token is compared in constant time. Every route declares who may use it; a route added without a declaration is rejected with `403 UNDECLARED`. **There is no option, flag or value that disables authentication** (`token: false`, an empty string or whitespace count as "not set"). |
| Token | 16–256 printable ASCII characters. If none is supplied, a 256-bit random token is generated at every start and written to `~/.w-screenctl/token-<port>` (POSIX: directory `0700`, file `0600`; Windows: inherits the user-profile ACL). The token itself is never printed, only its source and file path. There is deliberately no `--token` command-line flag (it would show up in process lists and shell history). |
| Cross-site requests | No CORS headers are sent. Any request carrying an `Origin` header is rejected with `403` unless the origin is listed in `allowedOrigins` (exact `scheme://host[:port]`; `*` and `null` are refused at startup). |
| DNS rebinding | The `Host` header must be `localhost`, `127.0.0.1` or `[::1]` (plus `allowedHosts`) when bound to loopback; otherwise `403`. When the request line carries a full URL, its host must match the `Host` header. Header parsing is strict: duplicate `Host` / `Authorization` headers and values padded with non-HTTP whitespace (e.g. NBSP) are rejected. |
| Arbitrary JavaScript | `POST /chrome/evaluate` is disabled (`403 EVALUATE_DISABLED`) unless explicitly enabled (`enableEvaluate`, `SCREENCTL_ENABLE_EVALUATE=1`, or `node g.mjs --evaluate`). |
| Logs | The token is never written to logs. Failed operations are logged with their kind, status and route only; the original error is not printed, because it may contain URLs, page text or typed text (possibly a password). Turn on `logDetail` (`node g.mjs --log-detail`) or supply `funLog` only while troubleshooting, and handle that output as sensitive. |
| Error responses | The `error` field is a fixed text and never carries the original exception. The only exception is `/chrome/evaluate`, where an error thrown by the caller's own script is returned as it is. |
| Resource use | Each kind of operation has a limit on concurrent and waiting requests and a time limit, so that a single caller cannot occupy the whole service. |
| Browser extension driver | Off by default (`driver: 'plugin'`, `SCREENCTL_DRIVER=plugin`, `node g.mjs --driver plugin`). When on, `/chrome/*` works in one tab of the user's own browser, only after the user presses "Allow control of this tab" in the extension, and until the user presses stop. The connection endpoint `/plugin` shares the port and accepts WebSocket upgrades only from a browser extension origin; the `Host` check is the same as for every other endpoint. The pairing code is separate from the API token and is never sent: each side proves that it knows the code (HMAC-SHA256 over two random numbers), and the extension sends no tab information and accepts no command before the server has been verified. At most 5 unpaired connections, 5 seconds and 8 KiB each. Running code needs both `enableEvaluate` on the server and "Allow running code" in the extension (off by default). The extension asks for the `debugger` and `storage` permissions only, and checks every command itself. |
| System-level endpoints | `/screenshot`, `/mouse/*` and `/keyboard/*` are on by default (they are the main purpose of the package) and protected by the token. For Chrome-only use they can be switched off as a group (`enableSystem: false`, `SCREENCTL_ENABLE_SYSTEM=0`, `node g.mjs --no-system`): `403 SYSTEM_DISABLED`, still after token verification, and recorded. |
| Audit log | On by default. Every control action and every rejected request (400 `BAD_REQUEST` for a request target that has no path or cannot be parsed, 401, 403) is appended as one JSON line to `~/.w-screenctl/audit-<port>.jsonl` (time, method, path, source IP, status, duration, result and a parameter summary; denials also carry the reason code). Never recorded: the token / `Authorization` header, request bodies, typed text (only its length), evaluate scripts (only length and SHA-256), URL query strings / fragments / credentials, `userData` paths, response content. Single-character key presses (possibly a password typed key by key; counted per grapheme, so a single emoji counts too) are recorded as `<char>`, and key strings that are not known key names as `<key>`. Whatever carrier it travels in (for example a token mistakenly placed in a URL path), the current token (and the pairing code of the extension) is scrubbed from every line before it is written, `Origin` / `Host` values are recorded only if they pass a syntax check (credentials, paths and query strings are dropped), long segments of unregistered paths and segments that contain `@` are masked, and a request target that cannot be parsed is recorded as `<invalid>`. File mode `0600` (POSIX), size-capped (5 MiB) with rotation (5 files kept). The original error of a failed operation is not recorded either, only its code; `logDetail` does not change this. A write failure never fails a request (one console warning). It can be switched off (`auditLog: false`, `SCREENCTL_AUDIT_LOG=0`, `--no-audit-log`), which prints a warning at startup. |

Why a token even on loopback: without one, any web page the user visits can send requests to `http://127.0.0.1:<port>` (cross-site request forgery), and DNS rebinding can defeat same-origin protections. The token is the only control that does not rely on browser behaviour; the `Origin` / `Host` checks are defence in depth.

## Known limits (by design, not vulnerabilities)

- **Whoever holds the token has full control** of the mouse, keyboard, screen and Chrome, including reading local files through a `file://` page. Do not share the token, do not commit token files, and rotate it (edit the token file and restart) if it may have leaked.
- Binding to a non-loopback address is supported only when a token is set, but the token then travels **in clear text over HTTP**. Prefer an SSH tunnel (`ssh -L 7000:127.0.0.1:7000 host`) or a TLS-terminating reverse proxy, and restrict the port with a firewall. On a non-loopback bind any `Host` name is accepted unless `allowedHosts` is set; a `Host` that is malformed or duplicated is still rejected with `403` and recorded.
- There is no rate limiting or lockout on failed authentication; use a random token of at least 32 characters (the generated one is 43).
- On Windows the file mode bits have no effect; the token file is protected by the ACL of its folder (the default user profile is readable only by the user and administrators). Do not store it in a shared folder.
- The audit log is an operational record, **not tamper-proof** (anyone who can write the directory can edit it) and it contains source IPs, endpoints, coordinates and URLs without query strings: keep it out of version control and do not share it. The source IP is the socket address; `X-Forwarded-For` and similar headers are deliberately ignored because clients can forge them (behind a reverse proxy every entry shows the proxy's address). One log file must be written by one instance only.
- With the browser extension driver, whoever holds the API token can open any site in the allowed tab and act **with the user's current sign-ins** until the user stops it. An exported extension folder that contains a pairing code (`config.json`) must be kept as confidential as the code itself. If the extension connects over plain `http` to another machine, the content can be read or altered on the way (the extension shows a warning); use an SSH tunnel or a TLS-terminating proxy.
- With `opt.headless: false` and the system-level endpoints, input goes to whatever window has focus on the real desktop.

## Hardening checklist for operators

1. Keep the defaults (loopback, generated or file-based token, `evaluate` off).
2. Supply the token through a file (`SCREENCTL_TOKEN_FILE`) or an environment variable that only the service account can read; see `service/` for ready-made units.
3. Enable `/chrome/evaluate` only for sessions that need it.
4. Do not widen `allowedOrigins` to origins you do not control, and never to user-generated content hosts.
5. Run the service as a dedicated, low-privilege user where possible.
6. Leave the audit log on, review the `denied` entries from time to time, and start with `--no-system` (or `SCREENCTL_ENABLE_SYSTEM=0`) whenever mouse / keyboard / desktop-screenshot control is not needed.
