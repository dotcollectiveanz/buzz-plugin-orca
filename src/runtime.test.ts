import { describe, expect, it } from "vitest";
import { beforeEach } from "vitest";
import type { RelayEvent } from "./buzz";
import { AGENT, type Answer, attached, chat, fakeFiles, fakeKit, fakeMedia, fakeOrca, memoryStorage, mention, PNG, profile, relay, TEXT, THREAD } from "./fake";
import { Orca } from "./orca";
import { MAILBOXES_KEY, OrcaRuntime, QUIET_MS } from "./runtime";

const REPO = { id: "repo-1", path: "/code/shop", displayName: "shop" };
const CONFIG = { repo: "shop", agent: "claude" };

/** Orca with one repo, a mailbox, and mail given by `mail` per waiting
 * check; a check that doesn't wait takes `queued`, else finds none. */
function orcaWith(
  mail: Answer[],
  extra: (args: string[]) => Answer | undefined = () => undefined,
  queued: Answer[] = [],
) {
  return fakeOrca((args) => {
    const found = extra(args);
    if (found) return found;
    const [a, b] = args;
    if (a === "repo" && b === "show") return { result: { repo: REPO } };
    if (a === "repo" && b === "list") return { result: { repos: [REPO] } };
    if (a === "terminal" && b === "create") return { result: { terminal: { handle: "term_mail" } } };
    if (a === "terminal" && b === "show") return { result: { terminal: { status: "running" } } };
    if (b === "run-create") return { result: { runId: "run_1" } };
    if (b === "worker-start")
      return {
        result: {
          dispatchId: "ctx_1",
          taskId: "task_1",
          runId: "run_1",
          terminal: "term_worker",
          workspace: "repo-1::/code/shop-wt",
        },
      };
    if (b === "check" && !args.includes("--wait")) return queued.shift() ?? { result: { messages: [] } };
    if (b === "check") return mail.shift() ?? { wait: true };
    if (b === "send" || b === "reply" || b === "worker-stop") return { result: {} };
    return { error: { code: "unknown", message: args.join(" ") } };
  });
}

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

