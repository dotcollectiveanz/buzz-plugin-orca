// Turns Buzz mentions into Orca workers. The plugin is the coordinator: each
// conversation (a thread, or a whole channel) gets its own Orca Run with one
// supervised worker, and the worker's mail (its report, a question, or a
// stop) is posted back to the conversation as the agent. Later mentions in the
// conversation go to the same worker as follow-ups, or answer its question.
//
// Orca's orchestration needs a terminal to receive workers' mail. Buzz is not
// an Orca terminal, so the plugin opens one quiet "Buzz mailbox" terminal per
// repository and names it with `--from` and `--terminal`.
import type {
  AgentHandle,
  Delivery,
  HarnessConversation,
  HarnessKit,
  PluginWake,
  RelayEvent,
} from "./buzz";
import {
  type Attachment,
  type Files,
  escapeMentions,
  readAttachments,
  refusedText,
  splitAttachments,
  workspaceDir,
} from "./attachments";
import { launchChoice } from "./choices";
import {
  type Follow,
  FOLLOW_LIMIT,
  FOLLOW_MS,
  followId,
  hourBudget,
  type Listening,
  memberChannels,
  newMessages,
  newReplies,
  noReply,
  ownPost,
  threadRoot,
  wakeBudget,
  wakeText,
} from "./follow";
import { type Audience, channelLink, type Join, type PostTo, splitJoin, splitPostTo, type Target, targetLink } from "./elsewhere";
import { type Conversation, contextText, names, readConversation } from "./context";
import { attachedText, saveMedia, unsavedMedia } from "./media";
import { type Message, type Orca, OrcaError, type Repo } from "./orca";
import { type Config, config, hexKey, repoSelector } from "./settings";
import {
  followUpText,
  lastOutput,
  NUDGE,
  placementArgs,
  questionText,
  REMOTE_ATTACH,
  REMOTE_FILES,
  reportText,
  SOFT_STOPS,
  stoppedText,
  taskTitle,
  waitingText,
  workerSpec,
  workspaceName,
} from "./spec";

export const RECORDS_KEY = "buzz-plugin-orca.conversations.v1";
export const MAILBOXES_KEY = "buzz-plugin-orca.mailboxes.v1";
/** Display names of the pubkeys agents' questions go to, by hex pubkey, as
 * last read: for the Settings and Activity tabs, which can't read Buzz. */
export const NAMES_KEY = "buzz-plugin-orca.names.v1";
/** Threads agents follow for replies (`src/follow.ts`). */
export const FOLLOWS_KEY = "buzz-plugin-orca.follows.v1";
/** What each agent has heard of the channels it is in (`src/follow.ts`). */
export const LISTENING_KEY = "buzz-plugin-orca.listening.v1";
/** Records kept, newest first. */
const RECORDS_LIMIT = 200;
/** How long one `check --wait` blocks before it is asked again. */
export const WAIT_MS = 10 * 60_000;
/** The mail a wait takes: a message for the conversation, or a report, a
 * question or a stop, which end the turn. */
export const WAKE = ["status", "worker_done", "question", "escalation"] as const;
/** Failed checks in a row before the conversation is told. */
const CHECK_RETRIES = 3;
/** How long a worker that ended its turn may stay silent before the plugin
 * stops following it. Background work (a `/loop`, subagents) can run for
 * hours; its later mail still reaches Buzz with the next mention. */
export const QUIET_MS = 24 * 60 * 60_000;
/** Batches of mail left from an earlier turn taken before a follow-up. */
const DRAIN_LIMIT = 10;

export type Status = "working" | "question" | "done" | "failed" | "stopped";

export type ConversationRecord = Readonly<{
  /** The agent's key in Buzz. */
  agent: string;
  /** The conversation's key: the channel, or `<channel>/<root>`. */
  key: string;
  channel: string;
  root?: string;
  where: string;
  title: string;
  /** The remote Orca server the worker runs on; absent for this computer.
   * Its handles (mailbox, Run, dispatch) belong to that server. */
  host?: string;
  repo: string;
  mailbox: string;
  run: string;
  dispatch: string;
  workspace?: string;
  terminal?: string;
  status: Status;
  /** The newest conversation message (seconds) the worker has been shown. */
  seen?: number;
  /** The worker's open question, answered by the next mention. */
  question?: string;
  /** Dispatches the conversation's worker had before `dispatch`, newest
   * first: mail from them is old news and can't end a turn. */
  older?: readonly string[];
  /** Counts the messages sent to the worker, so work begun for one turn
   * doesn't write its state into the next. */
  turn?: number;
  /** When the plugin last had mail from the worker (ms). */
  heardAt?: number;
  /** This turn the worker ended its turn without a reply at least once. */
  softStopped?: boolean;
  /** Whose answer the open question waits for, when it tagged someone
   * other than the owner: their name. */
  askedOf?: string;
  /** While `working`: the worker ended its turn to wait on background work,
   * or waits at a prompt in its terminal. */
  waiting?: "background" | "prompt";
  /** This turn the worker has posted a `status`, been sent the nudge, or
   * the conversation been told it waits at a prompt. Reset when the worker
   * is sent the next message. */
  spoke?: boolean;
  nudged?: boolean;
  alerted?: boolean;
  error?: string;
  startedAt: number;
  updatedAt: number;
}>;

