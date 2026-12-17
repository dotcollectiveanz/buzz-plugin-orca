import { describe, expect, it } from "vitest";
import type { AgentHandle, RelayEvent } from "./buzz";
import { AGENT } from "./fake";
import { type Follow, hourBudget, memberChannels, newMessages, newReplies, WAKES_AN_HOUR, noReply, ownPost, rootOf, threadRoot, wakeBudget, wakeText, WAKES_A_DAY } from "./follow";

const event = (id: string, pubkey: string, at: number, tags: string[][] = [], content = "hi"): RelayEvent => ({
  id,
  pubkey,
  created_at: at,
  kind: 9,
  content,
  tags,
});
const agentWith = (events: RelayEvent[]): AgentHandle => ({ ...AGENT, query: async () => events });
const FOLLOW: Follow = { agent: AGENT.key, channel: "chan", root: "root", since: 100, until: 1e15, wakes: [] };

describe("followed threads", () => {
  it("finds a message's thread root", async () => {
    expect(rootOf(event("a", "x", 1))).toBe("a");
    expect(rootOf(event("b", "x", 1, [["e", "a", "", "reply"]]))).toBe("a");
    expect(rootOf(event("c", "x", 1, [["e", "b", "", "reply"], ["e", "a", "", "root"]]))).toBe("a");
    expect(await threadRoot(agentWith([event("b", "x", 1, [["e", "a", "", "reply"]])]), "chan", "b")).toBe("a");
    expect(await threadRoot(agentWith([]), "chan", "b")).toBe("b");
  });
  it("finds the top-level post the agent just made", async () => {
    const posts = [
      event("old", AGENT.pubkey, 5, [], "1.5.0 is out."),
      event("new", AGENT.pubkey, 9, [], "1.5.0 is out. "),
      event("reply", AGENT.pubkey, 10, [["e", "x", "", "reply"]], "1.5.0 is out."),
      event("other", AGENT.pubkey, 11, [], "something else"),
    ];
    expect(await ownPost(agentWith(posts), "chan", "1.5.0 is out.", 0)).toBe("new");
    expect(await ownPost(agentWith([]), "chan", "1.5.0 is out.", 0)).toBeUndefined();
  });
  it("hears replies from others, not its own, its owner's, or what Buzz already starts it on", async () => {
    const replies = [
      event("joel", "joelpub", 120),
      event("mine", AGENT.pubkey, 121),
      event("owner", AGENT.owner, 122),
      event("sibling-mention", "sib", 123, [["auth", AGENT.owner, "", "sig"], ["p", AGENT.pubkey]]),
      event("sibling", "sib", 124, [["auth", AGENT.owner, "", "sig"]]),
      event("seen", "joelpub", 100),
      event("eric", "ericpub", 110),
    ];
    expect((await newReplies(agentWith(replies), FOLLOW)).map((item) => item.id)).toEqual(["eric", "joel", "sibling"]);
    const failing: AgentHandle = { ...AGENT, query: async () => { throw new Error("offline"); } };
    expect(await newReplies(failing, FOLLOW)).toEqual([]);
  });
  it("stops waking a thread after a day's worth", () => {
    const now = 100 * 24 * 60 * 60_000;
    const hour = 60 * 60_000;
    expect(wakeBudget({ ...FOLLOW, wakes: [now - 25 * hour, now - hour] }, now)).toEqual({ recent: [now - hour], allowed: true });
    expect(wakeBudget({ ...FOLLOW, wakes: Array.from({ length: WAKES_A_DAY }, () => now - hour) }, now).allowed).toBe(false);
  });
  it("tells the worker nobody mentioned it, and takes No-Reply as silence", () => {
    expect(wakeText(1)).toContain("Someone has written");
    expect(wakeText(3)).toContain("Others have written");
    expect(wakeText(1)).toContain("No-Reply");
    expect(noReply("No-Reply")).toBe(true);
    expect(noReply(" `no-reply`.\n")).toBe(true);
    expect(noReply("No-Reply needed, but here is a note")).toBe(false);
    expect(noReply("")).toBe(false);
  });
  it("lists the chat channels the agent is in, without DMs or ones it can't read", async () => {
    const record = (kind: number, channel: string, tags: string[][]): RelayEvent => ({ ...event(`${kind}${channel}`, "relay", 1, [["d", channel], ...tags]), kind });
    const records = [
      record(39002, "sec", [["p", AGENT.pubkey]]),
      record(39002, "dm1", [["p", AGENT.pubkey]]),
      record(39002, "flow", [["p", AGENT.pubkey]]),
      record(39002, "hidden", [["p", AGENT.pubkey]]),
      record(39002, "notmine", [["p", "someone"]]),
      record(39000, "sec", [["t", "stream"]]),
      record(39000, "dm1", [["t", "dm"]]),
      record(39000, "flow", [["t", "workflow"]]),
    ];
    const agent: AgentHandle = {
      ...AGENT,
      query: async (filters) => {
        const kinds = (filters[0] as { kinds: number[] }).kinds;
        return records.filter((item) => kinds.includes(item.kind));
      },
    };
    expect(await memberChannels(agent)).toEqual(["sec"]);
    expect(await memberChannels(agentWith([]))).toEqual([]);
  });
  it("groups new channel messages by thread, without its own or what Buzz already delivers", async () => {
    const messages = [
      event("old", "joelpub", 100, [["h", "sec"]]),
      event("q", "joelpub", 110, [["h", "sec"]]),
      event("q-reply", "ericpub", 120, [["h", "sec"], ["e", "q", "", "reply"]]),
      event("owner", AGENT.owner, 130, [["h", "sec"]]),
      event("owner-tag", AGENT.owner, 131, [["h", "sec"], ["p", AGENT.pubkey]]),
      event("sibling-tag", "sib", 132, [["h", "sec"], ["auth", AGENT.owner, "", "sig"], ["p", AGENT.pubkey]]),
      event("mine", AGENT.pubkey, 133, [["h", "sec"]]),
      event("stray", "joelpub", 134, [["h", "other"]]),
    ];
    const found = await newMessages(agentWith(messages), ["sec"], 100);
    expect(found.threads.map((thread) => [thread.root, thread.messages.map((item) => item.id)])).toEqual([
      ["q", ["q", "q-reply"]],
      ["owner", ["owner"]],
    ]);
    expect(found.latest).toBe(134);
    expect(await newMessages(agentWith(messages), [], 100)).toEqual({ threads: [], latest: 100 });
  });
  it("stops waking an agent after an hour's worth", () => {
    const now = 10 * 60 * 60_000;
    expect(hourBudget({ since: 0, wakes: [now - 61 * 60_000, now - 60_000] }, now)).toEqual({ recent: [now - 60_000], allowed: true });
    expect(hourBudget({ since: 0, wakes: Array.from({ length: WAKES_AN_HOUR }, () => now - 60_000) }, now).allowed).toBe(false);
  });
});
