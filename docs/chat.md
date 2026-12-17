[← Vide](../README.md)

# Vide Chat

When no agents are running, type at the bottom of the startup page to
message **All projects**. The agent buttons and recent folders stay in the
middle until you send.

Chat opens first on phones. On desktop, select **Vide Chat** in the sidebar
or command palette, or click the speech bubble in the toolbar. Choose
**Terminals** to return to the last workspace.

Install and sign in to a recent Codex CLI on the computer running Vide.
Chat uses the CLI's app server. The first message starts Codex in the
background. Click the model name below the composer to select a model and
reasoning effort from the installed CLI. Settings apply to the next message.

## Use connected services

The coordinator uses enabled MCP servers from Codex's configuration for
the conversation's working directory. For example, with Linear connected,
ask “Which of my open Linear issues are urgent?” Existing conversations
pick up the configuration on the next message.

Open **Chat settings** below the composer to see any MCP connection
problems from the latest message in this chat. Each service appears once.
The transcript shows tool calls. The coordinator explains connection
problems when they affect your request.

Tools marked read-only by the server can run without a prompt. Vide asks
for one-time approval of writes and unmarked tools. Stricter prompt settings
still apply. Check the server, tool and arguments before approving. Only
connect trusted servers. A project chat limits Vide's workspace tools,
but an MCP service can access whatever its connected account allows.

The coordinator keeps shell access, Codex apps and plugin discovery off.
Automatic summaries run without configured MCP servers. Sign in through
Codex on the desktop if a service needs authentication.

## Find local work for an issue

Ask “Which of my open issues already have a workspace?” Vide asks the
coordinator to check the workspaces in the current chat scope when listing
external issues, tasks and pull requests. Choose **All projects** to check
across repositories. The coordinator can link to the original issue, a
workspace, its diff or a running agent from the reply.

When you approve a new workspace for an issue, the approval card shows
the source references. Vide saves the provider, task ID, title and URL
with the workspace. The links stay there when you clear chat history.
If another workspace in that project already has the same URL, the
approval card warns you before you create a duplicate.

A matching saved URL confirms the association. Branch names, workspace
names and worker assignments can suggest matches for older worktrees.
Vide leaves those suggestions unconfirmed and does not change the issue
or save a link based on a guess. Open the diff to verify the changes.

To confirm a match, ask “Link ENG-142 and PR #42 to @quick-search.”
Check the workspace, titles and URLs before approving. To remove an
association, ask “Unlink PR #42 from @quick-search.” Both actions only
change the links stored by Vide. Each workspace can hold up to eight links.
Older Codex conversations may lack the linking tool. You can use a fresh
coordinator with **Refresh chat tools** in Chat settings.

Ask “Which of my tasks have a failing check or need review?” Vide reads
the current branch, commit and working tree status locally. It shares the
origin host and repository path with the coordinator when available. Git
ahead and behind counts use the last known upstream, without fetching.
The coordinator can look up matching PRs and check issue status, reviews,
CI and merges through connected MCP services on demand. A merged PR with
a clean, idle worktree may prompt a cleanup suggestion. You decide
whether to remove the worktree.

## Choose a conversation

**All projects** has its own conversation in a scratch directory at
`~/.vide/orchestrator`. Pick a project at the top to switch to a separate
conversation in that project's root folder. A project chat's Vide tools only
show and target that project's workspaces. Use the original chat for follow-ups
to its chat workers.

Try these messages after opening a project.

- “Which agents need my input?”
- “Give me a daily summary.”
- “Summarize the changes in @quick-search.”
- “Start two Codex workers to try different ways of fixing sidebar scrolling. Compare their results when both are finished.”
- “Ask Claude in @map-layers to run the tests.”

Type `@` to select a workspace. Use **+** to attach up to four text files
or PNG, JPEG or WebP images to the coordinator, up to 3 MB total after
encoding. Text files are limited to 64,000 characters each. Check the prompt
before delegating. Workers receive the approved prompt, without attachments.

## Send a follow-up

While Vide is replying, choose **Steer now** to add context to the current
Codex turn or **Queue next** to wait for a separate reply. Cmd+Enter or
Ctrl+Enter reverses the selection for one message. Vide remembers the mode
on this device. During startup and summaries, or after you change settings,
follow-ups wait in the queue. A correction that Codex declines also waits.

The desktop holds up to ten queued messages per conversation in memory.
Approved devices can remove one or send it into the active turn with **Steer**.
Messages run in order after successful turns. A stop or error pauses the
queue. Choose **Send now** on a queued message to resume. Quitting the
desktop app discards the queue, including unsent attachments.

## Track tasks and review results

Vide shows the destination and prompt before starting a worker or sending
a follow-up. **Approve** runs the action once. **Decline** cancels that
request. Approved browsers and the desktop share these decisions.

The coordinator passes along only your request and relevant links.
The worker decides how to do and verify the work.
Opening a linked issue depends on the worker's own access to the service.