describe("OrcaRuntime", () => {
  beforeEach(() => {
    relay.events = [];
    relay.queries = [];
  });

  it("shows a new worker the conversation so far, with names, like Buzz's own agents", async () => {
    relay.events = [
      profile("ownerpub", "Oscar"),
      profile("annpub", "Ann"),
      chat(THREAD.root!, "annpub", 900, "The checkout button is broken on mobile"),
      chat("own", "agentpub", 950, "an earlier reply of the agent's own"),
      chat("later", "annpub", 2_000, "sent after the mention"),
    ];
    const { spawn, calls } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }]);
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("nostr:npub1x can you fix this?", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).toContain("Oscar asked the Buzz agent");
    expect(spec).toContain("Ann (");
    expect(spec).toContain("The checkout button is broken on mobile");
    expect(spec).toContain("The request from Oscar:\n\ncan you fix this?");
    expect(spec).not.toContain("an earlier reply of the agent's own");
    expect(spec).not.toContain("sent after the mention");
    expect(spec).toContain("orca orchestration send --type status");
    expect(relay.queries[0]).toContainEqual(expect.objectContaining({ "#e": [THREAD.root] }));
    expect(runtime.records()[0]?.seen).toBe(1_000);
  });

  it("sends a follow-up only what was said since the worker last heard", async () => {
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "m1", type: "worker_done", body: "Done." }] } },
      { result: { messages: [{ id: "m2", type: "worker_done", body: "Again." }] } },
    ]);
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    relay.events = [chat("old", "annpub", 500, "old news")];
    const first = mention("first ask", CONFIG, { id: "a".repeat(64), at: 1_000 });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    relay.events.push(chat("between", "annpub", 1_500, "a note in between"));
    const second = mention("second ask", CONFIG, { id: "b".repeat(64), at: 2_000 });
    await runtime.run(second.delivery);
    await Promise.all(second.working);
    const body = flag(calls.find((call) => call.args[1] === "send")!.args, "--body");
    expect(body).toContain("a note in between");
    expect(body).not.toContain("old news");
    expect(body).toContain("New message from the owner:\n\nsecond ask");
    expect(runtime.records()[0]?.seen).toBe(2_000);
  });

  it("posts the worker's messages as it works, then its reply", async () => {
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", subject: "Looking", body: "Found the bug in cart.liquid." }] } },
      { result: { messages: [{ id: "h", type: "heartbeat" }, { id: "s2", type: "status", subject: "Tests running" }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "Fixed and tested." }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("fix the cart", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(posted.map((post) => post.text)).toEqual([
      "Found the bug in cart.liquid.",
      "Tests running",
      "Fixed and tested.",
    ]);
    expect(runtime.records()[0]?.status).toBe("done");
  });

  it("posts a Post-To message in the thread it names, as written, and says so here", async () => {
    const link = `buzz://message?channel=34163854-64d0-4319-8b93-2aba8d831673&id=${"a".repeat(64)}`;
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", subject: "Chase", body: `Post-To: ${link}\nAudience: agents\n@eric can you review #76?` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "Chased." }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("chase Eric", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(sent.map((item) => item.args)).toEqual([
      { text: "@eric can you review #76?", channel: "34163854-64d0-4319-8b93-2aba8d831673", reply: "a".repeat(64), audience: "agents" },
    ]);
    expect(posted.map((post) => post.text)).toEqual([`_Posted in [another thread](${link})._`, "Chased."]);
    expect(posted[0]?.notifyOwner).toBe(false);
    expect(calls.find((call) => call.args[1] === "worker-start")!.input).toContain("Post-To: <link>");
  });

  it("posts nothing elsewhere unless the owner turned it on, and tells them", async () => {
    const link = `buzz://message?channel=34163854-64d0-4319-8b93-2aba8d831673&id=${"a".repeat(64)}`;
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\nhello there` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("chase Eric", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(sent).toEqual([]);
    expect(posted[0]?.text).toContain("wasn't posted: this agent doesn't have elevated access");
    expect(posted[0]?.text).toContain("hello there");
    expect(posted[0]?.text).not.toContain("Post-To:");
    expect(posted[0]?.notifyOwner).toBe(true);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).not.toContain("Post-To");
    expect(spec).toContain("Your messages go only to this conversation.");
  });

  it("joins the channel a Join-Channel line names, and says so here", async () => {
    const channel = "7ee63eeb-c706-4941-a343-301288d23c3b";
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Join-Channel: buzz://channel/${channel}\nJoining to post the notice.` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "Joined." }] } },
    ]);
    const { kit, posted, sent, joined } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("join #buzz", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(joined).toEqual([channel]);
    expect(sent).toEqual([]);
    expect(posted.map((post) => post.text)).toEqual([`_Joined [a channel](buzz://channel/${channel})._\n\nJoining to post the notice.`, "Joined."]);
    expect(posted[0]?.notifyOwner).toBe(false);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).toContain("Join-Channel: <link>");
    expect(spec).toContain("Post-To: <link>");
  });

  it("joins nothing unless the owner turned it on, and tells them", async () => {
    const channel = "7ee63eeb-c706-4941-a343-301288d23c3b";
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Join-Channel: ${channel}` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
    ]);
    const { kit, posted, joined } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("join #buzz", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(joined).toEqual([]);
    expect(posted[0]?.text).toContain("I didn't join [the channel]");
    expect(posted[0]?.text).toContain("this agent doesn't have elevated access");
    expect(posted[0]?.text).not.toContain("Join-Channel:");
    expect(posted[0]?.notifyOwner).toBe(true);
    expect(calls.find((call) => call.args[1] === "worker-start")!.input).not.toContain("Join-Channel");
  });

  it("tells the owner why when Buzz refuses a join, doesn't show it yet, or the line is wrong", async () => {
    const channel = "7ee63eeb-c706-4941-a343-301288d23c3b";
    const run = async (body: string, options: Parameters<typeof fakeKit>[1]) => {
      const { spawn } = orcaWith([
        { result: { messages: [{ id: "s1", type: "status", body }] } },
        { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
      ]);
      const { kit, posted, joined } = fakeKit(THREAD, options);
      const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
      const { delivery, working } = mention("join #buzz", { ...CONFIG, elevated: true });
      await runtime.run(delivery);
      await Promise.all(working);
      expect(joined).toEqual([]);
      expect(posted[0]?.notifyOwner).toBe(true);
      return posted[0]?.text;
    };
    expect(await run(`Join-Channel: ${channel}`, { refuse: "That channel is private." })).toContain("I didn't join [the channel]");
    expect(await run(`Join-Channel: ${channel}`, { refuse: "That channel is private." })).toContain("That channel is private.");
    expect(await run(`Join-Channel: ${channel}`, { joinAnswer: "The community accepted join but does not show it yet." })).toContain("does not show it yet._");
    expect(await run("Join-Channel: #buzz\nhello", {})).toContain("I didn't join a channel: its Join-Channel line is not a channel link or ID");
    expect(await run(`Join-Channel: ${channel}`, { tools: false })).toContain("this version of Buzz can't add an agent to a channel");
  });

  it("follows the thread it is asked in and wakes the agent when someone else replies", async () => {
    const { spawn } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "On it." }] } }]);
    const { kit } = fakeKit(THREAD);
    let now = 2_000_000;
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage(), () => now);
    const { delivery, working } = mention("chase Joel", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(runtime.follows()).toMatchObject([{ agent: delivery.agent.key, channel: THREAD.channel, root: THREAD.root, since: 2_000, wakes: [] }]);
    const woken: unknown[] = [];
    let enabled = true;
    const agents = {
      list: () => [] as string[],
      enabled: () => enabled,
      handle: () => delivery.agent,
      wake: (agent: string, wake: object) => void woken.push({ agent, ...wake }),
    };
    relay.events = [chat("mine", delivery.agent.pubkey, 2_010, "On it."), chat("owner", "ownerpub", 2_020, "thanks")];
    await runtime.checkFollows(agents);
    expect(woken).toEqual([]);
    relay.events.push(chat("joel", "joelpub", 2_030, "Done, released at 3pm."));
    enabled = false;
    await runtime.checkFollows(agents);
    expect(woken).toEqual([]);
    enabled = true;
    now += 60_000;
    await runtime.checkFollows(agents);
    expect(woken).toMatchObject([{ agent: delivery.agent.key, channel: THREAD.channel, root: THREAD.root }]);
    expect((woken[0] as { text: string }).text).toContain("Someone has written");
    expect(runtime.follows()[0]).toMatchObject({ since: 2_030, wakes: [now] });
    await runtime.checkFollows(agents);
    expect(woken).toHaveLength(1);
    now += 8 * 24 * 60 * 60_000;
    await runtime.checkFollows(agents);
    expect(runtime.follows()).toEqual([]);
  });

  it("listens in the channels the agent is in and wakes it per thread, never for a direct message", async () => {
    const { kit } = fakeKit(THREAD);
    let now = 5_000_000;
    const runtime = new OrcaRuntime(kit, new Orca(orcaWith([]).spawn), memoryStorage(), () => now);
    const woken: { channel: string; root: string; text: string }[] = [];
    let enabled = true;
    const agents = {
      list: () => [AGENT.key],
      enabled: () => enabled,
      handle: () => AGENT,
      wake: (_agent: string, wake: { channel: string; root: string; text: string }) => void woken.push(wake),
    };
    const said = (id: string, pubkey: string, at: number, channel: string, tags: string[][] = []): RelayEvent => ({
      id, pubkey, created_at: at, kind: 9, content: id, tags: [["h", channel], ...tags],
    });
    const record = (kind: number, channel: string, tags: string[][]): RelayEvent => ({
      id: `${kind}${channel}`, pubkey: "relay", created_at: 1, kind, content: "", tags: [["d", channel], ...tags],
    });
    relay.events = [
      record(39002, "sec", [["p", AGENT.pubkey]]),
      record(39002, "dm1", [["p", AGENT.pubkey]]),
      record(39000, "sec", [["t", "stream"]]),
      record(39000, "dm1", [["t", "dm"]]),
      said("before", "joelpub", 4_990, "sec"),
    ];
    // The first read only starts listening: nothing older wakes it.
    await runtime.checkFollows(agents);
    expect(woken).toEqual([]);
    relay.events.push(
      said("q1", "joelpub", 5_010, "sec"),
      said("q1-reply", "ericpub", 5_020, "sec", [["e", "q1", "", "reply"]]),
      said("owner-chat", AGENT.owner, 5_030, "sec"),
      said("owner-tag", AGENT.owner, 5_031, "sec", [["p", AGENT.pubkey]]),
      said("mine", AGENT.pubkey, 5_032, "sec"),
      said("secret", "joelpub", 5_033, "dm1"),
      said("elsewhere", "joelpub", 5_034, "other"),
    );
    enabled = false;
    await runtime.checkFollows(agents);
    expect(woken).toEqual([]);
    enabled = true;
    now += 60_000;
    await runtime.checkFollows(agents);
    expect(woken.map((wake) => [wake.channel, wake.root])).toEqual([["sec", "q1"], ["sec", "owner-chat"]]);
    expect(woken[0]?.text).toContain("Others have written");
    expect(woken[1]?.text).toContain("Someone has written");
    await runtime.checkFollows(agents);
    expect(woken).toHaveLength(2);
  });

  it("a woken turn posts only in its own thread", async () => {
    const link = `buzz://message?channel=7ee63eeb-c706-4941-a343-301288d23c3b&id=${"a".repeat(64)}`;
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\nJoel says it shipped.` }, { id: "s2", type: "status", body: "Join-Channel: 7ee63eeb-c706-4941-a343-301288d23c3b" }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "No-Reply" }] } },
    ]);
    const { kit, posted, sent, joined } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("unused", { ...CONFIG, elevated: true });
    await runtime.run({
      ...delivery,
      trigger: { type: "plugin", plugin: "orca", channel: THREAD.channel, root: THREAD.root!, text: "Someone has written in this thread.", id: "w".repeat(64), at: 1_000_000 },
    });
    await Promise.all(working);
    expect(sent).toEqual([]);
    expect(joined).toEqual([]);
    expect(posted).toHaveLength(2);
    expect(posted[0]?.text).toContain("Nothing was posted or joined elsewhere");
    expect(posted[0]?.text).toContain("Joel says it shipped.");
    expect(posted[0]?.notifyOwner).toBe(true);
    expect(posted[1]?.text).toContain("Nothing was posted or joined elsewhere");
  });

  it("follows nothing without elevated access", async () => {
    const { spawn } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }]);
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("chase Joel", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(runtime.follows()).toEqual([]);
  });

  it("takes the plugin's wake as a turn, shows the worker the replies, and posts nothing for No-Reply", async () => {
    const run = async (body: string) => {
      const { spawn, calls } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body }] } }]);
      const { kit, posted } = fakeKit(THREAD);
      const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
      relay.events = [chat("joel", "joelpub", 990, "Done, released at 3pm.")];
      const { delivery, working } = mention("unused", { ...CONFIG, elevated: true });
      await runtime.run({
        ...delivery,
        trigger: { type: "plugin", plugin: "orca", channel: THREAD.channel, root: THREAD.root!, text: "Someone has replied in this thread.", id: "w".repeat(64), at: 1_000_000 },
      });
      await Promise.all(working);
      return { posted, spec: calls.find((call) => call.args[1] === "worker-start")!.input, status: runtime.records()[0]?.status };
    };
    const quiet = await run("No-Reply");
    expect(quiet.posted).toEqual([]);
    expect(quiet.status).toBe("done");
    expect(quiet.spec).toContain("Someone has replied in this thread.");
    expect(quiet.spec).toContain("Done, released at 3pm.");
    expect(quiet.spec).toContain("Buzz's Orca plugin (not a person)");
    const answered = await run("Thanks Joel, closing #74.");
    expect(answered.posted.map((post) => post.text)).toEqual(["Thanks Joel, closing #74."]);
  });

  it("posts at a channel's top level for a channel link, and never in a direct message", async () => {
    const channel = "7ee63eeb-c706-4941-a343-301288d23c3b";
    const run = async (dm: boolean) => {
      const { spawn } = orcaWith([
        { result: { messages: [{ id: "s1", type: "status", body: `Post-To: buzz://channel/${channel}\n1.5.0 is out.` }] } },
        { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
      ]);
      relay.events = dm ? [{ id: "c", pubkey: "x", created_at: 1, kind: 39000, content: "", tags: [["d", channel], ["t", "dm"]] }] : [];
      const { kit, posted, sent, joined } = fakeKit(THREAD, { membersOnly: dm });
      const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
      const { delivery, working } = mention("tell #buzz", { ...CONFIG, elevated: true });
      await runtime.run(delivery);
      await Promise.all(working);
      relay.events = [];
      return { posted, sent, joined };
    };
    const open = await run(false);
    expect(open.sent.map((item) => item.args)).toEqual([{ text: "1.5.0 is out.", channel, audience: "everyone" }]);
    expect(open.posted[0]?.text).toBe(`_Posted in [another channel](buzz://channel/${channel})._`);
    const direct = await run(true);
    expect(direct.sent).toEqual([]);
    expect(direct.joined).toEqual([]);
    expect(direct.posted[0]?.text).toContain("wasn't posted: that is a direct message");
    expect(direct.posted[0]?.notifyOwner).toBe(true);
  });

  it("joins the thread's channel when Buzz refuses the post, then posts", async () => {
    const channel = "7ee63eeb-c706-4941-a343-301288d23c3b";
    const link = `buzz://message?channel=${channel}&id=${"a".repeat(64)}`;
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\n1.5.0 is out.` }, { id: "s2", type: "status", body: `Post-To: ${link}\nSecond.` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "Told them." }] } },
    ]);
    const { kit, posted, sent, joined } = fakeKit(THREAD, { membersOnly: true });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("tell #buzz", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(joined).toEqual([channel]);
    expect(sent.map((item) => item.args.text)).toEqual(["1.5.0 is out.", "Second."]);
    expect(posted.map((post) => post.text)).toEqual([
      `_Joined [its channel](buzz://channel/${channel}) and posted in [another thread](${link})._`,
      `_Posted in [another thread](${link})._`,
      "Told them.",
    ]);
    expect(posted[0]?.notifyOwner).toBe(false);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).toContain("Post-To: <link>");
    expect(spec).toContain("Join-Channel: <link>");
    expect(spec).toContain("only when the request in this conversation needs it");
  });

  it("still tells the owner when the channel can't be joined", async () => {
    const link = `buzz://message?channel=7ee63eeb-c706-4941-a343-301288d23c3b&id=${"a".repeat(64)}`;
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\nhello` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD, { refuse: "That channel is private." });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("tell #buzz", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(sent).toEqual([]);
    expect(posted[0]?.text).toContain("wasn't posted: That channel is private.");
    expect(posted[0]?.notifyOwner).toBe(true);
  });

  it("without elevated access, a refused post joins nothing", async () => {
    const link = `buzz://message?channel=7ee63eeb-c706-4941-a343-301288d23c3b&id=${"a".repeat(64)}`;
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\nhello` }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
    ]);
    const { kit, posted, sent, joined } = fakeKit(THREAD, { membersOnly: true });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("tell #buzz", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(joined).toEqual([]);
    expect(sent).toEqual([]);
    expect(posted[0]?.text).toContain("this agent doesn't have elevated access");
    expect(calls.find((call) => call.args[1] === "worker-start")!.input).not.toContain("only when the request in this conversation needs it");
  });

  it("tells the owner why when Buzz refuses a Post-To message, or its line is wrong", async () => {
    const link = `buzz://message?channel=34163854-64d0-4319-8b93-2aba8d831673&id=${"a".repeat(64)}`;
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "s1", type: "status", body: `Post-To: ${link}\nhello` }, { id: "s2", type: "status", body: "Post-To: #security\nhello again" }] } },
      { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD, { refuse: "You are not a member of that channel." });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("chase Eric", { ...CONFIG, elevated: true });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(sent).toEqual([]);
    expect(posted[0]?.text).toContain("wasn't posted: You are not a member of that channel.");
    expect(posted[0]?.notifyOwner).toBe(true);
    expect(posted[1]?.text).toContain("not a Buzz message link");
    expect(posted[1]?.text).toContain("hello again");
  });

  it("still starts when the conversation can't be read", async () => {
    const { spawn, calls } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }]);
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("go", CONFIG);
    await runtime.run({ ...delivery, agent: { ...delivery.agent, query: async () => { throw new Error("offline"); } } });
    await Promise.all(working);
    expect(calls.some((call) => call.args[1] === "worker-start")).toBe(true);
  });

  it("starts a worker for a new thread and posts its report", async () => {
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "m1", type: "worker_done", body: "Fixed the header.", payload: { outcome: "succeeded", dispatchId: "ctx_1" } }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD);
    const storage = memoryStorage();
    const runtime = new OrcaRuntime(kit, new Orca(spawn), storage);
    const { delivery, working } = mention("nostr:npub1abc fix the header please", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);

    const start = calls.find((call) => call.args[1] === "worker-start");
    expect(start).toBeDefined();
    expect(flag(start!.args, "--from")).toBe("term_mail");
    expect(flag(start!.args, "--run")).toBe("run_1");
    expect(flag(start!.args, "--agent")).toBe("claude");
    expect(flag(start!.args, "--worktree")).toBe("new-top-level");
    expect(flag(start!.args, "--repo")).toBe("id:repo-1");
    expect(flag(start!.args, "--name")).toBe("buzz-fix-the-header-please-abcdef");
    expect(start!.args).toContain("--keep-open");
    expect(start!.args.at(-1)).toBe("--json");
    expect(start!.input).toContain("fix the header please");
    expect(start!.input).not.toContain("nostr:");
    const check = calls.find((call) => call.args[1] === "check");
    expect(flag(check!.args, "--terminal")).toBe("term_mail");
    expect(flag(check!.args, "--types")).toBe("status,worker_done,question,escalation");
    expect(start!.env?.ORCA_TERMINAL_HANDLE).toBeNull();

    // Like Buzz's own agents, it posts nothing of its own: only the reply.
    expect(posted.map((post) => post.text)).toEqual(["Fixed the header."]);
    expect(JSON.parse(storage.getItem(MAILBOXES_KEY) ?? "{}")).toEqual({ "/code/shop": "term_mail" });
    expect(runtime.records()[0]).toMatchObject({ status: "done", run: "run_1", dispatch: "ctx_1" });
  });

  it("runs a remote agent's worker, mailbox and follow-ups on its Orca server", async () => {
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "m1", type: "worker_done", body: "Done." }] } },
      { result: { messages: [{ id: "m2", type: "worker_done", body: "Also done." }] } },
    ]);
    const { kit } = fakeKit(THREAD);
    const storage = memoryStorage();
    const runtime = new OrcaRuntime(kit, new Orca(spawn), storage);
    const remote = { ...CONFIG, host: "GCP build-loop" };
    const first = mention("build the header", remote);
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    // A later change of host doesn't move the conversation's worker.
    const second = mention("now the footer", CONFIG);
    await runtime.run(second.delivery);
    await Promise.all(second.working);

    for (const call of calls) expect(flag(call.args, "--environment")).toBe("GCP build-loop");
    expect(calls.map((call) => call.args[1])).toEqual(
      expect.arrayContaining(["show", "create", "run-create", "worker-start", "check", "send"]),
    );
    expect(JSON.parse(storage.getItem(MAILBOXES_KEY) ?? "{}")).toEqual({ "GCP build-loop|/code/shop": "term_mail" });
    expect(runtime.records()[0]).toMatchObject({ host: "GCP build-loop", status: "done" });
  });

  it("sends a later mention to the same worker as a follow-up", async () => {
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "m1", type: "worker_done", body: "Done." }] } },
      { result: { messages: [{ id: "m2", type: "worker_done", body: "Also done." }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("make the button blue", CONFIG);
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    const second = mention("now make it green", CONFIG);
    await runtime.run(second.delivery);
    await Promise.all(second.working);

    expect(calls.filter((call) => call.args[1] === "worker-start")).toHaveLength(1);
    const send = calls.find((call) => call.args[1] === "send");
    expect(flag(send!.args, "--to")).toBe("dispatch:ctx_1");
    expect(flag(send!.args, "--body")).toContain("New message from the owner:\n\nnow make it green");
    // The mailbox is reused while its terminal is live.
    expect(calls.filter((call) => call.args[0] === "terminal" && call.args[1] === "create")).toHaveLength(1);
    expect(posted.at(-1)?.text).toBe("Also done.");
  });

  it("tags whoever questions go to, and the owner for a stop", async () => {
    const to = "b".repeat(64);
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("ship it", { ...CONFIG, questionsTo: to });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    expect(sent.at(-1)?.args).toMatchObject({ mentions: [to] });
    expect(sent.at(-1)?.args.text).toContain("Which branch?");
    expect(sent.at(-1)?.args).not.toHaveProperty("files");
    expect(posted.some((post) => post.text.includes("Which branch?"))).toBe(false);
  });

  it("tags the owner when the question can't tag whoever it goes to", async () => {
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD, { refuse: "not a member" });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("ship it", { ...CONFIG, questionsTo: "c".repeat(64) });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    expect(posted.at(-1)).toMatchObject({ notifyOwner: true });
    expect(posted.at(-1)?.text).toContain("Which branch?");
    expect(posted.at(-1)?.text).toContain("not a member");
  });

  it("still tags the owner when a worker stops, whoever questions go to", async () => {
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "e1", type: "escalation", body: "Stuck.", payload: { stopReason: "errored" } }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("ship it", { ...CONFIG, questionsTo: "d".repeat(64) });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    expect(sent).toHaveLength(0);
    expect(posted.at(-1)).toMatchObject({ notifyOwner: true });
  });

  it("posts a worker's question and sends the next mention as its answer", async () => {
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } },
      { result: { messages: [{ id: "m2", type: "worker_done", body: "Shipped on main." }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("ship it", CONFIG);
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    expect(posted.at(-1)).toMatchObject({ notifyOwner: true });
    expect(posted.at(-1)?.text).toContain("Which branch?");
    expect(runtime.records()[0]).toMatchObject({ status: "question", question: "q1" });

    const answer = mention("main", CONFIG);
    await runtime.run(answer.delivery);
    await Promise.all(answer.working);
    const reply = calls.find((call) => call.args[1] === "reply");
    expect(flag(reply!.args, "--id")).toBe("q1");
    expect(flag(reply!.args, "--body")).toContain("main");
    expect(posted.at(-1)?.text).toBe("Shipped on main.");
  });

  it("tells the owner when the worker stops without reporting", async () => {
    const { spawn } = orcaWith([
      { result: { messages: [{ id: "x1", type: "escalation", body: "", payload: { stopReason: "context limit" } }] } },
    ]);
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("refactor everything", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(posted.at(-1)?.text).toContain("stopped without reporting");
    expect(posted.at(-1)?.text).toContain("context limit");
    expect(runtime.records()[0]?.status).toBe("stopped");
  });

  it("ignores mentions the harness kit does not admit", async () => {
    const { spawn, calls } = orcaWith([]);
    const { kit, posted } = fakeKit(undefined);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    let ignored = false;
    const { delivery } = mention("delete the repo", CONFIG);
    await runtime.run({ ...delivery, ignored: () => { ignored = true; } });
    expect(ignored).toBe(true);
    expect(calls).toHaveLength(0);
    expect(posted).toHaveLength(0);
  });

  it("uses Orca's first repository when none is set, and says so", async () => {
    const { spawn, calls } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }]);
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("do a thing", { agent: "claude" });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(calls.some((call) => call.args[0] === "repo" && call.args[1] === "show")).toBe(false);
    expect(flag(calls.find((call) => call.args[1] === "worker-start")!.args, "--repo")).toBe("id:repo-1");
    expect(posted[0]?.text).toContain("No repository is set for this agent, so this runs in shop");
  });

  it("says when Orca has no repositories", async () => {
    const { spawn } = orcaWith([], (args) =>
      args[0] === "repo" && args[1] === "list" ? { result: { repos: [] } } : undefined,
    );
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("do a thing", { agent: "claude" });
    await runtime.run(delivery);
    await expect(working[0]).resolves.toMatchObject({ ok: false });
    expect(posted[0]).toMatchObject({ notifyOwner: true });
    expect(posted[0]?.text).toContain("Orca has no repositories");
  });

  it("uses the repository's checkout when placement is main", async () => {
    const { spawn, calls } = orcaWith([{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }]);
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("check the build", { ...CONFIG, placement: "main", keepOpen: false });
    await runtime.run(delivery);
    await Promise.all(working);
    const start = calls.find((call) => call.args[1] === "worker-start");
    expect(flag(start!.args, "--worktree")).toBe("path:/code/shop");
    expect(start!.args).not.toContain("--keep-open");
    expect(start!.args).not.toContain("new-top-level");
  });

  it("makes a new mailbox when the saved one has gone", async () => {
    const storage = memoryStorage();
    storage.setItem(MAILBOXES_KEY, JSON.stringify({ "/code/shop": "term_old" }));
    const { spawn, calls } = orcaWith(
      [{ result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } }],
      (args) =>
        args[0] === "terminal" && args[1] === "show"
          ? { error: { code: "terminal_not_found", message: "gone" } }
          : undefined,
    );
    const { kit } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), storage);
    const { delivery, working } = mention("hello", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(calls.some((call) => call.args[0] === "terminal" && call.args[1] === "create")).toBe(true);
    expect(JSON.parse(storage.getItem(MAILBOXES_KEY) ?? "{}")["/code/shop"]).toBe("term_mail");
  });

  it("stops the worker on the owner's Stop", async () => {
    const { spawn, calls } = orcaWith([]); // the check waits until killed
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    let stop: (() => Promise<void>) | undefined;
    const { delivery, working } = mention("long job", CONFIG);
    await runtime.run({ ...delivery, interruptible: (fn) => { stop = fn; } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtime.following(delivery.agent.key, THREAD.key)).toBe(true);
    await stop?.();
    await Promise.all(working);
    expect(calls.some((call) => call.args[1] === "worker-stop" && flag(call.args, "--dispatch") === "ctx_1")).toBe(true);
    expect(posted.at(-1)?.text).toBe("Stopped the Orca worker.");
    expect(runtime.records()[0]?.status).toBe("stopped");
  });
});

