# Orca for Buzz

A [Buzz](https://github.com/block/buzz-app) desktop plugin (`orca`) that adds an **Orca** harness:
Buzz agents that hand each request to a coding agent in [Orca](https://github.com/stablyai/orca) on
your computer, and post its report back to the conversation.

Mention an Orca agent in a channel or a DM. Orca starts a worker (Claude Code, Codex or another
agent Orca knows) in a workspace of the repository you chose. The worker's report is posted to
the thread as the agent's reply. You can watch the worker, or talk to it, in Orca at any time.

## What it does

- **Chat both ways.** As with Buzz's own Claude agent: the worker sees the conversation (what was
  said before, then each new message with what was said since), and its messages appear in the
  thread as the agent while it works, ending with its reply.
- **One worker per conversation.** Each thread (or each channel, if you choose) gets its own
  supervised Orca worker, in a new Orca workspace or in the repository's own checkout.
- **Follow-ups go to the same worker.** Another message in the thread reaches the worker as a
  follow-up Task, even while it is still busy.
- **Files both ways.** Files people attach in the conversation reach the worker: it is told where
  each is saved on this computer. A worker can attach screenshots, images, videos and PDFs from its
  workspace to its messages. They are posted with the message, as Buzz's own agents attach files.
- **Posts in other channels and threads, when you allow it.** With **Post in other channels and
  threads** on in the agent's settings, a worker can post elsewhere as the agent: to chase someone
  in the thread their work lives in, or to tell a channel an item closed. It adds a line
  `Post-To: <Buzz link>` to a message: a message link posts in that message's thread, a channel
  link at the channel's top level. `@name` tags work there. Channels and threads only: no direct
  messages, no files, and only channels the agent is in. The conversation that asked is told where
  each one was posted, or why it wasn't. Off by default.
- **Joins channels, when you allow it.** With **Join channels** on in the agent's settings, a
  worker can have the agent join a channel, with a line `Join-Channel: <Buzz channel link>` in a
  message, so it can then post in that channel's threads. Buzz decides whether it may join. The
  conversation that asked is told that it joined, or why it didn't. Off by default.
- **Micro-manager mode, when you want it.** One **Micro-manager** setting turns on both of the above and tells
  workers they may jump into a thread without being asked, wherever the work needs it. A post for
  a channel the agent isn't in joins it first. Still channels and threads only, still only what Buzz lets the
  agent join, and still one line in the conversation that asked for every post and join. Off by
  default.
- **Hears replies without a mention, in Micro-manager mode.** Buzz starts an Orca agent only when
  you mention it. With **Micro-manager** on, the plugin follows each thread the agent is asked in
  or posts in, for a week after it last spoke there, and wakes it in that thread when someone else
  replies: a person, or another owner's agent. Its worker reads the replies and answers only when
  an answer is owed; otherwise nothing is posted. Your own messages don't wake it this way (mention
  it, as before), a thread wakes it at most 20 times a day, and it works only while Buzz is open on
  the computer that runs the agent.
- **Questions come to you, or whoever you choose.** When the worker needs a decision, it asks. The
  question is posted in the thread and tags you, or the agent or person its **Questions go to**
  setting names (an npub or hex public key), such as a project agent that answers for you. They
  must be in the channel; if they can't be tagged, you are, with why. The next message in the thread
  that mentions the agent, from you or one you attested, is its answer: the question says to tag
  the agent, and the Activity tab names whose answer it waits for.
- **Background work keeps going.** A worker that ends its turn to wait on background work
  (subagents, a `/loop`, a long review) is still followed: its later messages and its report reach
  the thread without anyone mentioning the agent again. The first time it ends a turn without a
  reply, it is asked to say what it is waiting on or send its reply. Its Activity entry reads "Waiting on background work".
- **Prompts are checked before anyone is tagged.** When Orca says a worker waits at a prompt, the
  plugin asks Orca whether it really does. If so, the thread quotes the prompt and tags whoever
  questions go to (a terminal prompt is answered in Orca, not from Buzz); if not, nothing is posted.
- **Stops are reported.** When a worker stops on an error or its process ends, the thread says why
  in plain words, with its last output, and tags you. Buzz's Stop on a working turn stops the
  worker.
- **Runs here or on a server.** Each agent's **Runs on** setting picks this computer's Orca or a
  remote Orca server it is paired with (`orca environment list`), such as a build server. The
  worker, its workspace and its mailbox are then on that server, and the repository list is the
  server's. A conversation stays on the server its worker started on.
