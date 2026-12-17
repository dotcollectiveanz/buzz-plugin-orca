// Threads an agent follows: ones it was asked in or posted in. Buzz starts an
// agent of this type only on its owner's own mention, or one they attested,
// so a reply from anyone else reaches nobody. With `microManager` on, the
// plugin reads each followed thread as the agent and, when someone else has
// replied, wakes the agent there with Buzz's `Agents.wake`: a local wake,
// never a message. Bounded on purpose: a thread is followed for a week after
// the agent last spoke in it, and wakes the agent a set number of times a day.
import type { AgentHandle, RelayEvent } from "./buzz";

/** Chat message kinds: channel messages and DM messages. */
const CHAT = [9, 40002];
/** How long a thread is followed after the agent last spoke in it. */
export const FOLLOW_MS = 7 * 24 * 60 * 60_000;
/** Wakes one thread may give in a day: two agents answering each other stop here. */
export const WAKES_A_DAY = 20;
/** Threads followed at most, newest kept. */
export const FOLLOW_LIMIT = 100;
/** How often followed threads are read. */
export const FOLLOW_EVERY_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const READ_TIMEOUT_MS = 8_000;

export type Follow = Readonly<{
  /** The agent's key in Buzz. */
  agent: string;
  channel: string;
  /** The thread's root message. */
  root: string;
  /** The newest reply (seconds) the agent has been woken for, or the time
   * following began. */
  since: number;
  /** When following ends (ms). */
  until: number;
  /** When it woke the agent (ms), within the last day. */
  wakes: readonly number[];
}>;

export const followId = (agent: string, channel: string, root: string) => `${agent}|${channel}/${root}`;

/** The root of the thread `message` is in: itself, unless it replies. */
export function rootOf(message: RelayEvent) {
  const refs = message.tags.filter((tag) => tag[0] === "e" && tag[1]);
  return (refs.find((tag) => tag[3] === "root") ?? refs[0])?.[1] ?? message.id;
}

const timed = <T>(work: Promise<T>, fallback: T) =>
  Promise.race([
    work.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), READ_TIMEOUT_MS)),
  ]);

/** The root of the thread a message link names, read as the agent; the
 * message itself when it can't be read. */
export async function threadRoot(agent: AgentHandle, channel: string, message: string) {
  const found = await timed(agent.query([{ ids: [message], "#h": [channel], limit: 1 }]), [] as RelayEvent[]);
  const event = found.find((item) => item.id === message);
  return event ? rootOf(event) : message;
}

/** The agent's newest top-level message in `channel` saying `text`, after
 * `since` (seconds): the post it just made there, whose replies to follow. */
export async function ownPost(agent: AgentHandle, channel: string, text: string, since: number) {
  const found = await timed(
    agent.query([{ kinds: [9], authors: [agent.pubkey], "#h": [channel], since, limit: 10 }]),
    [] as RelayEvent[],
  );
  return found
    .filter((item) => item.pubkey === agent.pubkey && item.kind === 9 && !item.tags.some((tag) => tag[0] === "e"))
    .filter((item) => item.content.trim() === text.trim())
    .sort((a, b) => b.created_at - a.created_at)[0]?.id;
}

/** Replies in a followed thread the agent should hear of: after `since`, not
 * its own, and not ones Buzz already starts it on. Those are its owner's
 * messages (a mention of theirs wakes it; without one they aren't asking
 * it), and mentions by its owner's other agents. Oldest first. */
export async function newReplies(agent: AgentHandle, follow: Follow): Promise<RelayEvent[]> {
  const read = await timed(
    agent.query([{ kinds: CHAT, "#h": [follow.channel], "#e": [follow.root], since: follow.since + 1, limit: 50 }]),
    [] as RelayEvent[],
  );
  const unique = new Map(read.map((item) => [item.id, item]));
  return [...unique.values()]
    .filter(
      (item) =>
        CHAT.includes(item.kind) &&
        item.created_at > follow.since &&
        item.pubkey !== agent.pubkey &&
        item.pubkey !== agent.owner &&
        !(
          item.tags.some((tag) => tag[0] === "auth" && tag[1] === agent.owner) &&
          item.tags.some((tag) => tag[0] === "p" && tag[1] === agent.pubkey)
        ),
    )
    .sort((a, b) => a.created_at - b.created_at);
}

/** The wakes of the last day, and whether the thread may wake again. */
export function wakeBudget(follow: Follow, now: number) {
  const recent = follow.wakes.filter((at) => now - at < DAY_MS);
  return { recent, allowed: recent.length < WAKES_A_DAY };
}

/** What a wake tells the agent's worker. The replies themselves reach it as
 * the conversation's messages, with names. */
export const wakeText = (count: number) =>
  [
    `${count === 1 ? "Someone has" : "Others have"} replied in this thread, which you follow because you were asked or posted in it. Nobody mentioned you: Buzz's Orca plugin woke you. The new ${count === 1 ? "reply is" : "replies are"} in the conversation above.`,
    "Read them and act as your standing instructions say: answer a question put to you, take up work you own, chase what is owed. Reply here only when a reply is owed. When none is (thanks, a comment between other people, something already answered), end with a `worker_done` whose body is the one word `No-Reply`, and nothing is posted.",
  ].join("\n\n");

/** A `worker_done` body that posts nothing: the worker of a wake had no reply owed. */
export const noReply = (body: string) => /^[`*_\s]*no-reply[`*_\s.]*$/i.test(body);
