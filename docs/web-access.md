[← Vide](../README.md)

# Web and mobile access

Vide connects desktops and browsers directly over encrypted WebRTC data channels.
Keep the host awake with Vide running. Both devices need an active connection
to the Cloudflare Worker for discovery, signaling and revocation. Local sessions
keep running if the Worker goes offline.

## Enroll a desktop

1. Set up the [Cloudflare relay](#cloudflare-relay) or get its HTTPS address and enrollment key from the operator.
2. In Vide, open **Settings → Remote access**, enter the relay URL and choose **Enroll**.
3. Check the address in the browser that opens. Enter the eight-character code shown in Vide and the enrollment key. Each code works once and expires after five minutes or five incorrect attempts.
4. Return to Vide. When the status reads **Connected**, other devices in the network appear in Settings. Access starts off for every device.

Use matching Worker, web and desktop builds. See [protocol compatibility](#protocol-compatibility)
before upgrading. Existing device keys and pairings remain valid.

## Connect another desktop

Enroll both computers in the same network. On the computer hosting the sessions,
open **Settings → Remote access**. Verify the other computer’s device ID against
the ID shown in its settings, then enable **Allow** for that device.
Open **Remote access** on both computers. Compare all eight digits and select
**Codes match** on each computer only if they agree. If they differ, cancel
and disable access. The **Connected · P2P** status means the session is ready.

On the other desktop, choose a terminal or chat from the workspace sidebar.
Select the computer name in the top bar to return to your own sessions.
Access is one-way. To control both computers from each other, grant access
on both. Each desktop uses its own installed interface. Accounts, processes and browser panes stay on their respective computers.
You can [share a file](#share-a-file-from-a-terminal) from a terminal.

## On a phone or another computer

1. Open the relay URL in your browser. For home screen use, add the relay home page first and launch it from there. A standalone app may have its own cookies.
2. Enter a device name and the enrollment key. Each browser profile enrolls as a viewer and shares no sessions of its own.
3. On the host, compare the ID on the phone with the device in **Settings → Remote access**. Enable **Allow** for that device.
4. Tap **Open** next to the computer on the relay home page.
5. Compare the eight digits with the code shown in desktop Settings. Select **Codes match** on both devices only if they agree.

## Share a file from a terminal

In a new Vide terminal on the host, run the following command. An agent in
that terminal can run it too.

```sh
vide share "reports/test results.pdf"
```

On an approved device, open **Terminals**, select the same terminal and
choose **Shared files**. The list shows the name, size and expiry. Choose
**View** to fetch the latest contents over the encrypted P2P connection.
Vide previews UTF-8 text (first 512 KiB), PNG, JPEG, GIF, WebP and PDFs
where the browser supports them. Choose **Download** to save a copy.

- Each offer is available to **all approved devices** that open that terminal.
  It expires after 30 minutes, when the terminal closes or when Vide quits.
  Run `vide unshare` to withdraw all offers from the current terminal.
  Copies already received stay with the recipient.
- Vide shares a file path on the host. Edits and replacements at that location
  are visible the next time someone chooses **View**. If the file changes
  during transfer, reopen it to try again.
- The host reads from disk on demand in 192 KiB chunks. The viewer assembles
  the file in the browser. The limit is 8 MiB per file and 32 active offers
  per host. Files never pass through the relay.
- Use an updated host and web app. Open a fresh terminal if the existing
  shell predates the update and cannot find `vide`.

## Direct connections

Vide uses Cloudflare STUN to discover reachable addresses. A connection attempt
times out after 15 seconds. Vide keeps retrying with increasing delays, up to
30 seconds, while the other device answers. It stops after two unanswered
retries in a row. If the other device is a previously connected desktop, the
desktop that initiated the connection then refreshes its relay session once.
It skips this step when it has other peer connections. Both devices keep their
existing pairing.

If the connection still fails, check that both devices are awake and online,
then choose **Retry**. Some mobile, corporate and guest networks block direct connections.
Try another network or put both devices on the same Wi-Fi. There is no TURN
or WebSocket fallback.

During a temporary disconnect, the desktop keeps remote drafts and their
attachments in memory. The same view reconnects when the host returns.
Revoking access or removing the device closes the view and discards its drafts.

The first verification lasts up to five minutes. Each device remembers the
other's public key and verifies it on subsequent connections. If a key changes,
remove the affected device and enroll it again. Clearing browser storage can
require a new enrollment. A browser keeps its non-exportable signing key in
IndexedDB. The desktop keeps its private key with its encrypted enrollment.

## Access and revocation

An approved device can control the host’s terminals and chats, including
running commands. Grant access only to devices you trust. Switching access off
disconnects that device from this host. Commands already started can keep running.

- To leave the network, choose **Disconnect** in desktop Settings or **Remove this device** on the relay home page.
- To remove a lost device, ask the relay administrator to open the network at `/admin`, verify the device ID and choose **Remove**. This disconnects it from every computer in that network.
- If an enrollment key leaks, revoke it and review enrolled devices. Key revocation stops new enrollments. Remove unwanted devices separately.

The desktop encrypts its own device credential with Electron’s OS-backed
[`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage).
Enrollment requires a supported key store. A viewer uses a Secure, HttpOnly,
SameSite=Strict cookie. Vide does not save the enrollment key after enrollment.
Someone controlling an unlocked device could still use its active session.

## Cloudflare relay

The [Worker](../relay) handles enrollment, membership, access changes, WebRTC
signaling and web app delivery. It sees device names, network addresses and
connection timing. Terminal input and output, workspace inventories, chats and
diffs travel directly between verified peers. The signaling connection stays
open for presence and access changes. If it drops, Vide closes the direct
channel and reconnects through signaling. Desktops check the signaling
connection every 10 seconds, after waking from sleep and when their network
addresses change. Vide authenticates each channel
by signing fresh challenges bound to both device IDs, signaling sessions and
DTLS fingerprints. Perform the first code comparison on the devices themselves.

The browser runs code served by this domain. A compromised web app could read
data on the device before encryption. Use an operator and domain you trust.
Desktop clients use bundled code. Optional web push notifications use the
browser's push service separately.

1. Install the [project dependencies](../README.md#build-from-source) in the repository root.
2. Create the gitignored file `relay/.env` with `RELAY_DOMAIN=vide.example.com`, replacing the example with your domain.
3. From `relay/`, install dependencies and deploy the Worker. This bundles the web UI from this checkout. Administration stays locked until Cloudflare Access is configured.

```sh
cd relay
npm install
npm run deploy
```

### Configure Cloudflare Access

1. In **Zero Trust → Access controls → Applications**, create one dedicated
   [self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/).
   Add two public hostname entries with the same relay domain and different paths,
   `vide.example.com/admin` and `vide.example.com/api/admin`. Leave enrollment
   and WebSocket routes outside this application.
2. Add an **Allow** policy for the specific email addresses of your administrators.
   Every user allowed by this application can manage all networks. Choose your
   identity provider or enable [email PIN sign-in](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/).
3. In **Workers & Pages → vide-relay → Settings → Variables and Secrets**,
   add two text variables and deploy the changes. Wrangler preserves these
   dashboard settings on subsequent deployments.

   | Variable | Value |
   | --- | --- |
   | `ACCESS_TEAM_DOMAIN` | Your Zero Trust team domain, such as `myteam.cloudflareaccess.com` |
   | `ACCESS_AUD` | The application's **Application Audience (AUD) Tag** from Additional settings |

4. Open `/admin` in a private window. Verify that Cloudflare prompts for sign-in,
   then check that the dashboard lists your networks. The relay home page should
   still open without an admin login.

The Worker [verifies the signed Access identity](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
for the dashboard and every admin API request. It checks the team, audience,
validity period and user identity. Changing admin access leaves device
credentials and network memberships intact.

### Manage networks

1. Open `https://vide.example.com/admin` on your own relay domain and sign in through Cloudflare Access. **Lock** clears the dashboard, as does ten minutes of inactivity. Your Cloudflare session may still let you reopen it without another login.
2. Enter a network name and select **Create network**. Devices can discover other members of their own network.
3. Enter a descriptive key name and select **Generate key**. Store the key before dismissing it. Only its hash is persisted. Give the enrollment key to anyone who should be able to join that network. Enrolling grants no control over a host.
4. To rotate a key, issue a replacement for the same network and revoke the old key. Existing devices keep their credentials and permissions even when no active enrollment keys remain.
5. Use **Delete network** to disconnect its devices and remove all keys and memberships. Confirm by typing the network name. Other networks are unaffected.

The registry uses one SQLite-backed Durable Object for network names and
enrollment key hashes. Each network has its own Durable Object for device
membership and live signaling connections. Session traffic bypasses both objects.

### Protocol compatibility

Protocol 8 includes the original settings in save requests so the host can reject
stale edits. The host resolves which checkout to use for a new agent. A worker
keeps its ID when it switches modes, so connected devices can preserve a draft
through the switch. Update the
Worker, browser assets and all desktops together. A protocol mismatch blocks
the connection. If an open tab detects a different host protocol, it stops
retrying and offers **Reload Vide**. Reloading discards unsent browser drafts.
Refresh open browser tabs after the deployment. The upgrade
keeps device keys and direct-only WebRTC transport.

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
