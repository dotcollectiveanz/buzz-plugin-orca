// The parts of Buzz's plugin API (`@buzz/author`) this plugin uses, as types
// only. Buzz supplies every capability at runtime through `ctx`; nothing here
// is imported at runtime. Copied from block/buzz-app v0.7.0-preview.260.1
// (`src/features/agents/service.ts`, `src/features/agents/native.ts`,
// `src/features/agent-harness/kit.ts`,
// `src/features/host/service.ts`) and trimmed to what this plugin calls. See
// NOTICE.md. Keep it in step with the Buzz release in `BUZZ_REF`
// (scripts/types.mjs) when the API changes.
import type * as ReactTypes from "react";
import type { ComponentType, ReactNode } from "react";

/** One agent's membership in one community: `<pubkey>:<relay>` style key. */
export type AgentKey = string;

export type RelayEvent = Readonly<{
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  content: string;
  tags: readonly (readonly string[])[];
  sig?: string;
}>;

export type AgentEventTemplate = Readonly<{
  kind: number;
  content: string;
  tags: readonly (readonly string[])[];
}>;

export type AgentHandle = Readonly<{
  key: AgentKey;
  pubkey: string;
  relay: string;
  name: string;
  owner: string;
  publish(event: AgentEventTemplate, check?: () => void): Promise<RelayEvent>;
  /** Reads the community as the agent, seeing only what it may see. */
  query(filters: readonly object[]): Promise<RelayEvent[]>;
  /** Saves one of its community's media blobs, of any type, by URL or
   * `sha256[.ext]`, to a local file for the agent. Optional here: the
   * plugin names files without saving them where it is missing. */
  media?(url: string): Promise<AgentMedia>;
}>;

/** A community media blob saved to a local file for the agent; `data`
 * (base64) is the image itself when the agent can be shown it. */
export type AgentMedia = Readonly<{
  path: string;
  type: string;
  size: number;
  data?: string;
}>;

export type Trigger =
  | Readonly<{ type: "mention"; event: RelayEvent; resumed?: true }>
  | PluginWake
  | Readonly<{ type: string; event?: RelayEvent }>;

/** A conversation to wake an agent in (`Agents.wake`), and what to tell it
 * there. `root` is the thread's root event id. */
export type AgentWake = Readonly<{ channel: string; root?: string; topLevel?: true; text: string }>;

/** A plugin's wake as a run's trigger: no signed message, so no author. */
export type PluginWake = Readonly<{
  type: "plugin";
  plugin: string;
  event?: undefined;
  channel: string;
  root?: string;
  topLevel?: true;
  text: string;
  id: string;
  /** Milliseconds. */
  at: number;
}>;

export type Delivery<Config = unknown> = Readonly<{
  trigger: Trigger;
  channelId?: string;
  agent: AgentHandle;
  config: Config;
  model?: string;
  effort?: string;
  signal: AbortSignal;
  workingUntil(done: PromiseLike<unknown>): void;
  step?(tool: string, target?: string): void;
  ignored?(): void;
  acknowledged?(): void;
  interruptible?(stop: () => Promise<void>): void;
  named?(title: string): void;
}>;

export type HarnessScope = "thread" | "channel";

export type HarnessConversation = Readonly<{
  /** The channel id, or `<channel>/<root>` for a thread's own conversation. */
  key: string;
  channel: string;
  root?: string;
  topLevel: boolean;
  /** `#name`, `DM` or a short channel id, for titles. */
  where: string;
}>;

/** Answers one MCP JSON-RPC message. */
export type McpHandler = (message: unknown) => Promise<unknown>;

export type HarnessKit = Readonly<{
  /** Undefined when the harness must not act: a mention that is not the
   * owner's own or attested by them, another trigger, or no channel. */
  conversation(
    delivery: Delivery,
    scope: HarnessScope,
  ): Promise<HarnessConversation | undefined>;
  /** Answers the agent's Buzz tools over MCP, acting in `conversation`.
   * `read` gives the file an upload names; without it, uploads of local
   * files fail. Optional here: the plugin attaches no files without it. */
  tools?(
    agent: AgentHandle,
    conversation?: HarnessConversation,
    options?: Readonly<{ read?(path: string): Promise<Uint8Array> }>,
  ): McpHandler;
  /** Posts `text` as the agent in the conversation's thread, or at the top
   * level. `notifyOwner` tags the owner. */
  reply(
    agent: AgentHandle,
    conversation: HarnessConversation,
    text: string,
    options?: Readonly<{ notifyOwner?: boolean }>,
  ): Promise<void>;
}>;

export type Agent<Config = unknown> = Readonly<{
  key: AgentKey;
  pubkey: string;
  name: string;
  /** The agent type's key, `pluginId/typeId`. */
  type: string;
  owner: string;
  relay: string;
  config: Config;
}>;

/** The host's framing for a Settings tab. */
export type AgentSettingsHost = Readonly<{
  /** The labelled Harness control, to place in the tab: without it the agent
   * can't change type. `dirty` says the tab has unsaved changes. */
  typeControl?: (dirty: boolean, action?: ReactNode) => ReactNode;
  /** Set while a type change waits for the tab's Save. */
  pendingSave?: (config?: unknown) => Promise<void>;
}>;