type Live = {
  agent: AgentHandle;
  conversation: HarnessConversation;
  event: RelayEvent;
  /** Who a worker's question tags instead of the owner (`questionsTo`). */
  questionsTo?: string;
  /** The agent has elevated access (`elevated`): its workers may post
   * elsewhere and have it join channels, and its threads are followed. */
  elevated?: true;
  /** The turn began with the plugin's own wake, not a message: its worker
   * may end with `No-Reply`. */
  woken?: true;
};

/** What the plugin needs of Buzz's `ctx.agents` to follow threads. */
export type Followers = Readonly<{
  /** This plugin's agents that this copy of Buzz runs now. */
  list(): readonly string[];
  /** Whether the agent has `elevated` on now. */
  enabled(agent: string): boolean;
  handle(agent: string): AgentHandle | undefined;
  wake(agent: string, wake: Readonly<{ channel: string; root: string; text: string }>): void;
}>;
/** Whom a post tags: nobody, the agent's owner, or for a worker's question,
 * whoever the agent's `questionsTo` names (the owner when unset). */
type Notify = false | "owner" | "question";
type Waiter = { done: Promise<void>; abort: AbortController };

const recordId = (agent: string, key: string) => `${agent}|${key}`;
/** A turn's state, cleared when the worker is sent a new message. */
const FRESH = { waiting: undefined, spoke: undefined, nudged: undefined, alerted: undefined, softStopped: undefined } as const;
const unreachedText = (why: string) =>
  `I couldn't tag who this agent's questions go to (${why}), so I'm asking you.`;
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
/** What Buzz's `send` tool answers over MCP. */
type SendAnswer = {
  result?: { isError?: boolean; content?: { text?: string }[] };
  error?: { message?: string };
};
/** Why a `send` failed, or undefined once it posted. */
const sendFailure = (answer: SendAnswer | undefined) => {
  if (answer?.error) return answer.error.message ?? "Buzz refused the message";
  if (!answer?.result) return "Buzz gave no answer";
  if (answer.result.isError) return answer.result.content?.[0]?.text ?? "Buzz refused the message";
  return undefined;
};

/** Whether `channel` is a direct message, read as the agent from the
 * channel's own record (kind 39000, `t` = `dm`). False when the agent can't
 * see the channel: Buzz then decides. */
async function isDirect(agent: AgentHandle, channel: string) {
  const read = agent
    .query([{ kinds: [39000], "#d": [channel], limit: 1 }])
    .catch(() => [] as RelayEvent[]);
  const wait = new Promise<RelayEvent[]>((resolve) => setTimeout(() => resolve([]), 4_000));
  const found = await Promise.race([read, wait]);
  return found.some((event) => event.tags.some((tag) => tag[0] === "t" && tag[1] === "dm"));
}

const isWake = (trigger: Delivery<unknown>["trigger"]): trigger is PluginWake =>
  trigger.type === "plugin" && "plugin" in trigger && "channel" in trigger && "text" in trigger;

/** A wake as the message a turn is routed and read by, as Buzz builds one:
 * never signed or sent, in the wake's thread, at the wake's time. */
const wakeAnchor = (wake: PluginWake): RelayEvent => ({
  id: wake.id,
  pubkey: "",
  kind: 9,
  created_at: Math.floor(wake.at / 1000),
  content: wake.text,
  tags: [["h", wake.channel], ...(wake.root ? [["e", wake.root, "", "reply"]] : [])],
});

function readJson<T>(storage: Storage | undefined, key: string, fallback: T): T {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(storage: Storage | undefined, key: string, value: unknown) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // A full or blocked store only loses the record, not the turn.
  }
}

export class OrcaRuntime {
  private readonly live = new Map<string, Live>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();

  constructor(
    private readonly kit: HarnessKit,
    private readonly orca: Orca,
    private readonly storage: Storage | undefined = globalThis.localStorage,
    private readonly now: () => number = Date.now,
    /** The host's file access, for files workers attach. */
    private readonly files?: Files,
  ) {}

  // Records ---------------------------------------------------------------

