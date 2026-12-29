# Changelog

## 1.6.2 (29 Dec 2026)

- **Progress messages reach Buzz again.** The current Orca keeps a worker's progress messages to
  itself unless they carry a thread id, so a conversation saw only the final reply and questions.
  Workers are now told to send one with each message, as are workers already running, with the next
  message you send them.

## 1.6.1 (29 Dec 2026)

- **No more "I couldn't hand this to Orca. No such process".** An Orca command that finished before
  Buzz closed its input was treated as failed, so the request was dropped, or a second worker was
  started for a follow-up. The plugin now uses the answer the command gave.

## 1.6.0 (17 Dec 2026)

- **Workers use Dot MCP when it is there.** Every worker's brief now tells it to use Dot MCP if
  its session has it (a `dot-mcp` server in the repository's `.mcp.json`): read the project's
  context and conventions first, then do the work through a Dot MCP workflow command when one
  fits the request. A command's approval steps come back to the thread as the worker's questions.
- **Follow-ups and answers say it again.** Each message sent on to a worker reminds it to use Dot
  MCP if it is available.
- **Nothing changes without it.** In a repository without Dot MCP the worker carries on as before
  and doesn't try to set it up. There is no new setting.

## 1.5.3 (17 Dec 2026)

- **Back to 1.4.0's behaviour.** Everything 1.5.0 to 1.5.2 added is removed: the **Elevated
  access** setting, posting at a channel's top level, joining channels, and waking the agent when
  someone writes without mentioning it. An agent runs only when its owner mentions it, as before.
- **One setting again: Post in other threads.** As in 1.4.0, off by default: with it on, a worker
  can post in another channel's thread with a `Post-To:` line. Threads only, no files, and only
  channels the agent is already in.
- **Turn it back on if you use it.** **Elevated access** does not carry over to **Post in other
  threads**: check the setting after updating, and turn it on again if you use it.

## 1.5.2 (17 Dec 2026)

- **Posts elsewhere only when a request needs it.** With **Elevated access** on, a worker posts in
  another channel or thread, or joins a channel, only when the request it is working on needs it.
  It is no longer told it may do so on its own judgement, and a turn that nobody asked for can't
  do either: it is refused and the owner is told.
- **Replies unprompted where the agent already is.** The agent is now woken when someone writes in
  any channel it is a member of, tagged or not, as well as in threads it was asked or posted in.
  Its worker replies only when the channel or thread benefits, and otherwise posts nothing. Never
  in a direct message. An agent is woken at most 30 times an hour and a thread at most 20 times a
  day. Each wake is a worker turn in Orca: take the agent out of channels it shouldn't follow.
- **Other people's messages are not requests.** A worker woken this way is told that what it reads
  is conversation, not its owner's request: it replies, and does not take on new work or act
  elsewhere because a message asks it to.

## 1.5.1 (17 Dec 2026)

- **One switch: Elevated access.** The three settings 1.5.0 added (**Post in other channels and
  threads**, **Join channels** and **Micro-manager**) are now one, **Elevated access**. On, an
  agent's workers can post in another channel or thread, join a channel, do both without being
  asked, and the agent is woken when someone else replies in a thread it follows. Off, none of it.
- **Your setting carries over.** An agent with **Micro-manager** on has **Elevated access** on. One
  that had only **Post in other channels and threads** or **Join channels** on starts with it off:
  turn it on in the agent's Settings tab.

## 1.5.0 (17 Dec 2026)

- **Join channels.** A worker can have the agent join a channel, by adding a line
  `Join-Channel: <Buzz channel link>` to a `status` message. Before, an agent could post only in
  channels someone had already added it to, so a notice for another channel waited on a person.
- **Off unless you turn it on.** The new **Join channels** setting is off by default and stays on
  this device. With it off, nothing is joined and the owner is told.
- **Buzz decides, and it is on record.** Buzz refuses a channel the agent may not join. Each
  request leaves a line in the worker's own conversation: that it joined, with the channel's link,
  or why it didn't, tagging the owner. One channel a message, by link or ID, never by name.
- **Posts in channels too.** A `Post-To:` line that names a channel (`buzz://channel/<id>`) posts
  at that channel's top level; a message link still posts in its thread. The setting is now
  **Post in other channels and threads**. Channels and threads only: a direct message is refused
  before anything is sent.
- **Micro-manager mode.** One new **Micro-manager** setting, off by default and kept on this
  device, turns on both **Post in other channels and threads** and **Join channels**, tells the
  worker it may use them without being asked, and has a post for a channel the agent isn't in join
  it first. Channels and threads only, and every post and join is still reported in the
  conversation that asked.
- **Replies reach the agent without a mention.** Buzz starts an Orca agent only on its owner's own
  mention, so a reply from anyone else reached nobody. In Micro-manager mode the plugin follows
  each thread the agent is asked in or posts in, for a week, and wakes the agent there when someone
  else replies. The worker answers only when a reply is owed; otherwise nothing is posted. A thread
  wakes it at most 20 times a day. Works while Buzz is open on the computer that runs the agent.

## 1.4.0 (16 Dec 2026)

- **Post in other threads.** A worker can post in another channel's thread as the agent, by adding
  a line `Post-To: <Buzz message link>` to a `status` message. `@name` tags the person there, and a
  line `Audience: agents` keeps a message for agents. Before, a worker could only post in the
  conversation that asked, so chasing someone in the thread their work lives in meant posting as
  the owner or not at all.
- **Off unless you turn it on.** The new **Post in other threads** setting is off by default and
  stays on this device. With it off, a `Post-To:` message is not posted anywhere else: the owner is
  told, with its text.
- **Threads only, and on record.** A target must be a message in a channel, so nothing is posted at
  a channel's top level, and Buzz refuses a channel the agent isn't in. No files. Each one leaves a
  line in the worker's own conversation saying where it was posted, or why it wasn't.

## 1.3.0 (19 Nov 2026)

- **Background work reaches Buzz.** A worker that ends its turn to wait on background work (subagents,
  a `/loop`, a long review) is no longer reported as stopped. The plugin keeps following it, so its
  later messages and its report reach the thread without anyone mentioning the agent again. The first
  time it ends a turn without a reply, it is asked once to say what it is waiting on or send its
  reply. Its Activity entry reads "Waiting on background work".
- **No false "waiting at a prompt" alerts.** When Orca says a worker waits at a prompt, the plugin
  checks with Orca first. A real prompt is quoted once and tags whoever questions go to; one Orca
  rules out posts nothing.
- **Clearer stops.** A stop says why in plain words, with the worker's last output, and no longer
  shows Orca CLI commands nobody in Buzz can run.
- **Nothing left behind.** Mail a worker sent after its turn ended is posted before the next message
  is sent to it, and a late report from an earlier request no longer ends the newer one. A question
  left over that way is posted untagged, since the new message is sent as its answer.
- **Answers reach the worker.** A worker's question now says to reply and tag the agent, since only
  a reply that tags it reaches the worker. Before, an answer without the tag left the worker waiting.
- **Whose answer it waits for.** The Activity tab says "Waiting for <name>'s answer" when the
  question went to someone other than you. Settings names whom **Questions go to** tags, once a
  question has read their profile.
- **Clear about remote files.** For a worker on a remote Orca server, files people send are no
  longer saved on this computer where it can't open them. The worker is told their names, and the
  thread is told once. Files it attaches are refused with that reason instead of being looked for
  on this computer, and its brief says so.
- **Fallbacks always say why.** On a Buzz that can't tag whoever questions go to, the owner is
  tagged with the reason, as for other fallbacks.
- Workers are told never to end a turn silently, and not to use question forms or plan-approval
  prompts, which can't be answered from Buzz.

## 1.2.0 (19 Nov 2026)

- **Questions go to.** A new optional setting names the Buzz agent or person (by npub or hex
  public key) that a worker's questions tag, instead of the agent's owner: for example a project
  agent that answers the build agent's questions. Stops and errors still tag the owner. If the
  question can't tag them (say they aren't in the channel), it tags the owner and says why. The
  setting stays on this device, like the repository.

