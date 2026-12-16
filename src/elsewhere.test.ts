import { describe, expect, it } from "vitest";
import { splitPostTo, target, targetLink } from "./elsewhere";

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
  it("takes nothing that isn't a message in a channel", () => {
    expect(target(CHANNEL)).toBeUndefined();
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