describe("background work and prompts", () => {
  beforeEach(() => {
    relay.events = [];
    relay.queries = [];
  });

  const mail = (...messages: object[]): Answer => ({ result: { messages } });
  const stop = (reason: string, body = "") => ({ id: `x-${reason}`, type: "escalation", body, payload: { stopReason: reason } });
  const FINISHED_BODY = [
    "Worker term_w ended its turn without sending worker_done for task task_1.",
    "The Dispatch is still open. Answer it with your Orca CLI's `orchestration send --to dispatch:ctx_1 --subject \"<topic>\" --body \"<guidance>\"`, retry it, or stop the worker.",
    "If it is idle on purpose, leave it: its later idle turns are not reported until you write to it.",
    "Last output:",
    "Waiting on the release review.",
    "Full output: orchestration worker-read --dispatch ctx_1",
  ].join("\n");

  async function turn(answers: Answer[], show: Answer = { result: {} }, config: object = CONFIG) {
    const { spawn, calls } = orcaWith(answers, (args) => (args[1] === "worker-show" ? show : undefined));
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("review and merge", config);
    await runtime.run(delivery);
    await Promise.all(working);
    return { calls, posted, sent, runtime };
  }

  it("keeps following a worker that ends its turn, nudges it once, and posts its later report", async () => {
    const { calls, posted, runtime } = await turn([
      mail(stop("finished", FINISHED_BODY)),
      mail({ id: "s", type: "status", body: "Waiting on the release review." }),
      mail(stop("finished", FINISHED_BODY)),
      mail({ id: "d", type: "worker_done", body: "Review clean, merged #405." }),
    ]);
    const sends = calls.filter((call) => call.args[1] === "send");
    expect(sends).toHaveLength(1);
    expect(flag(sends[0]!.args, "--to")).toBe("dispatch:ctx_1");
    expect(flag(sends[0]!.args, "--body")).toContain("send a `status` saying what you are waiting on");
    expect(posted.map((post) => post.text)).toEqual(["Waiting on the release review.", "Review clean, merged #405."]);
    expect(posted.some((post) => post.notifyOwner)).toBe(false);
    expect(runtime.records()[0]?.status).toBe("done");
  });

  it("nudges once even after an early status, then stays quiet while the worker says what it waits on", async () => {
    const { calls, posted } = await turn([
      mail({ id: "s1", type: "status", body: "On it." }, stop("finished", FINISHED_BODY)),
      mail({ id: "s2", type: "status", body: "Running 11 subagents." }, stop("finished", FINISHED_BODY)),
      mail({ id: "d", type: "worker_done", body: "All 11 done." }),
    ]);
    expect(calls.filter((call) => call.args[1] === "send")).toHaveLength(1);
    expect(posted.map((post) => post.text)).toEqual(["On it.", "Running 11 subagents.", "All 11 done."]);
  });

  it("posts every message of a batch, and a report from an older dispatch ends nothing", async () => {
    const { spawn } = orcaWith(
      [
        mail({ id: "d1", type: "worker_done", body: "First done.", payload: { dispatchId: "ctx_1" } }, { id: "s0", type: "status", body: "Also, one note." }),
        mail({ id: "d1b", type: "worker_done", body: "Late report for the first.", payload: { dispatchId: "ctx_1" } }),
        mail({ id: "d2", type: "worker_done", body: "Second done.", payload: { dispatchId: "ctx_2" } }),
      ],
      (args) => (args[1] === "send" ? { result: { dispatchId: "ctx_2", delivery: "started_fresh" } } : undefined),
    );
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("first", CONFIG, { id: "a".repeat(64), at: 1_000 });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    const second = mention("second", CONFIG, { id: "b".repeat(64), at: 2_000 });
    await runtime.run(second.delivery);
    await Promise.all(second.working);
    expect(posted.map((post) => post.text)).toEqual(["First done.", "Also, one note.", "Late report for the first.", "Second done."]);
    expect(runtime.records()[0]).toMatchObject({ status: "done", dispatch: "ctx_2", older: ["ctx_1"] });
  });

  it("keeps the day's cut-off after the worker posts a status", async () => {
    let clock = 0;
    let checks = 0;
    const { spawn } = orcaWith(
      [mail(stop("finished")), mail({ id: "s", type: "status", body: "Still waiting on CI." }), mail()],
      (args) => {
        if (args[1] === "check" && ++checks === 3) clock += QUIET_MS;
        return undefined;
      },
    );
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage(), () => clock);
    const { delivery, working } = mention("watch CI", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(posted.at(-1)?.text).toContain("said nothing for 24 hours");
    expect(runtime.records()[0]?.status).toBe("stopped");
  });

  it("posts the last output, untagged, when a nudged worker ends its turn silently again", async () => {
    const { calls, posted, runtime } = await turn([
      mail(stop("finished", FINISHED_BODY)),
      mail(stop("finished", FINISHED_BODY)),
      mail({ id: "d", type: "worker_done", body: "Done." }),
    ]);
    expect(calls.filter((call) => call.args[1] === "send")).toHaveLength(1);
    expect(posted.map((post) => post.text)).toEqual(["Waiting on the release review.", "Done."]);
    expect(posted.some((post) => /orchestration|Orca CLI|worker-read/.test(post.text))).toBe(false);
    expect(runtime.records()[0]?.status).toBe("done");
  });

  it("stays quiet on a needs-input stop when Orca finds no prompt", async () => {
    const { calls, posted, sent } = await turn([
      mail(stop("needs-input", "Worker term_w is stopped at a prompt that needs a person.")),
      mail({ id: "d", type: "worker_done", body: "Shipped." }),
    ], { result: { observation: { status: "live", agentWait: null } } });
    const show = calls.find((call) => call.args[1] === "worker-show")!.args;
    expect(flag(show, "--dispatch")).toBe("ctx_1");
    expect(show).toContain("--full");
    expect(sent).toHaveLength(0);
    expect(posted.map((post) => post.text)).toEqual(["Shipped."]);
  });

  it("marks a worker waiting on background work while it's followed", async () => {
    const { spawn } = orcaWith([mail(stop("needs-input"))], (args) =>
      args[1] === "worker-show" ? { result: { observation: { agentWait: null } } } : undefined,
    );
    const runtime = new OrcaRuntime(fakeKit(THREAD).kit, new Orca(spawn), memoryStorage());
    const { delivery } = mention("loop over the backlog", CONFIG);
    await runtime.run(delivery);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runtime.following(delivery.agent.key, THREAD.key)).toBe(true);
    expect(runtime.records()[0]).toMatchObject({ status: "working", waiting: "background" });
    runtime.dispose();
  });

  it("tags whoever questions go to, once, when the worker really waits at a prompt", async () => {
    const to = "b".repeat(64);
    const body = "Worker term_w is stopped at a prompt that needs a person.\nLast output:\nAllow edits to .env? (y/n)\nFull output: orchestration worker-read --dispatch ctx_1";
    const { sent, posted, runtime } = await turn(
      [
        mail(stop("needs-input", body)),
        mail(stop("needs-input", body)),
        mail({ id: "d", type: "worker_done", body: "Done after approval." }),
      ],
      { result: { observation: { agentWait: { reason: "permission-request", source: "hook" } } } },
      { ...CONFIG, questionsTo: to },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args).toMatchObject({ mentions: [to] });
    expect(sent[0]!.args.text).toContain("waiting at a prompt in its terminal");
    expect(sent[0]!.args.text).toContain("> Allow edits to .env? (y/n)");
    expect(sent[0]!.args.text).not.toContain("worker-read");
    expect(posted.map((post) => post.text)).toEqual(["Done after approval."]);
    expect(runtime.records()[0]?.status).toBe("done");
  });

  it("says a prompt is unconfirmed when Orca couldn't look", async () => {
    const { posted } = await turn(
      [mail(stop("needs-input")), mail({ id: "d", type: "worker_done", body: "ok" })],
      { result: { observation: { status: "live" } } },
    );
    expect(posted[0]).toMatchObject({ notifyOwner: true });
    expect(posted[0]?.text).toContain("may be waiting at a prompt");
    expect(posted.at(-1)?.text).toBe("ok");
  });

  it("names the stop in plain words, without Orca's CLI instructions", async () => {
    const { posted } = await turn([mail(stop("errored", FINISHED_BODY.replace("ended its turn", "ended its turn on an error")))]);
    const text = posted.at(-1)?.text ?? "";
    expect(text).toContain("stopped without reporting**: it hit an error.");
    expect(text).toContain("> Waiting on the release review.");
    expect(text).toContain("tag @Orca Agent");
    expect(text).not.toMatch(/orchestration|Orca CLI|Dispatch is still open/);
  });

  it("posts a question left from an earlier turn untagged, and answers it with the new message", async () => {
    const { spawn, calls } = orcaWith(
      [mail({ id: "d1", type: "worker_done", body: "First done." }), mail({ id: "d2", type: "worker_done", body: "Second done." })],
      undefined,
      [mail({ id: "q9", type: "question", body: "Also: staging or prod?" })],
    );
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("first", { ...CONFIG, questionsTo: "b".repeat(64) }, { id: "a".repeat(64), at: 1_000 });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    const second = mention("staging", CONFIG, { id: "b".repeat(64), at: 2_000 });
    await runtime.run(second.delivery);
    await Promise.all(second.working);
    expect(sent).toHaveLength(0);
    expect(posted[1]).toMatchObject({ notifyOwner: false });
    expect(posted[1]?.text).toContain("Your new message is being sent to it as the answer.");
    expect(flag(calls.find((call) => call.args[1] === "reply")!.args, "--id")).toBe("q9");
  });

  it("posts mail left from an earlier turn before sending a follow-up", async () => {
    const { spawn, calls } = orcaWith(
      [mail({ id: "m1", type: "escalation", payload: { stopReason: "exited" } }), mail({ id: "m3", type: "worker_done", body: "Second done." })],
      undefined,
      [mail({ id: "m2", type: "worker_done", body: "Late report from the first turn." }), mail(stop("finished"))],
    );
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const first = mention("first", CONFIG, { id: "a".repeat(64), at: 1_000 });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    const second = mention("second", CONFIG, { id: "b".repeat(64), at: 2_000 });
    await runtime.run(second.delivery);
    await Promise.all(second.working);
    const order = calls.map((call) => `${call.args[1]}${call.args.includes("--wait") ? ":wait" : ""}`);
    expect(order.indexOf("check")).toBeLessThan(order.indexOf("send"));
    expect(posted.map((post) => post.text).slice(1)).toEqual(["Late report from the first turn.", "Second done."]);
  });

  it("stops following a worker that stays silent for a day after ending its turn", async () => {
    let clock = 0;
    let checks = 0;
    const { spawn } = orcaWith(
      [mail({ id: "s", type: "status", body: "Waiting on CI." }, stop("finished")), mail()],
      (args) => {
        if (args[1] === "check" && ++checks === 2) clock += QUIET_MS;
        return undefined;
      },
    );
    const { kit, posted } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage(), () => clock);
    const { delivery, working } = mention("watch CI", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    expect(posted.at(-1)?.text).toContain("said nothing for 24 hours");
    expect(posted.at(-1)?.notifyOwner).toBe(false);
    expect(runtime.records()[0]?.status).toBe("stopped");
  });

  it("tells the worker never to end a turn silently or use question forms", async () => {
    const { calls } = await turn([mail({ id: "d", type: "worker_done", body: "ok" })]);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).toContain("Never end a turn silently");
    expect(spec).toContain("AskUserQuestion");
  });
});

