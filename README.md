# Diff Review

A local browser review desk for Git changes. The daemon resolves Git targets, stores review sessions and comments in SQLite, and renders diffs with [`@pierre/diffs`](https://diffs.com/docs).

## Security

The private API always binds to loopback (`127.0.0.1` / `localhost`). An optional, separately authenticated HTTP entry can listen on one explicitly configured interface. Set `DIFF_REVIEW_TOKEN` (fallback: `PI_MONITOR_TOKEN`) to protect **all** API routes, including local CLI requests, images and event streams. Health and authentication status remain public; login validates the token. Without a token, only direct loopback use is supported; unknown Host names and forwarded requests are rejected.

Authenticated users can read local Git data, use your `gh` credentials, and start Pi sessions. Use a long random token (at least 32 random bytes recommended), keep it private, and restrict any remote entry to a trusted private network. This is not a multi-user permission system.

### Remote browser sign-in and Monitor embedding

Manually copy the Monitor token into Diff Review's `~/.diff-review/.env`, or set the same `PI_MONITOR_TOKEN` in both services. Setup does not read or copy secrets automatically. For an independent Tailscale HTTPS entry forwarding to `127.0.0.1:47658`, configure:

```dotenv
DIFF_REVIEW_TOKEN=<manually copied Monitor token>
DIFF_REVIEW_PUBLIC_ORIGIN=https://review-host.example.ts.net
```

For plain HTTP without sudo, a TLS proxy, or Tailscale Serve, configure a separate unprivileged entry instead:

```dotenv
DIFF_REVIEW_TOKEN=<manually copied Monitor token>
DIFF_REVIEW_PUBLIC_ORIGIN=http://ec2-dev:47659
DIFF_REVIEW_PUBLIC_LISTEN_HOST=100.100.246.17
```

Replace the host and interface IP with your actual values. `DIFF_REVIEW_PUBLIC_LISTEN_HOST` must be one literal interface IP, never a wildcard. It enables an HTTP listener on the public origin's explicit port (1024–65535); authentication is mandatory. The private API stays on `127.0.0.1:47658`. Public requests require the exact configured Host, reject forwarded headers, and never trust loopback Host/Origin exceptions. Leaving this setting unset creates no public listener; existing external HTTPS entries continue to work.

**HTTP does not encrypt tokens, cookies, or review data.** Use it only on a trusted private connection and restrict access with your existing network controls. Cookies are host-only, but not port-isolated: other HTTP services on that hostname can receive the cookie. HTTPS remains available when transport encryption is needed.

With a token and public origin configured, HTTP(S) pages may embed reviews by default; there is no mandatory per-Monitor origin registration. This deliberately relaxes clickjacking protection: a malicious embedding page can disguise the real UI and induce a signed-in user to click an action. Authentication and API Origin checks do not prevent those UI-driven actions. For stricter framing, optionally set `DIFF_REVIEW_EMBED_ORIGINS` to a space- or comma-separated list of trusted Monitor origins; remove old guessed values to use the unrestricted public default. Private/local deployments without a public origin keep conservative loopback framing.

Use actual HTTP(S) origins (optional trailing slash, no credentials, paths, queries or fragments). Configure Monitor with `PI_MONITOR_DIFF_REVIEW_PUBLIC_ORIGIN` (or `DIFF_REVIEW_PUBLIC_ORIGIN`) pointing at the same review origin. Monitor checks that the running daemon reports this exact canonical `publicOrigin` from `/api/auth/status`; mismatched configuration is rejected. Keep the private API loopback-bound; an external HTTPS entry is not created automatically. Restart the daemon explicitly after changing configuration.

The browser shows a token sign-in dialog before loading reviews. `POST /api/auth/token` exchanges that master token for a separate, HMAC-signed browser credential expiring after 30 days. The browser keeps only `{ credential, expiresAt }` in origin-scoped localStorage; it does not persist the master token. The credential is bound to the public origin or private-loopback audience, cannot renew itself, and is accepted only through the Authorization header. Requests omit cookies and reject redirects. Existing cookie sign-ins are not imported: reload and sign in once after upgrading.

Cookies are not required for HTTP or cross-site iframe login. Browsers may also partition or deny localStorage; if reads/writes are unavailable, the credential stays in memory and a notice explains that reloading requires signing in again. Preference storage uses the same failure-safe boundary, so storage denial does not crash the workspace. localStorage and memory are readable by same-origin JavaScript, unlike HttpOnly cookies: XSS can steal an unexpired credential, and unrestricted embedding retains the clickjacking tradeoff above. No credential is put in a URL, parent-window message, or cross-tab event. Tabs reconcile stored sign-ins before requests and expiry handling. A stale 401 may retry a read once with a different current credential, never replay a mutation or erase another tab's sign-in. Automatic expiry/failure handling ignores invalid shared values rather than deleting them: localStorage cannot atomically compare and remove. Explicit sign-in replaces the stored credential.

JSON APIs and status probes share one authenticated fetch helper. Live events use cancellable fetch-based SSE with bounded reconnect backoff and the browser credential's expiry deadline. Persistent-credential tabs can share events through Web Locks/BroadcastChannel; unavailable or denied coordination and memory-only sign-ins use one stream per frame. Protected avatars and GitHub attachment images/videos use lazy authenticated fetches and per-consumer blob URLs, revoked on source changes/unmount. Payloads are bounded to 100 MiB; videos must finish buffering before playback, and several visible attachments can still consume substantial memory. External image URLs are not sent credentials. Only explicitly allowed raster-image and video MIME types become blob URLs; protected SVG, XML, HTML, missing types, and other unknown formats are rejected before reading the body. An origin-inheriting blob does not retain the original response's sandbox, so rejecting active formats is required even for an image that would render inertly in an `<img>`. Protected media responses also remain private/no-store and sandboxed for direct endpoint navigation.

Credential exchange, cookie login/logout, and cookie-authenticated mutations require an exact trusted Origin. Explicit master/browser bearer headers do not use ambient cookies; cross-origin API access is still not enabled. Framing permission never authorizes cross-origin API calls. The parent handshake accepts only the actual HTTP(S) parent window and replies to its exact origin with its nonce; it never transfers tokens. The CLI sends a bearer token from the same configuration; other API clients must do likewise. Legacy `POST /api/auth/login` and `/api/auth/logout` retain HttpOnly cookie compatibility; logout clears only that cookie, not a persisted browser bearer. Removing the localStorage credential and reloading signs out that browser context, but cannot revoke a copied credential. Rotating the master token and restarting invalidates all derived browser credentials and cookies. Failed login attempts are limited to 20 per minute per daemon. Health is `GET /api/health`; `GET /api/auth/status` reports `required` and `authenticated` without exposing credentials.

## Setup

Requires Node.js 22.12 or newer and Git. GitHub PR review also requires an authenticated [GitHub CLI](https://cli.github.com/).

```bash
pnpm install
pnpm run build
pnpm link
diff-review setup-skill
```

`pnpm link` registers this package globally and puts the `diff-review` binary on your PATH (the directory from `pnpm bin -g`; run `pnpm setup` if that directory is missing). Confirm with `which diff-review` that it points at this checkout. If an older `npm link` still wins, remove it with `npm unlink -g diff-review`.

`setup-skill` installs the bundled `/explain-diff` skill at `~/.agents/skills/explain-diff/SKILL.md`. Run it again after updating Diff Review to refresh the skill.

Open a review from any Git repository:

```bash
# A stacked branch's own changes; otherwise local changes (staged, unstaged, untracked),
# or origin/<default>...HEAD when there are none
diff-review

diff-review --unstaged
diff-review --staged
diff-review origin/master...HEAD
diff-review HEAD~3..HEAD
diff-review HEAD
diff-review --pr 42
```

On a stacked branch (one whose `branch.<name>.base-branch` is not the default branch), local reviews show a switch between the layers below, this branch, and both.

The command starts the daemon when needed and opens the review in a browser. Browser links, including `session create` text and `--json` output, use `DIFF_REVIEW_PUBLIC_ORIGIN` when configured (requires a token); otherwise they use the local daemon address. CLI API requests always use loopback and send the configured token only in the Authorization header, never in a review URL. In a multi-commit review, use the header's **Commits** dropdown: click a commit to view it alone or Shift-click another commit to select a continuous range.

Control the daemon explicitly with:

```bash
diff-review service status
diff-review service start
diff-review service restart
diff-review service stop
```

It listens on `http://127.0.0.1:47658` by default (`DIFF_REVIEW_PORT`). On startup it loads `.env` from the current working directory, then `~/.diff-review/.env` (or `$DIFF_REVIEW_DATA_DIR/.env`). Variables already set in the environment are left unchanged.

## Agent annotations

An already-running agent can open a session without opening the browser:

```bash
diff-review session create --repo . origin/master...HEAD
```

The same repository and resolved commit range (`base...head`) reuse the existing local session, so later `session create` calls keep the same ID and annotations. A new session is opened when those commit SHAs change. Pull requests still open a new session when the base or head revision changes.

Alternatively, copy the session ID from the browser. Build a narrative with section overviews and inline notes:

```bash
diff-review section set drs_abc123 RETRY --order 10 --body "Retry now covers every 5xx"
diff-review annotation add drs_abc123 RETRY --file src/retry.ts --new-line 42-48 --body "The retry condition now includes every 5xx response"
diff-review annotation update drs_abc123 RETRY-1 --body "Updated explanation, preserving replies"
diff-review annotation show RETRY-1@812
diff-review section set drs_abc123 RETRY --order 9.5
diff-review section list drs_abc123 --json
```

Section prefixes use 2–12 uppercase letters/digits, starting with a letter. `section set` is a partial upsert: supply a body when creating a section; later calls change only supplied fields. Order is a finite number sorted ascending, including decimals. Omitted order defaults to max + 10 (first: 10) on creation and stays unchanged on update. Ties retain creation order.

Use `--body` or `--body-file <path>` (`-` for stdin), not both. Inline notes require exactly one of `--new-line` or `--old-line` (`42` or `42-48`, inclusive). New section notes receive stable IDs such as RETRY-1; counters are not reused after deletion. Short IDs repeat across reviews, so output also gives a marker such as RETRY-1@812 (`marker` in JSON) that names one annotation everywhere; `annotation show` prints it with its code and replies. In a host with a chat, such as Pi Monitor, send buttons deliver your comments to that chat with these markers. `annotation update` changes an existing agent note's body only, preserving its anchor and replies. Repeating `annotation add` creates another note; do not blindly retry uncertain writes.

The UI interleaves section overviews and files. A file appears once, under its earliest ordered referencing section; later sections link to their annotations on that file. Changing section order may relocate shared files. Unreferenced files appear at the end. Old notes remain ungrouped without changing IDs or replies.

Legacy `annotate --comment` remains available for ungrouped line notes and global comments. Importance writes are rejected; historical importance values no longer affect ordering or line wash.

Diff comments default to local annotations stored in `~/.diff-review/reviews.db`; set `DIFF_REVIEW_DATA_DIR` to use another directory. Reviews not updated or used for 30 days are deleted automatically if they have no comments, sections, or Chat runs; their links stop working. Marking files as viewed or deleting a comment counts as use. The newest review is always kept so review numbers are never reused. On a pull request, select **Review comment** while adding or editing a comment to queue that user comment for GitHub. **Submit review** publishes the queued user comments with the review; agent annotations always stay local.

## Chat

**Chat** on a pull request opens a drawer over the review. The model list comes from `pi --list-models`, filtered to gpt-5.6 and gpt-6. Pick a model in the drawer; that chat keeps it across refresh and follow-ups, and a later change switches only that chat. Diff Review passes `--model` / `--thinking` to that Pi process only and reasserts the same model over RPC before each prompt — it does not change Pi's default. The first message creates a detached PR worktree and a Pi RPC session under `~/.diff-review/worktrees` and `~/.diff-review/pi-sessions` (or `DIFF_REVIEW_DATA_DIR`). Pi starts with a short summary of the pull request — title, link, author, branches, the reviewed revision and its description — so questions can refer to the PR without restating it. Follow-ups reuse that session. Saved runs remain available for 14 days after their last use. The daemon checks for expired runs at startup and every six hours. Automatic cleanup skips the live Pi process and worktrees with modified or untracked files; annotations remain in Diff Review after the worktree and Pi session are removed.

### Run chats in Pi Session Monitor

By default Diff Review runs Pi itself and needs nothing else. To read and continue the same chats in [Pi Session Monitor](https://github.com/houkanshan/pi-session-monitor), set these in `~/.diff-review/.env` and restart the daemon:

```dotenv
DIFF_REVIEW_CHAT_BACKEND=monitor
# Optional; this is the default.
PI_MONITOR_URL=http://127.0.0.1:4899
# Monitor's token. DIFF_REVIEW_TOKEN is used when this is not set.
PI_MONITOR_TOKEN=<Monitor token>
# Optional: the Monitor address browsers open, when it differs from PI_MONITOR_URL.
PI_MONITOR_PUBLIC_ORIGIN=https://monitor-host.example.ts.net
```

Monitor must run on the same machine with Durable enabled (`PI_MONITOR_DURABLE_DIR`), and `~/.diff-review/worktrees` must be in its `PI_MONITOR_ALLOWED_ROOTS`. Setting that variable replaces Monitor's default roots, so list those too.

- Each new chat is a Durable session named `Review #<number>: <title>`. Messages sent in either app appear in both; the drawer links to the session.
- A chat stays with the backend it started on. Existing Pi chats keep working in Diff Review and stay read-only in Monitor.
- When Monitor is not running, sending fails with an explanation. Diff Review does not start a separate Pi chat instead.
- When Monitor answers but does not have a chat's session, for example because `PI_MONITOR_URL` names another instance, sending fails too, and the worktree is kept. Diff Review never replaces the session with a new one.
- The session has the `read` and `bash` tools. This avoids accidental edits; it is not a sandbox, because `bash` can write files.
- Following a new pull request revision moves the worktree only when that discards nothing. Otherwise sending asks you to save or discard the changes first.
- The worktree is removed 14 days after the last activity in either app. Monitor keeps the conversation, and the next message from Diff Review restores the worktree.
- A branch created in Monitor is a separate session; the drawer keeps showing the original one.

## Development

```bash
pnpm run dev
pnpm test
pnpm run typecheck
pnpm run build
```
