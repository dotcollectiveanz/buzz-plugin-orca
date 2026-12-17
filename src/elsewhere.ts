// Messages a worker posts in another channel's thread, as Buzz's own agents
// do with `send`'s `channel` and `reply`. The worker adds a line
// `Post-To: <thread link>` to a `status` body; the plugin takes the line out
// and posts the rest in that thread as the agent, through Buzz's `send` tool.
// A channel link posts at that channel's top level. Channels and threads
// only: never a direct message (the runtime checks the channel isn't one),
// and Buzz itself refuses a channel the agent isn't in. An agent
// does this only when its owner turned `postElsewhere` on.
//
// A line `Join-Channel: <channel link>` asks the agent to join a channel,
// through Buzz's `channel_join` tool, when its owner turned `joinChannels` on:
// Buzz refuses a post in a channel the agent isn't in.

/** A thread in a channel, named by any of its messages, or, with no
 * `message`, the channel's top level. */
export type Target = Readonly<{ channel: string; message?: string }>;

/** Who a message is for: `agents` keeps it out of people's notifications. */
export type Audience = "everyone" | "agents";

export type PostTo = Readonly<{
  /** The message without its `Post-To:` and `Audience:` lines. */
  text: string;
  target?: Target;
  audience: Audience;
  /** Why a `Post-To:` line can't be followed. */
  invalid?: string;
}>;

const FENCE = /^\s*(```|~~~)/;
const POST_TO = /^\s*post-to:\s*(.*?)\s*$/i;
const AUDIENCE = /^\s*audience:\s*(.*?)\s*$/i;
const CHANNEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MESSAGE = /^[0-9a-f]{64}$/;

const unquoted = (value: string) => value.replace(/^(`|"|'|<)(.*)(\1|>)$/, "$2").trim();

/** Where a `Post-To:` value names: a thread, by a `buzz://message?channel=…&id=…`
 * link, as Buzz copies for a message, or `<channel>/<message id>`; or a
 * channel's top level, by a `buzz://channel/<id>` link or the channel's ID. */
export function target(value: string): Target | undefined {
  const text = unquoted(value);
  const top = (text.match(/^buzz:\/\/channel\/([^/?#]+)\/?$/i)?.[1] ?? text).toLowerCase();
  if (CHANNEL.test(top)) return { channel: top };
  let channel: string | undefined;
  let message: string | undefined;
  const link = text.match(/^buzz:\/\/message\/?\?(.+)$/i);
  if (link) {
    for (const part of link[1]!.split("&")) {
      const at = part.indexOf("=");
      const name = at < 0 ? part : part.slice(0, at);
      const given = at < 0 ? "" : part.slice(at + 1);
      if (name === "channel") channel = given;
      if (name === "id") message = given;
    }
  } else [channel, message] = text.split("/");
  channel = channel?.toLowerCase();
  message = message?.toLowerCase();
  if (!channel || !message || !CHANNEL.test(channel) || !MESSAGE.test(message)) return undefined;
  if (!link && text.split("/").length !== 2) return undefined;
  return { channel, message };
}

/** A thread's or channel's link, as Buzz opens it. */
export const targetLink = (to: Target) =>
  to.message ? `buzz://message?channel=${to.channel}&id=${to.message}` : `buzz://channel/${to.channel}`;

/** A message's `Post-To:` line and what is left without it. An `Audience:`
 * line counts only beside a `Post-To:` line; anywhere else it is text, as are
 * lines inside fenced code. */
export function splitPostTo(body: string): PostTo {
  const lines = body.split("\n");
  const found: string[] = [];
  let fenced = false;
  const outside = lines.map((line) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return false;
    }
    return !fenced;
  });
  lines.forEach((line, index) => {
    const match = outside[index] && line.match(POST_TO);
    if (match) found.push(match[1]!);
  });
  if (!found.length) return { text: body.trim(), audience: "everyone" };
  let audience: Audience = "everyone";
  let unknown: string | undefined;
  const kept = lines.filter((line, index) => {
    if (!outside[index]) return true;
    if (POST_TO.test(line)) return false;
    const match = line.match(AUDIENCE);
    if (!match) return true;
    const value = unquoted(match[1]!).toLowerCase();
    if (value === "agents" || value === "everyone") audience = value;
    else unknown = match[1]!;
    return false;
  });
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const to = found.length === 1 ? target(found[0]!) : undefined;
  const invalid =
    found.length > 1
      ? "a message takes one Post-To line"
      : !to
        ? "its Post-To line is not a Buzz message link (buzz://message?channel=…&id=…) or channel link (buzz://channel/…)"
        : unknown !== undefined
          ? `its Audience line must be \`everyone\` or \`agents\`, not "${unknown.slice(0, 40)}"`
          : !text
            ? "it has no text to post"
            : undefined;
  return { text, audience, ...(invalid ? { invalid } : { target: to! }) };
}

/** A worker's `Join-Channel:` line: the channel it asks the agent to join. */
export type Join = Readonly<{
  /** The message without its `Join-Channel:` line. */
  text: string;
  channel?: string;
  /** Why a `Join-Channel:` line can't be followed. */
  invalid?: string;
}>;

const JOIN = /^\s*join-channel:\s*(.*?)\s*$/i;

/** The channel a `Join-Channel:` value names: a `buzz://channel/<id>` link,
 * as Buzz copies for a channel, or the channel's ID. Never a name: Buzz
 * joins by ID, and a name could be another channel's. */
export function channelId(value: string) {
  const text = unquoted(value);
  const id = (text.match(/^buzz:\/\/channel\/([^/?#]+)\/?$/i)?.[1] ?? text).toLowerCase();
  return CHANNEL.test(id) ? id : undefined;
}

/** A channel's link, as Buzz opens it. */
export const channelLink = (channel: string) => `buzz://channel/${channel}`;

/** A message's `Join-Channel:` line and what is left without it. Lines
 * inside fenced code are text. One channel a message, and not beside a
 * `Post-To:` line: the agent joins first, then posts. */
export function splitJoin(body: string): Join {
  const lines = body.split("\n");
  const found: string[] = [];
  let fenced = false;
  const kept = lines.filter((line) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return true;
    }
    const match = !fenced && line.match(JOIN);
    if (match) found.push(match[1]!);
    return !match;
  });
  if (!found.length) return { text: body.trim() };
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const channel = found.length === 1 ? channelId(found[0]!) : undefined;
  const post = splitPostTo(text);
  const invalid =
    found.length > 1
      ? "a message takes one Join-Channel line"
      : !channel
        ? "its Join-Channel line is not a channel link or ID (buzz://channel/<channel id>)"
        : post.target || post.invalid
          ? "a message takes a Join-Channel line or a Post-To line, not both: join first, then post"
          : undefined;
  return { text, ...(invalid ? { invalid } : { channel: channel! }) };
}
