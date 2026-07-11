# clip-share

Shared clipboard for devices on the same WiFi. A host starts a **named room** and gets a
**join code**. Other devices **discover rooms on the network** and join with that code. Once
joined, copying anything on any device shows up on all the others — automatically, in the
background. Fully local: nothing leaves your network.

Runs over self-signed HTTPS so browsers allow clipboard access on other devices.

## Install (each device)

Needs [Node.js](https://nodejs.org) 18+ on every device that runs the CLI.

**From npm (once published):**

```bash
npm install -g @entrepreter/clip-share
```

(The command is still `clip-share` after install — only the package name is scoped.)

**From this folder (before publishing):**

```bash
cd clip-share
npm install
npm link          # gives you the global `clip-share` command (or: npm install -g .)
```

Prefer not to install globally? Use `node cli.js <command>` instead of `clip-share <command>`.

Certificates are stored in `~/.clip-share/certs` (a user-writable location), so a global
install works without permission issues.

### Publishing (GitHub + npm)

The project is release-ready: git-initialized with an initial commit, `.gitignore`, MIT
`LICENSE`, and an npm `files` whitelist. Two things to do first:

1. Replace `Entrepreter` in `package.json` (`homepage`, `repository`, `bugs`) with your
   GitHub username.
2. The unscoped name `clip-share` is taken on npm, so this package publishes under the scope
   `@entrepreter/clip-share`. The scope must match your npm username (`npm whoami`) — change it if
   yours differs.

**Push to GitHub** (create an empty repo named `clip-share` on github.com first, or use the
`gh` CLI):

```bash
# option A: GitHub CLI
gh repo create clip-share --public --source=. --remote=origin --push

# option B: manual
git remote add origin https://github.com/entrepreter/clip-share.git
git branch -M main
git push -u origin main
```

**Publish to npm:**

```bash
npm login
npm publish            # uses publishConfig.access=public
```

Then anyone can install it with `npm install -g @entrepreter/clip-share`. For updates:
`npm version patch && git push --follow-tags && npm publish`.

> Tip: run `npm pack --dry-run` to preview exactly which files get published.

## The flow

**1. On the host machine — start a room:**

```bash
clip-share host office
```

This prints the room's **join code** (e.g. `4821`), a QR code, and starts syncing the host's
own clipboard. Leave it running.

**2. On another machine — see what's on the network:**

```bash
clip-share ls
```

```
ROOM     HOST                 ADDRESS
office   shivam-pc.local      192.168.1.42:3000
```

**3. Join by name and enter the code:**

```bash
clip-share join office
Enter the room code: 4821
```

That's it. Copy anything on any joined device and it lands on every other device in the room.

Phones (or anyone without the CLI) can join from a browser: open `https://<host-ip>:3000`, type
the code, and go.

## Commands

| Command | What it does |
| --- | --- |
| `clip-share host <name>` | Start the room's server **and** sync this device. Prints the join code. |
| `clip-share serve <name>` | Start only the server (a hub; doesn't sync this device's clipboard). |
| `clip-share ls` | List rooms available on this WiFi. |
| `clip-share join <name>` | Find the room on the network and join it (prompts for the code). |
| `clip-share help` | Show help. |

Flags: `--code <code>` (skip the prompt), `--name <name>` (device label), `--port <n>`,
`--poll <ms>`, `--server <url>` (join a URL directly, skipping discovery).

## Levels of "automatic"

- **CLI / native (`host`, `join`)** — true background sync. Copy anywhere, in any app, no window
  needed. This is the recommended way on laptops/desktops.
- **Browser** — auto-syncs while the clip-share tab is in front (the browser asks for clipboard
  permission once). A browser tab *cannot* read the clipboard while it's in the background — that's
  a security rule in every browser and OS, which is exactly why the native CLI helper exists.

## Phones & an "Apple Universal Clipboard"-like experience

Apple's Universal Clipboard feels magical because it's built into the OS — the system watches
the clipboard in the background and syncs via Handoff. Third-party apps **cannot** get that same
background access on phones, so here's what's actually achievable per platform:

- **Desktops (Windows / macOS / Linux):** already Apple-like. The CLI helper (`host` / `join`)
  reads and writes the OS clipboard in the background — copy anywhere, it appears everywhere. No
  window needed.
- **Android:** a native app *can* approximate it by running a foreground service (with a persistent
  notification) to watch the clipboard. Android 10+ restricts background clipboard reads, so the
  notification/foreground-service is required — close but not invisible.
- **iOS:** Apple does **not** allow any third-party app to read the clipboard in the background;
  only the system's own Universal Clipboard can. The realistic iOS experience is: a Share-sheet
  extension ("Share → clip-share") to push, and open/tap to paste. Not fully automatic — that's an
  Apple platform limit, not a design choice.

**Today, with zero install, a phone joins via the browser:** scan the QR the host prints (or open
`https://<host-ip>:3000`), enter the code, and it's in the room — receiving clips and sending with
Send/auto-send. The limit is that a phone browser only reads the clipboard while the tab is in the
foreground.

**Recommended path to get as close as possible:**

1. Use the CLI on all laptops/desktops — that half is already seamless.
2. For phones, use the browser client (optionally as a PWA "add to home screen"). Accept
   foreground-only clipboard.
3. Only if you truly need hands-free phone sync, build a thin native app (React Native/Flutter)
   that talks to the same room server: a foreground service on Android, and a Share extension +
   in-app paste on iOS. The server/protocol here is already the backbone for that — no server
   changes needed, just native clients.

## Cross-platform

Works on **Windows, macOS, and Linux** — same commands everywhere.

- Clipboard access needs **no extra setup on Windows or macOS** (built-in tools). On Linux,
  install `xsel` or `xclip`.
- First run of `host`/`serve` may trigger a **firewall prompt** (Windows Defender / macOS) — allow
  it on **private networks** so other devices can connect, and so mDNS discovery works.
- Discovery uses mDNS/Bonjour. If `ls` shows nothing (some corporate/guest networks block
  multicast), join directly: `clip-share join <name> --server https://<host-ip>:3000`.

## The certificate warning (expected)

The cert is self-signed, so a **browser** shows a one-time warning on first connect — click
**Advanced → Proceed**. The CLI accepts the LAN cert automatically. Want warning-free certs?
Install [`mkcert`](https://github.com/FiloSottile/mkcert), run `mkcert -install` and
`mkcert <host-ip>`, then drop `key.pem`/`cert.pem` into `./certs`.

## How it works

- **Transport:** WiFi/LAN only; the server binds `0.0.0.0`.
- **Discovery:** each host advertises `_clipshare._tcp` via mDNS; `ls` browses for it (`discovery.js`).
- **Auth:** the room code is the shared secret — correct code = admitted (no manual approval).
- **Realtime:** a single WebSocket hub relays clips to all authenticated members. State is in memory.
- **Clipboard:** the native helper reads/writes the OS clipboard in the background; the browser uses
  `navigator.clipboard` when focused. Echo protection stops received text from bouncing back.

## Files

- `cli.js` — the `clip-share` command (host / serve / ls / join).
- `server.js` — HTTPS + WebSocket hub for one named, code-authenticated room; mDNS advertising.
- `helper.js` — background OS-clipboard sync client.
- `discovery.js` — mDNS publish/browse.
- `public/index.html` — the browser client.