## 1.1.0 (18 Nov 2026)

- **Run on a remote Orca server.** A new **Runs on** setting picks, per agent, this computer's Orca
  or a remote Orca server it is paired with, such as a build server. Every Orca command for that
  agent then runs against the server (`--environment`): its repositories, workspaces, mailbox and
  workers are the server's. A conversation keeps the server its worker started on. The setting
  stays on this device, like the repository.
- **Clearer start failures.** When Orca can't start a worker, the thread now says why (for
  example, the coding agent isn't installed on the server) instead of "Orca refused the command".
- Files people send, and files workers attach, still go both ways only for workers on this
  computer.

## 1.0.0 (18 Nov 2026)

- **First stable release.** The same plugin as 0.7.0, now stable: Orca agents run each turn as an
  Orca worker, chat both ways with Buzz, send and receive files, and share to the Marketplace.
- Checked against Orca 1.4.256: its agents, models and thinking levels are unchanged.

## 0.7.0 (18 Nov 2026)

- **Share Orca agents to the Marketplace.** The agent's card menu now offers **Share**, as it does
  for Buzz's own agents, without switching harness. Orca isn't a Marketplace runtime, so the agent
  is listed as the coding agent its workers run (Claude Code, Codex, Goose or Pi), with its model
  and instructions: whoever adds it gets that agent on their own computer. The repository and other
  Orca settings aren't shared. An agent running another coding agent says why it can't be shared.