New tasks start in a fresh Git worktree based on Main's current commit.
If the project defines a [setup command](workspaces.md#project-lifecycle-scripts),
Vide asks for script approval separately and waits for setup to succeed.
You can review failed output and retry in the same worktree.
A worker's status updates where it first appears in the conversation.
Expand the row to review the latest task, reply and controls. Pending
questions and approvals appear below the latest messages. You can also
open the worker from the sidebar after its launch scrolls out of history.

New Codex and Claude Code workers start in **real terminals** by default.
Open a terminal from the sidebar or the task card to take over and answer
permission prompts. Terminal follow-ups require an idle session with
[status and recovery hooks](workspaces.md#status-and-hooks). **Stop tracking**
leaves the terminal running.

To start Codex workers in chat, select the model name below the composer,
enable **Run new Codex workers in chat**, and send your next message. This
preference is saved per coordinator chat. When upgrading from versions that
started Codex workers in chat by default, select the option again if you
want to keep that behavior. Existing workers stay in their current mode.

### Open a worker chat

Select the worker in the sidebar or choose **Open worker** in Vide Chat.
The workspace opens the worker's own tab alongside any terminals. You can
review recorded messages, expand commands and results, load earlier
activity, view the diff, answer questions, and send a follow-up directly
when the worker is idle. If history is unavailable, Vide can show the latest
saved request and reply. The worker can edit its own checkout. Review
command requests before approving. **Stop worker** interrupts its current
turn. The coordinator stays in Vide Chat.

### Switch a Codex session

For an idle built-in Codex terminal with recovery hooks, select **Chat** in
the terminal tab bar. After confirmation, Vide closes the terminal and opens
the worker conversation in that workspace. Unsent terminal input is lost.
Choose **Continue in terminal** in an idle worker's tab to resume its Codex
thread in a real terminal in the same directory.

Vide tracks tasks delegated in a single message as a group. When the group
finishes, Vide requests one extra model turn to summarize results in the
original chat. This turn cannot start or message workers through Vide.
Turn off **Summarize each group when finished** before sending to skip it.

**Run ended** means the worker finished its turn. The
coordinator checks the available evidence against your request and
distinguishes completed work from work that needs review, is blocked or
failed. An unconfirmed run means the terminal didn't provide a completion
signal. The coordinator can inspect a diff and relay test results reported
by the worker. It cannot run tests itself.

Ask for a daily summary to see decisions and reviews first, followed by
ongoing work and completed tasks. Vide uses the latest available reply per
worker and the day on the computer running Vide. Older replies may lack
timestamps. Daily summaries run on request and cover the selected chat scope.

Expand inspection results to see patch excerpts. Use **View diff** for the
workspace diff. **All changes vs base** includes committed changes since the
workspace was created when its starting commit is known.

## Inspect a worker

Ask “What did the Codex worker try in @quick-search?” or “What error is
visible in the test terminal?” The coordinator starts with short previews
and can look up details for a specific agent in the selected scope.

- **Conversation history** includes saved Codex and Claude Code messages,
  commands and recorded text results. The coordinator can page backwards.
  Terminal sessions need the recovery hook. Claude Code runs in its terminal
  and must have a saved transcript for that checkout. A running session may
  have newer output than its saved history.
- **Terminal output** includes the active screen and up to 1,000 recent
  rows from the host desktop, including Claude Code and shell tabs. Full
  screen programs may expose only the current screen. Reading sends no
  input and leaves focus and scroll position unchanged.

Automatic group summaries can consult recorded conversations for workers
in that group. They cannot read live terminal screens.

Older coordinator threads keep their original tools. Select the model name
below the composer and choose **Refresh chat tools** if offered. This starts
a new coordinator context. Previous messages stay visible, and worker cards
and their conversations remain available.

## History and access

Keep Vide running and your computer awake while using [web access](web-access.md).
Closing the phone page doesn't stop the work. Summaries appear in chat.
Quitting Vide interrupts active chat
turns and chat workers and cancels pending approvals. Check progress before
continuing an interrupted task. Terminal sessions use the usual recovery flow.

For push alerts, open **Chat settings** in the approved browser over HTTPS
and enable **Notify this device about questions and task results**. On
iPhone, first [add Vide to your Home Screen](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
and launch it there. Alerts are opt-in per device. Vide sends an event type
and chat scope ID through the browser's push service. Lock-screen messages
omit task and project names, prompts and code. Tap to open the chat. Turn
alerts off in the same menu or disable the device in **Settings → Remote access**.

Vide stores up to 150 recent messages, tracked task details and Codex
thread IDs in the app data folder under `chats/`. **New chat** clears this
conversation and its task cards in Vide. Terminal agents keep running,
but their updates stop appearing in chat. Wait for chat workers to finish
or stop them before starting a new chat. Worktrees stay on disk. Codex
manages its own conversation history separately.

Messages, attachments, requested worker history, terminal output and diff
excerpts can go to the configured Codex provider. Terminal output may include
sensitive data. Vide records a notice for each read in the local chat,
and replies can quote the material. Vide's transcript stores attachment names.
Use **All projects** only when you want the same conversation to have context
from different projects. Devices allowed to control this computer can read chats and approve
requests.