export type AgentViewProps<Config = unknown> = {
  agent: Agent<Config>;
  openConversation?: (channelId: string, threadRootId?: string) => void;
  /** Replaces the type's whole config: spread `agent.config` to change one field. */
  save(config: Config): Promise<void>;
  /** Host identity and retype framing, for a Settings tab only. */
  settingsHost?: AgentSettingsHost;
  /** With `splitSettings`, which part of the tab to show: the identity part
   * (Harness, the main choices, instructions) or the runtime part. */
  settingsSection?: "identity" | "runtime";
  /** Host management rows, shown in the runtime part. */
  settingsContent?: ReactNode;
};

export type AgentCreateProps<Config = unknown> = {
  agent?: Agent<Config>;
  config: Config;
  onChange(config: Config, options?: { suggested?: boolean }): void;
  onReadyChange?: (ready: boolean) => void;
  disabled: boolean;
};

export type AgentTab<Config = unknown> = Readonly<{
  id: string;
  title: string;
  role?: "settings" | "activity";
  splitSettings?: boolean;
  component: ComponentType<AgentViewProps<Config>>;
}>;

export type AgentType<Config = unknown> = {
  id: string;
  title: string;
  description?: string;
  icon?: unknown;
  defaults(): Readonly<{ config: Config }>;
  summary?(agent: Agent<Config>): string;
  Create?: ComponentType<AgentCreateProps<Config>>;
  tabs?: readonly AgentTab<Config>[];
  run?(delivery: Delivery<Config>): void | Promise<void>;
  /** The settings that sync across devices and how they merge into this
   * device's config. An agent whose settings sync can't start or save on a
   * type without them. */
  syncedSettings?: Readonly<{
    schema: Readonly<Record<string, "string" | readonly string[]>>;
    withSynced(config: Config, settings: Readonly<Record<string, string>>): Config;
  }>;
  /** Per-run deadline in milliseconds, up to 30 minutes. */
  timeoutMs?: number;
  resumes?: boolean;
  /** The catalog runtime (`claude`, `codex`, `goose`, `pi`), provider and
   * model a share or export of `config` records. Without it, its agents are
   * not shared: the agent menu offers Share only with it. */
  exportShared?(config: Config): Readonly<{ runtime: string; provider?: string; model: string }>;
  /** What of `config` another type may adopt when the agent changes type;
   * a share's instructions come from it. */
  carry?(config: Config): Carry;
  /** A brought-over agent's config: `config` with whatever of `carry` the
   * type has a place for. Without it, Buzz sets no instructions on the type. */
  adopt?(carry: Carry, config: Config): Config;
};

/** What an agent brings from another type (`src/features/agents/native.ts`). */
export type Carry = Readonly<{
  instructions?: string;
  /** Its working directory, absolute or `~/…`. */
  workspace?: string;
}>;

export type Agents = Readonly<{
  harness: HarnessKit;
  register<Config>(type: AgentType<Config>): void;
  /** Wakes an agent this copy of the app runs in one of its conversations,
   * as a mention there would, but with no message. Throws when this copy
   * does not run the agent or its queue is full. Optional here: older hosts. */
  wake?(agent: AgentKey, wake: AgentWake): void;
  /** The agent as `run` holds it, outside any run, while this copy of the
   * app runs it; else undefined. */
  handle?(agent: AgentKey): AgentHandle | undefined;
  snapshot?(): Readonly<{ running?: readonly Agent[] }>;
}>;

export type HostProcessOptions = Readonly<{
  /** Follow the arguments the manifest declares. */
  args?: readonly string[];
  cwd?: string;
  /** Added to the app's environment; `null` removes a variable. */
  env?: Readonly<Record<string, string | null>>;
  onStdout?(data: string): void;
  onStderr?(data: string): void;
}>;

export type HostProcess = Readonly<{
  write(data: string): Promise<void>;
  /** Writes any final `data`, then closes stdin. */
  end(data?: string): Promise<void>;
  kill(): Promise<void>;
  /** The exit code once it exits; null when a signal ended it. */
  exited: Promise<number | null>;
}>;

export type Host = Readonly<{
  spawn?: (id: string, options?: HostProcessOptions) => Promise<HostProcess>;
  /** Reads a file of at most 50 MB, for a plugin whose manifest declares
   * `host.files`. `path` is absolute, `~/…`, or relative to `cwd`. A missing
   * file rejects with "No such file". */
  readFile?: (
    path: string,
    options?: Readonly<{ cwd?: string }>,
  ) => Promise<Uint8Array>;
  /** `path`, absolute or `~/…`, as an absolute directory without symbolic
   * links, for a plugin whose manifest declares `host.files`. With
   * `create: false`, a missing path or one that is not a directory rejects. */
  resolveDirectory?: (
    path: string,
    options?: Readonly<{ create?: boolean }>,
  ) => Promise<string>;
}>;

export type Context = Readonly<{
  react: typeof ReactTypes;
  agents: Agents;
  host: Host;
  pluginOwner?: Readonly<{ id: string }>;
  effect(start: () => void | (() => void)): void;
}>;