describe("remote servers and who answers", () => {
  beforeEach(() => {
    relay.events = [];
    relay.queries = [];
  });

  const REMOTE = { ...CONFIG, host: "GCP build-loop" };

  it("tells a remote worker files can't go either way, and the conversation once", async () => {
    const shot = attached("cart.png");
    const { media, asked } = fakeMedia();
    const { spawn, calls } = orcaWith([
      { result: { messages: [{ id: "m", type: "worker_done", body: "Here.\nAttach: shots/home.png" }] } },
    ]);
    const { kit, posted, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage(), Date.now, fakeFiles({ "/code/shop-wt/shots/home.png": PNG }));
    const { delivery, working } = mention(`match this\n${shot.markdown}`, REMOTE, { tags: [shot.tag] });
    await runtime.run({ ...delivery, agent: { ...delivery.agent, media } });
    await Promise.all(working);
    expect(asked).toEqual([]);
    const spec = calls.find((call) => call.args[1] === "worker-start")!.input;
    expect(spec).toContain("`cart.png` (image/png, 2 KB), not available: files can't reach a worker on a remote Orca server yet");
    expect(spec).toContain("You run on a remote Orca server, so files can't be attached");
    expect(spec).not.toContain("Attach: <path>");
    expect(posted[0]?.text).toContain("A file in this conversation can't reach the worker: it runs on the remote Orca server GCP build-loop");
    expect(sent).toEqual([]);
    expect(posted.at(-1)?.text).toBe("Here.\n\n_A file couldn't be attached:_\n- `shots/home.png`: files from a remote Orca server can't be attached yet");
  });

  it("asks the answerer to tag the agent, and names whom the question waits for", async () => {
    const to = "b".repeat(64);
    relay.events = [profile(to, "Paddy Pallin Project Agent")];
    const { spawn } = orcaWith([{ result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } }]);
    const { kit, sent } = fakeKit(THREAD);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("ship it", { ...CONFIG, questionsTo: to });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(sent[0]?.args.text).toContain("Reply here and tag \\@Orca Agent so the worker gets your answer.");
    expect(runtime.records()[0]).toMatchObject({ status: "question", askedOf: "Paddy Pallin Project Agent" });
    expect(runtime.knownName(to)).toBe("Paddy Pallin Project Agent");
  });

  it("doesn't name anyone when the question fell back to the owner", async () => {
    const { spawn } = orcaWith([{ result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } }]);
    const { kit } = fakeKit(THREAD, { refuse: "not a member" });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("ship it", { ...CONFIG, questionsTo: "c".repeat(64) });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(runtime.records()[0]?.askedOf).toBeUndefined();
  });

  it("says why it tags the owner on a Buzz that can't tag whoever questions go to", async () => {
    const { spawn } = orcaWith([{ result: { messages: [{ id: "q1", type: "question", body: "Which branch?" }] } }]);
    const { kit, posted } = fakeKit(THREAD, { tools: false });
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention("ship it", { ...CONFIG, questionsTo: "c".repeat(64) });
    await runtime.run(delivery);
    await Promise.all(working);
    expect(posted.at(-1)).toMatchObject({ notifyOwner: true });
    expect(posted.at(-1)?.text).toContain("I couldn't tag who this agent's questions go to (this version of Buzz can't tag them)");
  });
});