  records(agent?: string): ConversationRecord[] {
    const all = Object.values(
      readJson<Record<string, ConversationRecord>>(this.storage, RECORDS_KEY, {}),
    );
    return all
      .filter((record) => !agent || record.agent === agent)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private record(id: string): ConversationRecord | undefined {
    return readJson<Record<string, ConversationRecord>>(this.storage, RECORDS_KEY, {})[id];
  }

  private save(id: string, record: ConversationRecord) {
    const all = readJson<Record<string, ConversationRecord>>(this.storage, RECORDS_KEY, {});
    all[id] = record;
    const kept = Object.entries(all)
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .slice(0, RECORDS_LIMIT);
    writeJson(this.storage, RECORDS_KEY, Object.fromEntries(kept));
    this.notify();
    return record;
  }

  private update(id: string, change: Partial<ConversationRecord>) {
    const found = this.record(id);
    if (!found) return undefined;
    const next: Record<string, unknown> = { ...found, ...change, updatedAt: this.now() };
    for (const [name, value] of Object.entries(change))
      if (value === undefined) delete next[name];
    return this.save(id, next as ConversationRecord);
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  /** Whether a conversation's worker is being followed now. */
  following(agent: string, key: string) {
    return this.waiters.has(recordId(agent, key));
  }

  /** The Orca a record's worker runs on, or the one `host` names. */
  private on(host: string | undefined) {
    return this.orca.on(host ?? "");
  }

  // Turns -----------------------------------------------------------------

  async run(delivery: Delivery<unknown>) {
    const trigger = delivery.trigger;
    // The plugin's own wake (a reply in a followed thread) is taken as a
    // message there with no author, as Buzz's harnesses take one.
    const wake = isWake(trigger) ? trigger : undefined;
    const event =
      trigger.type === "mention" && "event" in trigger
        ? trigger.event
        : wake
          ? wakeAnchor(wake)
          : undefined;
    const settings = config(delivery.config);
    const conversation = event
      ? await this.kit.conversation(delivery, settings.scope)
      : undefined;
    if (!event || !conversation) {
      delivery.ignored?.();
      return;
    }
    delivery.acknowledged?.();
    const agent = delivery.agent;
    const id = recordId(agent.key, conversation.key);
    this.live.set(id, {
      agent,
      conversation,
      event,
      ...(settings.questionsTo && { questionsTo: settings.questionsTo }),
      ...(settings.elevated && { elevated: true as const }),
      ...(wake && { woken: true as const }),
    });
    // A thread it is asked in is followed for other people's replies.
    if (settings.elevated && conversation.root && conversation.where !== "DM")
      this.followThread(agent.key, conversation.channel, conversation.root);
    const resumed = trigger.type === "mention" && "resumed" in trigger && !!trigger.resumed;
    // Handing over is one at a time per conversation; waiting for the worker
    // is not, so a follow-up reaches Orca while the worker is still busy.
    const handed = this.exclusive(id, () =>
      this.turn(id, delivery, settings, conversation, event, resumed),
    );
    // Buzz reads `{ ok: false, error }` as a failed request; the turn has
    // already told the conversation why.
    const done = handed
      .then(() => this.follow(id))
      .then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error: errorText(error) }),
      );
    delivery.workingUntil(done);
    delivery.interruptible?.(() => this.stop(id));
    await handed.catch(() => undefined);
  }

  /** Runs `work` after any earlier turn of the same conversation. */
  private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    const before = this.locks.get(id) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(work);
    const held = next.catch(() => undefined);
    this.locks.set(id, held);
    void held.then(() => {
      if (this.locks.get(id) === held) this.locks.delete(id);
    });
    return next;
  }

  private async turn(
    id: string,
    delivery: Delivery<unknown>,
    settings: Config,
    conversation: HarnessConversation,
    event: RelayEvent,
    resumed: boolean,
  ) {
    let existing = this.record(id);
    const open = existing && (existing.status === "working" || existing.status === "question");
    try {
      if (existing && resumed && open) {
        // The app closed while this turn was working: keep waiting for it.
        return;
      }
      if (existing && !this.waiters.has(id)) {
        // Mail the worker sent after the last turn ended (a report once its
        // background work finished) is posted first, so it can't end this
        // turn, and a question in it is what this message answers.
        delivery.step?.("orca", "mail");
        await this.drain(id, existing);
        existing = this.record(id);
      }
      // What was said since the worker last heard from the conversation, as
      // Buzz's own harnesses show a session the messages it hasn't seen.
      const said = await readConversation(delivery.agent, conversation, event, existing?.seen ?? 0);
      const { request, context } = await this.shown(id, delivery, said, existing ? existing.host : settings.host);
      if (existing?.status === "question" && existing.question) {
        delivery.step?.("orca", "answer");
        await this.on(existing.host).reply(
          {
            from: existing.mailbox,
            run: existing.run,
            id: existing.question,
            body: followUpText({ request, from: said.from, context }),
          },
          this.lifetime.signal,
        );
        this.update(id, { status: "working", question: undefined, askedOf: undefined, error: undefined, seen: said.latest, turn: (existing.turn ?? 0) + 1, ...FRESH });
      } else if (existing) {
        delivery.step?.("orca", "follow-up");
        try {
          const sent = await this.on(existing.host).send(
            {
              from: existing.mailbox,
              run: existing.run,
              dispatch: existing.dispatch,
              subject: `Message from ${said.from}`,
              body: followUpText({ request, from: said.from, context }),
            },
            this.lifetime.signal,
          );
          this.retarget(id, sent.dispatchId);
          this.update(id, { status: "working", error: undefined, seen: said.latest, turn: (existing.turn ?? 0) + 1, ...FRESH });
        } catch (error) {
          if (error instanceof OrcaError && error.code === "missing") throw error;
          await this.say(
            id,
            `The earlier Orca worker could not be reached (${errorText(error)}), so a new one is starting.`,
          );
          // A new worker is shown the whole conversation.
          const all = await readConversation(delivery.agent, conversation, event, 0);
          const shown = await this.shown(id, delivery, all, settings.host, true);
          await this.start(id, delivery, settings, conversation, event, shown.request, all.from, shown.context, all.latest, all.request);
        }
      } else {
        await this.start(id, delivery, settings, conversation, event, request, said.from, context, said.latest, said.request);
      }
      const record = this.record(id);
      if (record) delivery.named?.(record.title);
    } catch (error) {
      const message = errorText(error);
      this.update(id, { status: "failed", error: message });
      await this.say(id, `I couldn't hand this to Orca. ${message}`, "owner");
      throw error;
    }
  }

  /** What the worker is shown of `said`: the request and the conversation,
   * with the files they attach saved where the worker can open them. A
   * worker on a remote server can't open them: it is told their names, and
   * the conversation is told once (not again when `quiet`). */
  private async shown(id: string, delivery: Delivery<unknown>, said: Conversation, host: string | undefined, quiet = false) {
    const groups = [said.requestFiles, ...[...said.messages].reverse().map((item) => item.files)];
    const count = groups.reduce((sum, group) => sum + group.length, 0);
    if (count) delivery.step?.("orca", "files");
    if (host?.trim() && count && !quiet)
      await this.say(
        id,
        `${count === 1 ? "A file" : `${count} files`} in this conversation can't reach the worker: it runs on the remote Orca server ${host.trim()}, and ${REMOTE_FILES}. It is told ${count === 1 ? "its name" : "their names"} only.`,
      );
    const files = host?.trim() ? unsavedMedia(groups, REMOTE_FILES) : await saveMedia(delivery.agent, groups);
    return {
      request: [said.request, attachedText(said.requestFiles, files)].filter(Boolean).join("\n\n"),
      context: contextText(said.messages, files),
    };
  }

  private async start(
    id: string,
    delivery: Delivery<unknown>,
    settings: Config,
    conversation: HarnessConversation,
    event: RelayEvent,
    request: string,
    from: string,
    context: string,
    seen: number,
    /** The request's own words, for its title. */
    text: string,
  ) {
    if (!request) throw new Error("The message has no request in it.");
    const signal = this.lifetime.signal;
    const orca = this.on(settings.host);
    delivery.step?.("orca", "repository");
    // With no repository chosen (an agent switched to this type keeps none),
    // the agent uses Orca's first one and says so, rather than refusing.
    const selector = repoSelector(settings.repo);
    let repo: Repo;
    let fallback = false;
    if (selector) repo = await orca.repo(selector, signal);
    else {
      const [first] = await orca.repos(signal);
      if (!first)
        throw new Error(
          `${settings.host ? `The Orca server ${settings.host}` : "Orca"} has no repositories. Add one in Orca, then try again.`,
        );
      repo = first;
      fallback = true;
    }
    const mailbox = await this.mailbox(orca, repo, signal);
    const title = taskTitle(text || "Files from Buzz");
    const run = await orca.runCreate(mailbox, `Buzz: ${title}`, signal);
    const name = workspaceName(title, conversation.root ?? event.id);
    delivery.step?.("orca", "worker");
    const started = await orca.workerStart(
      {
        from: mailbox,
        run,
        spec: workerSpec({
          request,
          from,
          where: conversation.where,
          agentName: delivery.agent.name,
          instructions: settings.instructions,
          context,
          remote: !!orca.environment,
          elevated: settings.elevated,
        }),
        title,
        agent: settings.agent,
        placement: placementArgs(settings, repo, name),
        ...launchChoice(
          settings.agent,
          delivery.model || settings.model,
          delivery.effort || settings.effort,
        ),
        keepOpen: settings.keepOpen,
      },
      signal,
    );
    const now = this.now();
    this.save(id, {
      agent: delivery.agent.key,
      key: conversation.key,
      channel: conversation.channel,
      ...(conversation.root && { root: conversation.root }),
      where: conversation.where,
      title,
      ...(orca.environment && { host: orca.environment }),
      repo: repo.path,
      mailbox,
      run: started.runId,
      dispatch: started.dispatchId,
      ...(started.workspace && { workspace: started.workspace }),
      ...(started.terminal && { terminal: started.terminal }),
      status: "working",
      seen,
      startedAt: now,
      updatedAt: now,
    });
    // Like Buzz's own agents, it says nothing until the worker does, except
    // when it had to pick the repository itself.
    if (fallback)
      await this.say(
        id,
        `No repository is set for this agent, so this runs in ${repo.displayName || repo.path}. Choose another in its Settings.`,
      );
  }

  /** The repository's mailbox terminal on `orca`'s server, made again when it
   * has gone. A remote server's are kept as `<server>|<path>`. */
  private async mailbox(orca: Orca, repo: Repo, signal: AbortSignal) {
    const saved = readJson<Record<string, string>>(this.storage, MAILBOXES_KEY, {});
    const key = orca.environment ? `${orca.environment}|${repo.path}` : repo.path;
    const known = saved[key];
    if (known && (await orca.live(known, signal))) return known;
    const handle = await orca.mailbox(`path:${repo.path}`, signal);
    writeJson(this.storage, MAILBOXES_KEY, { ...saved, [key]: handle });
    return handle;
  }

  /** Waits for the conversation's worker to report, ask or stop, and posts
   * what it said. Resolves then, or at once when nothing is open. */
  private follow(id: string): Promise<void> {
    const found = this.waiters.get(id);
    if (found) return found.done;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, this.lifetime.signal]);
    const done = (async () => {
      let failures = 0;
      while (!signal.aborted) {
        const record = this.record(id);
        if (!record || record.status !== "working") return;
        let messages: readonly Message[];
        try {
          messages = await this.on(record.host).check(
            { terminal: record.mailbox, run: record.run, types: WAKE, timeoutMs: WAIT_MS },
            signal,
          );
          failures = 0;
        } catch (error) {
          if (signal.aborted) return;
          failures += 1;
          if (failures >= CHECK_RETRIES) {
            this.update(id, { status: "failed", error: errorText(error) });
            await this.say(
              id,
              `I lost track of the Orca worker: ${errorText(error)}. It may still be working: open it in Orca, or reply here to try again.`,
              "owner",
            );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2_000 * failures));
          continue;
        }
        // Every message of the batch is posted (a check consumes them all);
        // the loop then goes on only while the record is still working.
        for (const message of messages) await this.deliver(id, message);
        const after = this.record(id);
        if (
          !messages.length &&
          after?.status === "working" &&
          after.softStopped &&
          this.now() - (after.heardAt ?? after.updatedAt) >= QUIET_MS
        ) {
          this.update(id, { status: "stopped", waiting: undefined, error: "quiet for 24 h" });
          await this.say(
            id,
            `The Orca worker has said nothing for 24 hours since it ended its turn, so I've stopped following it. Reply here and tag @${this.agentName(id)} to send it more work.`,
          );
          return;
        }
      }
    })().finally(() => {
      if (this.waiters.get(id)?.done === done) this.waiters.delete(id);
      this.notify();
    });
    this.waiters.set(id, { done, abort });
    this.notify();
    return done;
  }

  /** Points the record at the worker's current dispatch, keeping the ones
   * it replaces. */
  private retarget(id: string, dispatch: string | undefined) {
    const record = this.record(id);
    if (!record || !dispatch || dispatch === record.dispatch) return;
    this.update(id, {
      dispatch,
      older: [record.dispatch, ...(record.older ?? []).filter((old) => old !== dispatch)].slice(0, 10),
    });
  }

  /** Posts one message of the Run's mail and updates the record. A report
   * or a question ends the turn, as does a hard stop. Mail from a dispatch
   * the worker has moved on from is posted but ends nothing. A `drained`
   * question (left from an earlier turn) is posted untagged, since the
   * message being handed over now answers it. */
  private async deliver(id: string, message: Message, drained = false) {
    const record = this.record(id);
    if (!record) return;
    const from = message.payload?.dispatchId;
    const old = !!from && from !== record.dispatch && !!record.older?.includes(from);
    if (from && !old) this.retarget(id, from);
    if (["status", "worker_done", "question", "escalation"].includes(message.type))
      this.update(id, { heardAt: this.now() });
    // Its `Attach: <path>` lines name files to post with the message.
    const { text: body, paths } = splitAttachments(message.body ?? "");
    if (message.type === "status") {
      // A message the worker posts while it works; the turn goes on.
      this.update(id, { spoke: true, waiting: undefined });
      // Its `Join-Channel: <channel link>` line has the agent join a channel.
      const join = splitJoin(body);
      const post = splitPostTo(body);
      // A turn that began with someone's message, not a request, posts only
      // in its own thread.
      if (this.live.get(id)?.woken && (join.channel || join.invalid || post.target || post.invalid)) {
        const rest = join.channel || join.invalid ? join.text : post.text;
        await this.say(
          id,
          `_Nothing was posted or joined elsewhere: this turn began with a message in this thread, not a request, and workers act elsewhere only when a request needs it._${rest ? `\n\n${rest}` : ""}`,
          "owner",
        );
        return;
      }
      if (join.channel || join.invalid) return this.join(id, join);
      // Its `Post-To: <thread link>` line sends it to another thread.
      if (post.target || post.invalid) return this.elsewhere(id, post, paths);
      const text = body || (message.subject ?? "").trim();
      if (text || paths.length) await this.say(id, text, false, paths);
      return;
    }
    if (message.type === "worker_done") {
      if (!old) this.update(id, { status: "done", waiting: undefined });
      // Woken by a reply that needed no answer: nothing is posted.
      if (this.live.get(id)?.woken && !paths.length && noReply(body)) return;
      await this.say(id, reportText(body || (message.subject ?? ""), message.payload?.outcome), false, paths);
      return;
    }
    if (message.type === "question") {
      this.update(id, { status: "question", question: message.id, askedOf: undefined, waiting: undefined });
      const asked = body || (message.subject ?? "");
      const text = questionText(asked, this.agentName(id));
      if (drained)
        await this.say(id, `**The Orca worker asked:**\n\n${asked.trim()}\n\n_Your new message is being sent to it as the answer._`, false, paths);
      else if (await this.say(id, text, "question", paths)) this.update(id, { askedOf: await this.questionsToName(id) });
      return;
    }
    if (message.type === "escalation") {
      if (old || drained) return;
      const reason = message.payload?.stopReason;
      if (reason && SOFT_STOPS.has(reason)) return this.soft(id, reason, message.body);
      this.update(id, { status: "stopped", waiting: undefined });
      await this.say(id, stoppedText(reason, message.body, this.agentName(id)), "owner");
    }
  }

  /** A stop that may only mean the worker is idle on purpose: it ended its
   * turn to wait on background work, or Orca took that wait for a prompt.
   * The turn goes on, so the worker's later mail still reaches Buzz. Says
   * nothing unless the worker is silent or really waits on a person. What it
   * learns is kept only if no newer turn has begun meanwhile. */
  private async soft(id: string, reason: string, body: string | undefined) {
    const record = this.record(id);
    if (!record) return;
    const turn = record.turn;
    const keep = (change: Partial<ConversationRecord>) => {
      if (this.record(id)?.turn === turn) this.update(id, change);
    };
    this.update(id, { softStopped: true });
    if (reason === "needs-input") {
      let wait: string | false | undefined;
      try {
        wait = await this.on(record.host).waitingOnHuman(record.dispatch, this.lifetime.signal);
      } catch {
        if (this.lifetime.signal.aborted) return;
        wait = undefined;
      }
      if (wait === false) {
        // Orca looked and found no prompt: background work, misread.
        keep({ waiting: "background" });
        return;
      }
      if (record.alerted) return keep({ waiting: "prompt" });
      keep({ waiting: "prompt", alerted: true });
      await this.say(id, waitingText(wait, body, this.agentName(id)), "question");
      return;
    }
    // `finished`: the worker ended its turn without `worker_done`. Orca
    // reports its later idle turns only once the plugin writes to it. The
    // first time in a turn it is nudged; after that, a `status` since the
    // last stop says what it waits on, and silence gets its last output.
    if (record.nudged && record.spoke) return keep({ waiting: "background", spoke: undefined });
    if (!record.nudged) {
      try {
        const sent = await this.on(record.host).send(
          {
            from: record.mailbox,
            run: record.run,
            dispatch: record.dispatch,
            subject: "Reply or say what you're waiting on",
            body: NUDGE,
          },
          this.lifetime.signal,
        );
        keep({ waiting: "background", nudged: true, spoke: undefined });
        if (this.record(id)?.turn === turn) this.retarget(id, sent.dispatchId);
        return;
      } catch {
        if (this.lifetime.signal.aborted) return;
        // Unreachable: say what it last showed instead.
      }
    }
    keep({ waiting: "background", nudged: true, spoke: undefined });
    const last = lastOutput(body);
    if (last) await this.say(id, last);
  }

  /** Posts mail left in the Run from an earlier turn, without waiting. A
   * stop in it is old news: only its dispatch is kept. */
  private async drain(id: string, record: ConversationRecord) {
    const orca = this.on(record.host);
    for (let batch = 0; batch < DRAIN_LIMIT; batch++) {
      let messages: readonly Message[];
      try {
        messages = await orca.check({ terminal: record.mailbox, run: record.run }, this.lifetime.signal);
      } catch {
        return;
      }
      if (!messages.length) return;
      for (const message of messages) await this.deliver(id, message, true);
    }
  }

  private agentName(id: string) {
    return this.live.get(id)?.agent.name ?? "this agent";
  }

  /** The display name of whom the agent's questions go to, read as the
   * agent and kept for the tabs; "them" when it can't be read. */
  private async questionsToName(id: string) {
    const live = this.live.get(id);
    const hex = live?.questionsTo && hexKey(live.questionsTo);
    if (!live || !hex) return "them";
    const found = (await names(live.agent, [hex]).catch(() => new Map<string, string>())).get(hex);
    if (!found) return this.knownName(hex) ?? "them";
    writeJson(this.storage, NAMES_KEY, { ...readJson<Record<string, string>>(this.storage, NAMES_KEY, {}), [hex]: found });
    this.notify();
    return found;
  }

  /** The last name read for a pubkey (hex or npub), if any. */
  knownName(key: string) {
    const hex = hexKey(key);
    return hex ? readJson<Record<string, string>>(this.storage, NAMES_KEY, {})[hex] : undefined;
  }

  /** The owner's Stop: stops the worker and the wait. */
  private async stop(id: string) {
    const record = this.record(id);
    this.waiters.get(id)?.abort.abort();
    if (!record) return;
    try {
      await this.on(record.host).stop(record.dispatch, this.lifetime.signal);
      this.update(id, { status: "stopped" });
      await this.say(id, "Stopped the Orca worker.");
    } catch (error) {
      this.update(id, { status: "stopped", error: errorText(error) });
      await this.say(id, `Stopped following the Orca worker, but Orca did not confirm it stopped: ${errorText(error)}`, "owner");
    }
  }

  /** Shows a conversation's worker in Orca. */
  async show(record: ConversationRecord) {
    if (record.workspace) await this.on(record.host).activate(record.workspace);
  }

  /** Posts `text` as the agent, with the files at `paths` attached. A
   * question for someone other than the owner goes through `send`, which can
   * tag them; if it can't, the owner is tagged instead, and told why.
   * Resolves true when it tagged whoever questions go to. */
  private async say(id: string, text: string, notify: Notify = false, paths: readonly string[] = []) {
    const live = this.live.get(id);
    if (!live) return false;
    const wanted = notify === "question" ? live.questionsTo : undefined;
    const to = wanted && this.kit.tools ? wanted : undefined;
    let note = wanted && !to ? unreachedText("this version of Buzz can't tag them") : "";
    let attached: Attachment[] = [];
    if (paths.length) {
      const record = this.record(id);
      const read = record?.host
        ? { attached: [], refused: paths.map((path) => ({ path, reason: REMOTE_ATTACH })) }
        : this.files && this.kit.tools && record
          ? await readAttachments(this.files, workspaceDir(record.workspace, record.repo), paths)
          : { attached: [], refused: paths.map((path) => ({ path, reason: "this version of Buzz can't attach files" })) };
      note = [refusedText(read.refused), note].filter(Boolean).join("\n\n");
      attached = [...read.attached];
      if (attached.length || to) {
        const failed = await this.send(live, [text, note].filter(Boolean).join("\n\n"), attached, to ?? (notify ? live.agent.owner : undefined));
        if (!failed) return !!to;
        note = [
          refusedText([...read.refused, ...attached.map(({ path }) => ({ path, reason: failed }))]),
          to && unreachedText(failed),
        ].filter(Boolean).join("\n\n");
      }
    } else if (to && text) {
      const failed = await this.send(live, text, [], to);
      if (!failed) return true;
      note = unreachedText(failed);
    }
    const posted = [text, note].filter(Boolean).join("\n\n");
    if (!posted) return false;
    await this.kit
      .reply(live.agent, live.conversation, posted, notify ? { notifyOwner: true } : undefined)
      .catch(() => undefined);
    return false;
  }

  /** Posts a worker's `Post-To:` message in the thread it names, as the
   * agent, and tells the worker's own conversation where it went, so every
   * post made elsewhere is on record there. Nothing is posted elsewhere
   * unless the agent's owner turned `elevated` on, and never with
   * files. A refusal tags the owner with why. */
  private async elsewhere(id: string, post: PostTo, paths: readonly string[]) {
    const live = this.live.get(id);
    if (!live) return;
    const sentAt = Math.floor(this.now() / 1000) - 5;
    let why = post.invalid
      ? post.invalid
      : !live.elevated
        ? "this agent doesn't have elevated access (its Settings tab, \"Elevated access\")"
        : !this.kit.tools
          ? "this version of Buzz can't post in other channels or threads"
          : (await isDirect(live.agent, post.target!.channel))
            ? "that is a direct message: workers post only in channels and their threads"
            : await this.sendTo(live, post.text, post.target!, post.audience);
    // An agent Buzz refused joins the thread's channel and
    // tries once more: the refusal is most often a channel it isn't in.
    let joined = false;
    if (why && live.elevated && post.target && this.kit.tools && !why.startsWith("that is a direct message")) {
      joined = !(await this.joinChannel(live, post.target.channel)).why;
      if (joined) why = await this.sendTo(live, post.text, post.target, post.audience);
    }
    if (why) {
      await this.say(id, `_A message for another channel or thread wasn't posted: ${why}._\n\n${post.text}`.trim(), "owner");
      return;
    }
    const dropped = paths.length ? " Its files weren't attached: a post in another channel or thread takes text only." : "";
    const first = joined ? `Joined [its channel](${channelLink(post.target!.channel)}) and posted` : "Posted";
    void this.followPost(live.agent, post.target!, post.text, sentAt);
    const where = post.target!.message ? "another thread" : "another channel";
    await this.say(id, `_${first} in [${where}](${targetLink(post.target!)}).${dropped}_`);
  }

  // Followed threads --------------------------------------------------------

  follows(): Follow[] {
    return Object.values(readJson<Record<string, Follow>>(this.storage, FOLLOWS_KEY, {}));
  }

  private saveFollows(all: Record<string, Follow>) {
    const kept = Object.entries(all)
      .sort(([, a], [, b]) => b.until - a.until)
      .slice(0, FOLLOW_LIMIT);
    writeJson(this.storage, FOLLOWS_KEY, Object.fromEntries(kept));
  }

  /** Follows a thread for a week from now; one already followed keeps the
   * replies it has been woken for. */
  private followThread(agent: string, channel: string, root: string) {
    const all = readJson<Record<string, Follow>>(this.storage, FOLLOWS_KEY, {});
    const id = followId(agent, channel, root);
    const now = this.now();
    all[id] = {
      agent,
      channel,
      root,
      since: all[id]?.since ?? Math.floor(now / 1000),
      until: now + FOLLOW_MS,
      wakes: all[id]?.wakes ?? [],
    };
    this.saveFollows(all);
  }

  /** Follows the thread a `Post-To:` message went to: the thread its link
   * names, or the one its top-level post begins. */
  private async followPost(agent: AgentHandle, to: Target, text: string, sentAt: number) {
    const root = to.message
      ? await threadRoot(agent, to.channel, to.message)
      : await ownPost(agent, to.channel, text, sentAt);
    if (root) this.followThread(agent.key, to.channel, root);
  }

  /** Reads each followed thread as its agent and wakes the agent there when
   * someone else has replied. Only for agents with `elevated` on that
   * this copy of Buzz runs; an ended follow is dropped. One at a time. */
  async checkFollows(agents: Followers) {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const agent of agents.list()) {
        if (this.lifetime.signal.aborted) return;
        await this.checkChannels(agents, agent).catch(() => undefined);
      }
      for (const follow of this.follows()) {
        if (this.lifetime.signal.aborted) return;
        const id = followId(follow.agent, follow.channel, follow.root);
        const now = this.now();
        if (follow.until <= now) {
          this.changeFollow(id, undefined);
          continue;
        }
        if (!agents.enabled(follow.agent)) continue;
        const handle = agents.handle(follow.agent);
        if (!handle) continue;
        const replies = await newReplies(handle, follow);
        if (!replies.length) continue;
        const since = Math.max(...replies.map((reply) => reply.created_at));
        const { recent, allowed } = wakeBudget(follow, now);
        // Past the day's wakes the replies are passed over, not kept for later.
        if (!allowed) {
          this.changeFollow(id, { since, wakes: recent });
          continue;
        }
        try {
          agents.wake(follow.agent, { channel: follow.channel, root: follow.root, text: wakeText(replies.length) });
          this.changeFollow(id, { since, wakes: [...recent, now] });
        } catch {
          // Buzz isn't running the agent, or its queue is full: next time.
        }
      }
    } finally {
      this.checking = false;
    }
  }
  private checking = false;

  /** Reads the channels `agent` is a member of and wakes it in each thread
   * where someone has written since it last looked. Listening begins when
   * first read: nothing older wakes it. Past the hour's wakes, or a thread's
   * day's, messages are passed over, not kept for later. */
  private async checkChannels(agents: Followers, agent: string) {
    if (!agents.enabled(agent)) return;
    const handle = agents.handle(agent);
    if (!handle) return;
    const all = readJson<Record<string, Listening>>(this.storage, LISTENING_KEY, {});
    const heard = all[agent];
    const now = this.now();
    const keep = (next: Listening) => {
      const latest = readJson<Record<string, Listening>>(this.storage, LISTENING_KEY, {});
      latest[agent] = next;
      writeJson(this.storage, LISTENING_KEY, latest);
    };
    if (!heard) return keep({ since: Math.floor(now / 1000), wakes: [] });
    const channels = await memberChannels(handle);
    const { threads, latest } = await newMessages(handle, channels, heard.since);
    let { recent } = hourBudget(heard, now);
    for (const thread of threads) {
      this.followThread(agent, thread.channel, thread.root);
      const id = followId(agent, thread.channel, thread.root);
      const follow = this.follows().find((item) => followId(item.agent, item.channel, item.root) === id);
      if (!follow) continue;
      const since = Math.max(follow.since, ...thread.messages.map((message) => message.created_at));
      const day = wakeBudget(follow, now);
      if (!day.allowed || !hourBudget({ since: heard.since, wakes: recent }, now).allowed) {
        this.changeFollow(id, { since, wakes: day.recent });
        continue;
      }
      try {
        agents.wake(agent, { channel: thread.channel, root: thread.root, text: wakeText(thread.messages.length) });
        recent = [...recent, now];
        this.changeFollow(id, { since, wakes: [...day.recent, now] });
      } catch {
        // Buzz isn't running the agent, or its queue is full: these are passed over.
        this.changeFollow(id, { since });
      }
    }
    keep({ since: latest, wakes: recent });
  }

  private changeFollow(id: string, change: Partial<Follow> | undefined) {
    const all = readJson<Record<string, Follow>>(this.storage, FOLLOWS_KEY, {});
    if (!all[id]) return;
    if (change) all[id] = { ...all[id], ...change };
    else delete all[id];
    this.saveFollows(all);
  }

  /** Has the agent join the channel a worker's `Join-Channel:` line names,
   * and tells the worker's own conversation whether it did, so every join is
   * on record there. Only when the agent's owner turned `elevated` on.
   * Whatever else the message said is posted here with that line. A refusal,
   * or a join Buzz doesn't show yet, tags the owner with why. */
  private async join(id: string, join: Join) {
    const live = this.live.get(id);
    if (!live) return;
    const rest = join.text ? `\n\n${join.text}` : "";
    const answer = join.invalid
      ? { why: join.invalid }
      : !live.elevated
        ? { why: "this agent doesn't have elevated access (its Settings tab, \"Elevated access\")" }
        : !this.kit.tools
          ? { why: "this version of Buzz can't add an agent to a channel" }
          : await this.joinChannel(live, join.channel!);
    if (answer.why) {
      const named = join.channel ? ` [the channel](${channelLink(join.channel)})` : " a channel";
      await this.say(id, `_I didn't join${named}: ${answer.why}._${rest}`, "owner");
      return;
    }
    await this.say(id, `_Joined [a channel](${channelLink(join.channel!)})._${rest}`);
  }

  /** Joins `channel` as the agent through Buzz's `channel_join` tool, which
   * answers `joined <id>` once the channel lists the agent. Resolves with
   * why it didn't, or with nothing once joined. */
  private async joinChannel(live: Live, channel: string): Promise<{ why?: string }> {
    const handler = this.kit.tools!(live.agent, live.conversation);
    try {
      const answer = (await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "channel_join", arguments: { channel } },
      })) as SendAnswer;
      const failed = sendFailure(answer);
      if (failed) return { why: failed };
      const said = answer.result?.content?.[0]?.text?.trim() ?? "";
      return /^joined\b/i.test(said) ? {} : { why: said.replace(/\.$/, "") || "Buzz didn't say it joined" };
    } catch (error) {
      return { why: errorText(error) };
    }
  }

  /** Posts `text` in `to`'s thread through Buzz's `send` tool, which takes a
   * `channel` and the message to `reply` under. The text is sent as written,
   * so `send` resolves its `@name` tags, and refuses one it can't. Resolves
   * with why it failed, or undefined once posted. */
  private async sendTo(live: Live, text: string, to: Target, audience: Audience) {
    const handler = this.kit.tools!(live.agent, live.conversation);
    try {
      const answer = (await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "send", arguments: { text, channel: to.channel, ...(to.message && { reply: to.message }), audience } },
      })) as SendAnswer;
      return sendFailure(answer);
    } catch (error) {
      return errorText(error);
    }
  }

  /** Posts a message with files through Buzz's own `send` tool, as Buzz's
   * Claude agent does: it uploads each file as the agent and attaches it,
   * and tags `mention`. Resolves with why it failed, or undefined once posted. */
  private async send(live: Live, text: string, attached: readonly Attachment[], mention: string | undefined) {
    // `send` reads each file by the path it is given; its last part is the
    // name the message shows.
    const files = new Map(attached.map((file, index) => [`${index}/${file.name}`, file.data]));
    const handler = this.kit.tools!(live.agent, live.conversation, {
      read: async (path) => {
        const data = files.get(path);
        if (!data) throw new Error(`Not an attachment: ${path}`);
        return data;
      },
    });
    const { conversation, event } = live;
    try {
      const answer = (await handler({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "send",
          arguments: {
            ...(text && { text: escapeMentions(text) }),
            ...(files.size && { files: [...files.keys()] }),
            audience: "everyone",
            // Where `kit.reply` posts: in the mention's thread, unless the
            // conversation is the thread, which `send` replies in already,
            // or stays at the top level.
            ...(!conversation.topLevel && !conversation.root && { reply: event.id }),
            ...(mention && { mentions: [mention] }),
          },
        },
      })) as SendAnswer;
      return sendFailure(answer);
    } catch (error) {
      return errorText(error);
    }
  }

  dispose() {
    this.lifetime.abort();
    for (const waiter of this.waiters.values()) waiter.abort.abort();
    this.waiters.clear();
    this.listeners.clear();
  }
}
