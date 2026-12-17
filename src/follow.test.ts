import { describe, expect, it } from "vitest";
import type { AgentHandle, RelayEvent } from "./buzz";
import { AGENT } from "./fake";
import { type Follow, newReplies, noReply, ownPost, rootOf, threadRoot, wakeBudget, wakeText, WAKES_A_DAY } from "./follow";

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
    expect(wakeText(1)).toContain("Someone has replied");
    expect(wakeText(3)).toContain("Others have replied");
    expect(wakeText(1)).toContain("No-Reply");
    expect(noReply("No-Reply")).toBe(true);
    expect(noReply(" `no-reply`.\n")).toBe(true);
    expect(noReply("No-Reply needed, but here is a note")).toBe(false);
    expect(noReply("")).toBe(false);
  });
});