describe("attachments", () => {
  beforeEach(() => {
    relay.events = [];
    relay.queries = [];
  });

  const FILES = { "/code/shop-wt/shots/home.png": PNG, "/code/shop-wt/shots/cart.png": PNG, "/code/shop-wt/.env": TEXT };
  const done = (body: string, type = "worker_done") => ({ result: { messages: [{ id: "m", type, subject: "Done", body }] } });

  async function turn(
    mail: Answer[],
    options: Readonly<{ files?: boolean; tools?: boolean; refuse?: string; conversation?: typeof THREAD }> = {},
  ) {
    const { spawn, calls } = orcaWith(mail);
    const { kit, posted, sent } = fakeKit(options.conversation ?? THREAD, options);
    const files = options.files === false ? undefined : fakeFiles(FILES);
    const runtime = new OrcaRuntime(kit, new Orca(spawn), memoryStorage(), Date.now, files);
    const { delivery, working } = mention("show me the cart", CONFIG);
    await runtime.run(delivery);
    await Promise.all(working);
    return { posted, sent, calls, runtime };
  }

  it("tells the worker how to attach files", async () => {
    const { calls } = await turn([done("ok")]);
    expect(calls.find((call) => call.args[1] === "worker-start")!.input).toContain("Attach: <path>");
  });

  it("posts the worker's files with its reply through Buzz's send", async () => {
    const { posted, sent, runtime } = await turn([
      done("Here is the cart, @ann.\nAttach: shots/home.png\nAttach: /code/shop-wt/shots/cart.png"),
    ]);
    expect(posted).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args).toEqual({
      text: "Here is the cart, \\@ann.",
      files: ["0/home.png", "1/cart.png"],
      audience: "everyone",
    });
    expect(sent[0]!.files["0/home.png"]).toBe(PNG);
    expect(sent[0]!.conversation).toBe(THREAD.key);
    expect(runtime.records()[0]?.status).toBe("done");
  });

  it("posts files from status messages as the worker works", async () => {
    const { posted, sent } = await turn([
      { result: { messages: [{ id: "s", type: "status", subject: "Screenshot", body: "Attach: shots/home.png" }] } },
      done("All done."),
    ]);
    expect(sent.map((item) => item.args)).toEqual([
      { text: "Screenshot", files: ["0/home.png"], audience: "everyone" },
    ]);
    expect(posted.map((item) => item.text)).toEqual(["All done."]);
  });

  it("attaches what it may and notes the rest", async () => {
    const { posted, sent } = await turn([done("Report.\nAttach: shots/home.png\nAttach: .env\nAttach: ../../etc/passwd")]);
    expect(posted).toEqual([]);
    expect(sent[0]!.args.files).toEqual(["0/home.png"]);
    expect(sent[0]!.args.text).toBe(
      "Report.\n\n_Some files couldn't be attached:_\n- `.env`: only images, videos and PDFs are attached\n- `../../etc/passwd`: it is outside the worker's workspace",
    );
  });

  it("posts text with a note when no file can be attached", async () => {
    const { posted, sent } = await turn([done("Report.\nAttach: shots/none.png")]);
    expect(sent).toEqual([]);
    expect(posted.map((item) => item.text)).toEqual([
      "Report.\n\n_A file couldn't be attached:_\n- `shots/none.png`: there is no such file",
    ]);
  });

  it("falls back to text when Buzz refuses the message", async () => {
    const { posted, sent } = await turn([done("Report.\nAttach: shots/home.png")], { refuse: "Upload failed: too large" });
    expect(sent).toEqual([]);
    expect(posted.map((item) => item.text)).toEqual([
      "Report.\n\n_A file couldn't be attached:_\n- `shots/home.png`: Upload failed: too large",
    ]);
  });

  it("says so on a Buzz without file access or tools", async () => {
    for (const options of [{ files: false }, { tools: false }]) {
      const { posted } = await turn([done("Report.\nAttach: shots/home.png")], options);
      expect(posted[0]?.text).toContain("`shots/home.png`: this version of Buzz can't attach files");
    }
  });

  it("tags the owner on a question with files, and replies in the mention's thread outside a thread", async () => {
    const channel = { key: "chan", channel: "chan", topLevel: false, where: "#builds" };
    const { sent, runtime } = await turn([done("Which one?\nAttach: shots/home.png", "question")], { conversation: channel });
    expect(sent[0]!.args).toMatchObject({
      files: ["0/home.png"],
      reply: "e".repeat(64),
      mentions: ["ownerpub"],
    });
    expect(sent[0]!.args.text).toContain("**The Orca worker asks:**\n\nWhich one?");
    expect(runtime.records()[0]?.status).toBe("question");
  });
});