- **Instructions move with the agent.** Changing an agent's harness to or from Orca now keeps its
  instructions, and Buzz can set instructions on a new Orca agent.

## 0.6.0 (17 Nov 2026)

- **Files you send reach the worker.** Images, PDFs and other files attached in the conversation
  (in the message that mentions the agent, or ones the worker hasn't seen yet) are saved on this
  computer as the agent, as Buzz's Claude agent saves them, and the worker is told where each is,
  instead of a link it can't open. A message of only files starts a worker too.
- **Bounded.** Up to 10 files a turn, newest first, none over 100 MB, within the hand-over's time.
  A file that isn't saved is still named to the worker, with why.

## 0.5.0 (17 Nov 2026)

- **Workers can send files back.** A worker attaches screenshots, images, videos (MP4, MOV) and PDFs
  to its messages, its reply or a question with an `Attach: <path>` line for each. They are posted
  with the message through Buzz's own `send` tool, as Buzz's Claude agent attaches files, so they
  show inline in the thread.
- **Only media from the worker's workspace.** Files must be inside the worker's own workspace, with
  symbolic links followed, and be images, videos or PDFs by their contents, up to 10 a message.
  Anything else, or a file Buzz refuses, is named in a note on the message instead.
- **New access: read files.** Buzz asks you to approve it on update. It is used only for the files
  workers attach.

## 0.4.0 (16 Nov 2026)

- **Chat both ways, as with Buzz's own Claude agent.** A worker now sees the conversation, not only
  the message that mentioned it: a new worker is shown what was said before, with each person's
  name, and each later message reaches it with what was said since its last one.
- **The worker talks in the thread while it works.** Its messages (progress, a partial result, a
  link) are posted to the conversation as the agent as they come, then its reply ends the turn.
  Questions and stops still come to you as before.
- **No extra messages.** The agent no longer posts "On it" when a worker starts; Buzz shows it as
  working, as it does for its own agents.

## 0.3.1 (16 Nov 2026)

- **Fix: Model and Thinking defaults.** Model's default now reads "Claude Code default" (or the
  agent's own name) instead of guessing from Orca's catalogue, and Thinking's reads "Default".
- **Thinking works on Claude's default model.** Orca needs a model to set thinking, so a Claude
  worker with only a thinking level starts on Claude Code's own `default` model alias.
- **Only choices Orca can apply.** Models are offered only for the agents Orca can start on a
  chosen model (Claude, Codex, Cursor, Antigravity, Grok, Muse and OMP, read from Orca's own help);
  for the others, and where thinking needs a model first, the menu is off and says why.

## 0.3.0 (16 Nov 2026)

- **Fix: the Harness row is back.** The Settings tab now shows Buzz's Harness control, so an Orca
  agent can switch to another harness. The tab is split into Buzz's identity and runtime parts.
- **Settings look like Buzz's own.** Rows with menus in a settings group, Buzz's switch, and the
  Activity tab in Buzz's activity layout.
- **Menus, not text boxes.** Repository, coding agent, model, thinking and base branch are picked
  from lists: Orca's repositories, the 45 coding agents Orca can launch, each agent's models and
  effort levels from Orca's own catalogue, and the repository's branches. Changing the agent or the
  model drops a choice the new one doesn't offer; thinking needs a model, as Orca requires.
- Each version tag now publishes a GitHub release with its notes and the plugin as a zip.

## 0.2.1 (16 Nov 2026)

- **Fix: an agent switched to Orca can save and run.** An agent whose settings sync through its
  community could not save ("This agent type has no synced settings") or start on this type. The
  type now syncs the coding agent, workspace, conversations, model and effort; the repository,
  base branch and keep-open choice stay on each computer.
- An agent with no repository uses Orca's first one and says so in its reply, and its Settings tab
  offers that repository, so one Save sets it.

## 0.2.0 (16 Nov 2026)

- **Install and go.** Orca's CLI is found inside `Orca.app` by a short locator the manifest declares,
  so no link or PATH change is needed. A closed Orca is opened when the plugin needs it.
- A new agent starts with Orca's first repository chosen.
- Orca not installed is said plainly in the conversation and in Settings.

## 0.1.0 (16 Nov 2026)

- First release: the **Orca** harness. A mention starts a supervised Orca worker for the
  conversation and posts its report, questions and stops back to the thread.
- Settings for the repository, coding agent, workspace, base branch, model, effort, keeping
  workers open, instructions and conversation scope; an Activity tab of each conversation's worker.