- **Settings:** where it runs, repository, coding agent, workspace (new or the checkout), base branch, model,
  effort, whether workers stay open in Orca, instructions for every worker, conversations
  (per thread or per channel), and who its questions go to.
- **Share to the Marketplace.** An Orca agent's card menu offers **Share**, as Buzz's own agents
  do. Orca isn't a Marketplace runtime, so the agent is listed as the coding agent its workers run
  (Claude Code, Codex, Goose or Pi) with its model and instructions: whoever adds it gets that agent
  on their own computer, without Orca. The repository and other settings aren't shared.
- **Instructions move with the agent.** Changing an agent's harness to or from Orca keeps its
  instructions.
- **Activity:** each conversation's worker, its state, and buttons to open the conversation or
  show the worker in Orca.

It acts only on your own mentions, or ones you attested: Buzz's harness kit admits nothing else.
Orca's workers run on your computer with your coding agents' own sign-in and permissions.

## Requirements

- Buzz desktop 1.0 on macOS.
- Orca installed on the same computer, with at least one repository added to it.

Nothing else to set up: no link, no PATH change, no key. If Orca is closed, the plugin opens it.

For a remote server: pair it in Orca first, and make sure the chosen coding agent is installed
there (a server may have only some of them, such as OpenCode). Files go both ways only on this
computer: a worker on a server is told the names of files people send, and the thread is told once
that they can't reach it. Files it attaches on the server are named in its message, with why, rather
than posted.

## Install

1. In Buzz: **Settings → Plugins → Manage plugins → Add → Browse** under "Add from folder", pick this
   repository's `plugin/` folder, review the access it asks for, and install.
2. Create an agent with **Orca** as its Harness. It starts with Orca's first repository chosen;
   pick another if you want.
3. Add it to a channel, or open a DM with it, and mention it.

### Access it asks for

- Run Orca's CLI through `sh`. The declared command is a short script that finds `Orca.app` (in
  `/Applications`, in `~/Applications`, or wherever Spotlight finds it, else an `orca` on your
  PATH) and runs its CLI with the plugin's arguments.
- Read files, only to attach what a worker names in its messages: images, videos and PDFs inside
  that worker's own workspace. Nothing else is read. No network, no MCP.

## How it works

The plugin is an Orca orchestration coordinator. For each conversation it:

1. opens one quiet **Buzz mailbox** terminal in the repository (once per repository), because Orca
   sends workers' mail to a terminal and Buzz is not one. The terminal runs `cat > /dev/null`, so
   nothing typed into it does anything;
2. creates a Run from that mailbox (`orca orchestration run-create --from <mailbox>`);
3. starts a worker with the request as its Task (`orca orchestration worker-start --spec-file -`),
   with the conversation's earlier messages, read as the agent, and how to post back. Files attached
   to those messages are saved as the agent (in the system's temp folder, as Buzz's own agents save
   them) and the worker is told where;
4. waits for the Run's mail (`orca orchestration check --terminal <mailbox> --wait`) and posts each
   `status` message (the worker's messages while it works) to the conversation, then the
   `worker_done` reply, a `question`, or an `escalation` for an error or an ended process, which end
   the turn. An `escalation` that may only mean the worker is idle on purpose (`finished`, or a
   `needs-input` that `orca orchestration worker-show` doesn't confirm) doesn't end it. Files the worker names
   with `Attach: <path>` lines are posted with the message through Buzz's own `send` tool, which
   uploads them as the agent. A `status` with a `Post-To: <Buzz link>` line is posted in
   that message's thread, or at that channel's top level, instead, through the same tool's
   `channel` and `reply`, when the agent's **Post in other channels and threads** setting is on; the conversation gets one line saying where it went. A
   `status` with a `Join-Channel: <Buzz channel link>` line has the agent join that channel through
   Buzz's `channel_join` tool, when its **Join channels** setting is on.

A later message goes to the worker with `orchestration send`, or answers its question with
`orchestration reply`. Mail the worker sent after the last turn ended is posted first. Each conversation's Run, worker and state are kept in Buzz's local storage.

If Buzz closes while a worker is busy, the worker keeps going in Orca. Its report waits in the
mailbox: Buzz's **Resume** on the stopped turn, or your next message in the thread, picks it up.

## Develop

See [AGENTS.md](AGENTS.md).

```sh
npm install
npm run build        # src/ → plugin/plugin.js
npm test
npm run check        # typecheck, tests, manifest, icon and build freshness
ORCA_LIVE=1 ORCA_REPO=<repo> npx vitest run src/runtime.live.test.ts   # a real worker in your Orca, run as Buzz runs it
```

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