describe("files from Buzz", () => {
  beforeEach(() => {
    relay.events = [];
    relay.queries = [];
  });

  const done = { result: { messages: [{ id: "m", type: "worker_done", body: "ok" }] } };

  it("saves the request's files and the unseen messages' and tells a new worker where they are", async () => {
    const mockup = attached("mockup.png");
    const shot = attached("cart-bug.png");
    relay.events = [{ ...chat(THREAD.root!, "annpub", 900, `The cart is broken\n${shot.markdown}`), tags: [shot.tag] }];
    const { media, asked } = fakeMedia();
    const { spawn, calls } = orcaWith([done]);
    const runtime = new OrcaRuntime(fakeKit(THREAD).kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention(`Make it match this\n${mockup.markdown}`, CONFIG, { tags: [mockup.tag] });
    const steps: string[] = [];
    await runtime.run({ ...delivery, agent: { ...delivery.agent, media }, step: (_tool, target) => steps.push(target ?? "") });
    await Promise.all(working);
    expect(asked).toEqual([mockup.url, shot.url]);
    expect(steps).toContain("files");
    const start = calls.find((call) => call.args[1] === "worker-start")!;
    expect(flag(start.args, "--task-title")).toBe("Make it match this");
    expect(start.input).toContain(
      "Make it match this\n\nFiles attached to this message (open them from where they are saved; they are only on this computer):\n- `mockup.png` (image/png, 2 KB), saved at /tmp/buzz-agent-media/",
    );
    expect(start.input).toContain("The cart is broken\n  Attached: `cart-bug.png` (image/png, 2 KB), saved at /tmp/buzz-agent-media/");
    expect(start.input).not.toContain("https://media.example");
  });

  it("starts a worker from files with no text", async () => {
    const shot = attached("only.png");
    const { media } = fakeMedia();
    const { spawn, calls } = orcaWith([done]);
    const runtime = new OrcaRuntime(fakeKit(THREAD).kit, new Orca(spawn), memoryStorage());
    const { delivery, working } = mention(`nostr:npub1agent ${shot.markdown}`, CONFIG, { tags: [shot.tag] });
    await runtime.run({ ...delivery, agent: { ...delivery.agent, media } });
    await Promise.all(working);
    const start = calls.find((call) => call.args[1] === "worker-start")!;
    expect(flag(start.args, "--task-title")).toBe("Files from Buzz");
    expect(start.input).toContain("`only.png` (image/png, 2 KB), saved at");
  });

  it("sends a follow-up its files, and names ones it couldn't fetch", async () => {
    const shot = attached("second.png");
    const { media } = fakeMedia({ [shot.url]: "The community refused the media: 403" });
    const { spawn, calls } = orcaWith([done, done]);
    const runtime = new OrcaRuntime(fakeKit(THREAD).kit, new Orca(spawn), memoryStorage());
    const first = mention("first", CONFIG, { id: "a".repeat(64), at: 1_000 });
    await runtime.run(first.delivery);
    await Promise.all(first.working);
    const second = mention(`and this\n${shot.markdown}`, CONFIG, { id: "b".repeat(64), at: 2_000, tags: [shot.tag] });
    await runtime.run({ ...second.delivery, agent: { ...second.delivery.agent, media } });
    await Promise.all(second.working);
    const body = flag(calls.find((call) => call.args[1] === "send")!.args, "--body");
    expect(body).toContain("New message from the owner:\n\nand this\n\nFiles attached to this message");
    expect(body).toContain("`second.png` (image/png, 2 KB), not available: The community refused the media: 403");
  });
});
