// Messages a worker posts in another channel's thread, as Buzz's own agents
// do with `send`'s `channel` and `reply`. The worker adds a line
// `Post-To: <thread link>` to a `status` body; the plugin takes the line out
// and posts the rest in that thread as the agent, through Buzz's `send` tool.
// Threads only: a target names a message, so nothing is posted at a channel's
// top level, and Buzz itself refuses a channel the agent isn't in. An agent
// does this only when its owner turned `postElsewhere` on.

/** A thread in a channel, named by any of its messages. */
export type Target = Readonly<{ channel: string; message: string }>;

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

/** The thread a `Post-To:` value names: a `buzz://message?channel=…&id=…`
 * link, as Buzz copies for a message, or `<channel>/<message id>`. */
export function target(value: string): Target | undefined {
  const text = unquoted(value);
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

/** A thread's link, as Buzz opens it. */
export const targetLink = (to: Target) => `buzz://message?channel=${to.channel}&id=${to.message}`;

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
        ? "its Post-To line is not a Buzz message link (buzz://message?channel=…&id=…)"
        : unknown !== undefined
          ? `its Audience line must be \`everyone\` or \`agents\`, not "${unknown.slice(0, 40)}"`
          : !text
            ? "it has no text to post"
            : undefined;
  return { text, audience, ...(invalid ? { invalid } : { target: to! }) };
}
