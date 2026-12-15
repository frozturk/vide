[← Vide](../README.md)

# Web and mobile access

Vide uses an HTTPS relay for all remote access. The desktop opens an outbound
connection and can run local sessions even if the relay is offline. Keep the
host computer awake with Vide running while you use it remotely.

## Enroll a desktop

1. Set up the [Cloudflare relay](#cloudflare-relay) or get its HTTPS address and group token from the operator.
2. In Vide, open **Settings → Remote access**, enter the relay URL and choose **Enroll**.
3. Check the address in the browser that opens. Enter the eight-character code shown in Vide and the group token. Each code works once and expires after five minutes or five incorrect attempts.
4. Return to Vide. When the status reads **Connected**, other devices in the group appear in Settings. Access starts off for every device.

If you used an older version of Vide, upgrade the relay and desktop together,
rotate any previously shared tokens and enroll each device again. Old pairings
and grants do not carry over.

## Connect another desktop

Enroll both computers in the same group. On the computer hosting the sessions,
open **Settings → Remote access**. Verify the other computer’s device ID against
the ID shown in its settings, then enable **Allow** for that device.

On the other desktop, choose a terminal or chat from the workspace sidebar.
Select the computer name in the top bar to return to your own sessions.
Access is one-way. To control both computers from each other, grant access
on both. Each desktop uses its own installed interface. Files, accounts,
processes and browser panes stay on their respective computers.

## On a phone or another computer

1. Open the relay URL in your browser. For home screen use, add the relay home page first and launch it from there. A standalone app may have its own cookies.
2. Enter a device name and the group token. Each browser profile enrolls as a viewer and shares no sessions of its own.
3. On the host, compare the ID on the phone with the device in **Settings → Remote access**. Enable **Allow** for that device.
4. Tap **Open** next to the computer on the relay home page.

## Access and revocation

An approved device can control the host’s terminals and chats, including
running commands. Grant access only to devices you trust. Switching access off
disconnects that device from this host. Commands already started can keep running.

- To leave the group, choose **Disconnect** in desktop Settings or **Remove this device** on the relay home page.
- To remove a lost device from the whole group, open **Manage devices** at `/manage`, enter the group token, verify the device ID and confirm revocation.
- Anyone with the group token can enroll devices and remove members. If it leaks, replace it in the Worker secret. A new token creates a different group, so enroll the remaining devices and grant access again.

The desktop encrypts its own device credential with Electron’s OS-backed
[`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage).
Enrollment requires a supported key store. A viewer uses a Secure, HttpOnly,
SameSite=Strict cookie. Vide does not save the group token after enrollment.
Someone controlling an unlocked device could still use its active session.

## Cloudflare relay

The [relay](../relay) is a Cloudflare Worker. Traffic is encrypted in transit
and the relay can read it, including terminal input and output. Use an operator
and domain you trust.

1. Install the [project dependencies](../README.md#build-from-source) in the repository root.
2. Create the gitignored file `relay/.env` with `RELAY_DOMAIN=vide.example.com`, replacing the example with your domain.
3. From `relay/`, install dependencies and set the Worker secret `RELAY_TOKENS` to a JSON array. Use a unique random token of at least 32 characters without whitespace for each group. Missing, invalid or empty configuration disables enrollment.
4. Deploy the relay. The build bundles the web UI from this checkout.

```sh
cd relay
npm install
npx wrangler secret put RELAY_TOKENS
npm run deploy
```

Replace both placeholders before entering the array at the secret prompt.

```json
["<personal-group-token>", "<work-group-token>"]
```

### Protocol compatibility

The Worker serves the web UI for approved viewers at `/i/<id>/` and checks
the host’s protocol version against the bundled UI. Bump `PROTOCOL` in
[`src/shared/protocol.ts`](../src/shared/protocol.ts) when changing an
incompatible IPC channel, message shape or terminal frame. Release Vide and
redeploy the relay together.

## Using the web client

Phones open [Vide Chat](chat.md) first. Choose a project at the top or use
**All projects** to coordinate agents across repositories. Tap **Terminals**
to switch back to the terminal view.

- On mobile, use the workspace drawer and the key bar for Escape, Tab, sticky Ctrl, arrows, Ctrl+C, and paste. Add the page to your home screen for full-screen use.
- To hide Claude Code’s input box behind the mobile composer, set `"hideClaudeInputBox": true` in [config.json](workspaces.md#configuration). This is experimental and off by default.
- Browsers reserve shortcuts such as `⌘T`, `⌘W`, and `⌘N`. Use the command palette or on-screen controls instead.
- The [desktop browser pane](browser.md) stays on the desktop. Open sites in your device’s browser.
