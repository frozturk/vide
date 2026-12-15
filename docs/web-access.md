[← Vide](../README.md)

# Web and mobile access

While Vide runs, the desktop window and paired browsers share live terminals.
Typing, launching an agent, or closing a tab on one device affects the others.
Pair only devices you trust with access to your shell.

## On the same computer

1. Open **Settings → Web access** in Vide.
2. Visit [localhost:7878](http://localhost:7878) in a browser on the same computer. Development builds use [localhost:7879](http://localhost:7879). You can change the port in Settings (`webPort`).
3. Enter the one-time pairing code or use **Copy pairing link**.

Each code works once and expires after five minutes. Pairing links put the code
after `#`, keeping it out of the initial page request. The page submits the
code to pair the device. Ten incorrect attempts pause pairing for a minute.
Each paired browser gets its own HttpOnly cookie. Under **Paired devices**,
check connection status and revoke one device or all of them.

## On a phone or another computer

Vide listens on `127.0.0.1`. Set up a tunnel or relay first, then scan the QR
code in **Settings → Web access**. You can also open the remote address and
enter the code manually.

### Tunnel

With Tailscale Funnel configured, run the following on the computer running Vide.
Replace `7878` if you changed the port.

```sh
tailscale funnel --bg 7878
```

This publishes an HTTPS address on the internet. TLS terminates on the host
computer. Vide detects the Tailscale address for the QR code. For a different
tunnel, set **Public URL** in Settings.

### Cloudflare relay

The [relay](../relay) is a Cloudflare Worker. Vide makes an outbound connection
to it, so you can use it without running a tunnel. Cloudflare can see relayed
traffic. Each instance lives at `/i/<id>/`. The relay home page lists instances
paired with the current device.

1. Install the [project dependencies](../README.md#build-from-source) in the repository root.
2. Create the gitignored file `relay/.env` with `RELAY_DOMAIN=vide.example.com`, replacing the example with your domain.
3. Deploy from the repository root using the commands below. The build bundles the web UI from this checkout.
4. In Vide, set **Relay URL** to your deployed HTTPS address. This takes precedence over **Public URL**.

```sh
cd relay
npm install
npm run deploy
```

To restrict which hosts may register, run `npx wrangler secret put RELAY_TOKEN`
from `relay/` and enter the same value in **Relay Token** on each host. The
first instance to claim an ID owns it. Devices still pair individually.

### Protocol compatibility

The Worker serves the web UI and forwards pairing, `/ping`, and `/ws` to the
desktop instance. It checks the protocol number in
[`src/shared/protocol.ts`](../src/shared/protocol.ts). Bump `PROTOCOL` when an
IPC channel, message shape, or terminal frame breaks compatibility between
the web UI and desktop. Release Vide and redeploy the relay together.

## Using the web client

Phones open [Vide Chat](chat.md) first. Choose a project at the top or use
**All projects** to coordinate agents across repositories. Tap **Terminals**
to switch back to the terminal view.

- On mobile, use the workspace drawer and the key bar for Escape, Tab, sticky Ctrl, arrows, Ctrl+C, and paste. Add the page to your home screen for full-screen use.
- To hide Claude Code’s input box behind the mobile composer, set `"hideClaudeInputBox": true` in [config.json](workspaces.md#configuration). This is experimental and off by default.
- Browsers reserve shortcuts such as `⌘T`, `⌘W`, and `⌘N`. Use the command palette or on-screen controls instead.
- The [desktop browser pane](browser.md) stays on the desktop. Open sites in your device’s browser.
- Vide’s web server sends `X-Robots-Tag: noindex` and disallows crawling in `robots.txt`.
