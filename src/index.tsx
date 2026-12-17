// Orca agents for Buzz, as an installed plugin: an agent type whose turns run
// as Orca workers. Mention the agent and Orca starts a coding agent (Claude
// Code, Codex or another) in a workspace of the configured repository; the
// worker's report, questions and stops come back to the conversation.
import type { AgentType, Context } from "./buzz";
import { OrcaIcon } from "./icon";
import { Orca } from "./orca";
import { setReact } from "./react";
import { FOLLOW_EVERY_MS } from "./follow";
import { OrcaRuntime } from "./runtime";
import {
  type Config,
  config,
  DEFAULT_CONFIG,
  summary,
  syncedSettingsSchema,
  withSyncedSettings,
} from "./settings";
import { adopt, carry, exportShared } from "./share";
import { createTabs } from "./tabs";

export const TYPE_ID = "orca";
/** A run hands its work to Orca and returns; this bounds only the hand-over. */
const HANDOVER_MS = 2 * 60_000;

export const inject = ["react", "agents", "host"];

export function apply(ctx: Context) {
  setReact(ctx.react);
  const { agents, host } = ctx;
  const orca = host.spawn ? new Orca(host.spawn.bind(host)) : undefined;
  // The manifest's `host.files`: reading the files workers attach.
  const files =
    host.readFile && host.resolveDirectory
      ? { readFile: host.readFile.bind(host), resolveDirectory: host.resolveDirectory.bind(host) }
      : undefined;
  const runtime = orca
    ? new OrcaRuntime(agents.harness, orca, globalThis.localStorage, Date.now, files)
    : undefined;
  if (runtime) ctx.effect(() => () => runtime.dispose());
  // The channels an agent with elevated access is in, and the threads it
  // follows, are read on a timer, and it is woken where someone wrote. Older hosts have no `wake`: no timer.
  const { wake, handle, snapshot } = agents;
  if (runtime && wake && handle && snapshot)
    ctx.effect(() => {
      const mine = (key: string) =>
        snapshot.call(agents).running?.find((agent) => agent.key === key && agent.type.endsWith(`/${TYPE_ID}`));
      const timer = setInterval(() => {
        void runtime
          .checkFollows({
            list: () =>
              (snapshot.call(agents).running ?? [])
                .filter((agent) => agent.type.endsWith(`/${TYPE_ID}`))
                .map((agent) => agent.key),
            enabled: (key) => config(mine(key)?.config).elevated,
            handle: (key) => (mine(key) ? handle.call(agents, key) : undefined),
            wake: (key, to) => wake.call(agents, key, to),
          })
          .catch(() => undefined);
      }, FOLLOW_EVERY_MS);
      return () => clearInterval(timer);
    });

  const tabs = runtime ? createTabs({ orca, runtime }) : undefined;
  const type: AgentType<Config> = {
    id: TYPE_ID,
    title: "Orca",
    icon: OrcaIcon,
    description:
      "Hands each request to a coding agent in Orca, on this computer or a paired remote Orca server, in a workspace of your repository, and posts its report back. Each thread it is mentioned in is one worker.",
    defaults: () => ({ config: DEFAULT_CONFIG }),
    summary: (agent) => summary(agent.config),
    ...(tabs && {
      Create: tabs.Create,
      tabs: [
        {
          id: "settings",
          title: "Settings",
          role: "settings",
          splitSettings: true,
          component: tabs.SettingsTab,
        },
        { id: "activity", title: "Activity", role: "activity", component: tabs.ActivityTab },
      ],
    }),
    ...(runtime && { run: (delivery) => runtime.run(delivery) }),
    timeoutMs: HANDOVER_MS,
    syncedSettings: { schema: syncedSettingsSchema, withSynced: withSyncedSettings },
    resumes: true,
    // Share, and the instructions moving with the agent between harnesses.
    exportShared,
    carry,
    adopt,
  };
  agents.register<Config>(type);
}
