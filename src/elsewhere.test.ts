import { describe, expect, it } from "vitest";
import { channelId, channelLink, splitJoin, splitPostTo, target, targetLink } from "./elsewhere";

const CHANNEL = "34163854-64d0-4319-8b93-2aba8d831673";
const MESSAGE = "a".repeat(64);
const LINK = `buzz://message?channel=${CHANNEL}&id=${MESSAGE}`;

describe("Post-To lines", () => {
  it("reads a Buzz message link, in either order, or channel/message", () => {
    expect(target(LINK)).toEqual({ channel: CHANNEL, message: MESSAGE });
    expect(target(`buzz://message?id=${MESSAGE}&channel=${CHANNEL}`)).toEqual({ channel: CHANNEL, message: MESSAGE });
    expect(target(`\`${CHANNEL}/${MESSAGE.toUpperCase()}\``)).toEqual({ channel: CHANNEL, message: MESSAGE });
    expect(targetLink({ channel: CHANNEL, message: MESSAGE })).toBe(LINK);
  });
  it("reads a channel link or ID as that channel's top level", () => {
    expect(target(`buzz://channel/${CHANNEL}`)).toEqual({ channel: CHANNEL });
    expect(target(CHANNEL.toUpperCase())).toEqual({ channel: CHANNEL });
    expect(targetLink({ channel: CHANNEL })).toBe(`buzz://channel/${CHANNEL}`);
    expect(splitPostTo(`Post-To: buzz://channel/${CHANNEL}\n1.5.0 is out.`)).toEqual({
      text: "1.5.0 is out.",
      audience: "everyone",
      target: { channel: CHANNEL },
    });
  });
  it("takes nothing that isn't a channel or a message in one", () => {
    expect(target(`${CHANNEL}/`)).toBeUndefined();
    expect(target(`buzz://message?channel=${CHANNEL}`)).toBeUndefined();
    expect(target(`${CHANNEL}/${MESSAGE}/extra`)).toBeUndefined();
    expect(target("#security")).toBeUndefined();
    expect(target(`https://example.com/?channel=${CHANNEL}&id=${MESSAGE}`)).toBeUndefined();
  });
  it("leaves a message without the line alone, Audience lines included", () => {
    expect(splitPostTo("Found it.\nAudience: agents")).toEqual({ text: "Found it.\nAudience: agents", audience: "everyone" });
  });
  it("takes the line out and keeps the rest", () => {
    expect(splitPostTo(`Post-To: ${LINK}\n\n@eric can you review #76?\n`)).toEqual({
      text: "@eric can you review #76?",
      audience: "everyone",
      target: { channel: CHANNEL, message: MESSAGE },
    });
    expect(splitPostTo(`Closed #93.\npost-to: ${LINK}\nAudience: agents`)).toEqual({
      text: "Closed #93.",
      audience: "agents",
      target: { channel: CHANNEL, message: MESSAGE },
    });
  });
  it("reads lines inside fenced code as text", () => {
    const body = `Like this:\n\`\`\`\nPost-To: ${LINK}\n\`\`\``;
    expect(splitPostTo(body)).toEqual({ text: body, audience: "everyone" });
  });
  it("says why a line can't be followed, and names no target", () => {
    expect(splitPostTo("Post-To: #security\nhello")).toMatchObject({ text: "hello", invalid: expect.stringContaining("not a Buzz message link") });
    expect(splitPostTo(`Post-To: ${LINK}\nPost-To: ${LINK}\nhello`).invalid).toContain("one Post-To line");
    expect(splitPostTo(`Post-To: ${LINK}\nAudience: owner\nhello`).invalid).toContain("Audience");
    expect(splitPostTo(`Post-To: ${LINK}\n`).invalid).toContain("no text");
    expect(splitPostTo("Post-To: #security\nhello").target).toBeUndefined();
  });
});

describe("Join-Channel lines", () => {
  it("reads a channel link or ID, and nothing else", () => {
    expect(channelId(`buzz://channel/${CHANNEL}`)).toBe(CHANNEL);
    expect(channelId(`\`${CHANNEL.toUpperCase()}\``)).toBe(CHANNEL);
    expect(channelLink(CHANNEL)).toBe(`buzz://channel/${CHANNEL}`);
    expect(channelId("#buzz")).toBeUndefined();
    expect(channelId(LINK)).toBeUndefined();
    expect(channelId(`https://example.com/${CHANNEL}`)).toBeUndefined();
  });
  it("leaves a message without the line alone", () => {
    expect(splitJoin("Found it.")).toEqual({ text: "Found it." });
    expect(splitJoin(`Like this:\n\`\`\`\nJoin-Channel: ${CHANNEL}\n\`\`\``).channel).toBeUndefined();
  });
  it("takes the line out and keeps the rest", () => {
    expect(splitJoin(`join-channel: buzz://channel/${CHANNEL}\n\nJoining to post the notice.`)).toEqual({
      text: "Joining to post the notice.",
      channel: CHANNEL,
    });
    expect(splitJoin(`Join-Channel: ${CHANNEL}`)).toEqual({ text: "", channel: CHANNEL });
  });
  it("says why a line can't be followed", () => {
    expect(splitJoin("Join-Channel: #buzz").invalid).toContain("not a channel link or ID");
    expect(splitJoin(`Join-Channel: ${CHANNEL}\nJoin-Channel: ${CHANNEL}`).invalid).toContain("one Join-Channel line");
    expect(splitJoin(`Join-Channel: ${CHANNEL}\nPost-To: ${LINK}\nhello`).invalid).toContain("not both");
    expect(splitJoin("Join-Channel: #buzz").channel).toBeUndefined();
  });
});
