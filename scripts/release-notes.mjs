// Release notes for one version, from its section of CHANGELOG.md: one line
// per change (the bullet's bold lead and its first sentence), a link to the
// full section, and how to install. The Release workflow publishes what this
// prints; `npm run check` runs it for package.json's version, so a version
// without a changelog section fails before it merges.
//
//   node scripts/release-notes.mjs [version] [owner/repo]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

/** The lines of `version`'s section of the changelog, without its heading. */
export function section(changelog, version) {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line === `## ${version}` || line.startsWith(`## ${version} `));
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

/** A section's top-level bullets, each joined onto one line. */
export function bullets(text) {
  const found = [];
  for (const line of text.split("\n")) {
    if (/^- /.test(line)) found.push(line.slice(2).trim());
    else if (found.length && /^\s+\S/.test(line)) found[found.length - 1] += ` ${line.trim()}`;
  }
  return found;
}

/** A bullet cut to its bold lead and first sentence. */
export function headline(bullet) {
  const lead = bullet.match(/^\*\*(.+?)\*\*\s*/);
  const body = lead ? bullet.slice(lead[0].length) : bullet;
  // A sentence ends at a full stop followed by a space and a capital, or the end.
  const first = body.match(/^.*?[.!?](?=\s+[A-Z`"'(]|$)/)?.[0] ?? body;
  return lead ? `**${lead[1]}** ${first}`.trim() : first;
}

/** The release's notes, or undefined when the changelog has no section for it. */
export function releaseNotes(changelog, version, repo) {
  const text = section(changelog, version);
  if (!text) return undefined;
  const changes = bullets(text).map(headline);
  if (!changes.length) return undefined;
  const anchor = `https://github.com/${repo}/blob/v${version}/CHANGELOG.md`;
  return [
    "## What's new",
    "",
    ...changes.map((change) => `- ${change}`),
    "",
    `Every change in detail: [CHANGELOG.md](${anchor}).`,
    "",
    "## Install",
    "",
    "In Buzz: **Settings → Plugins → Manage plugins → Add**, then add this repository",
    `(\`https://github.com/${repo}\`, folder \`plugin\`), or unzip`,
    `\`buzz-plugin-orca-v${version}.zip\` and choose **Browse** under "Add from folder".`,
    "",
  ].join("\n");
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const version = process.argv[2] || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const repo = process.argv[3] || process.env.GITHUB_REPOSITORY || "dotcollectiveanz/buzz-plugin-orca";
  const notes = releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version, repo);
  if (!notes) {
    console.error(`CHANGELOG.md has no section with changes for ${version}`);
    process.exit(1);
  }
  process.stdout.write(notes);
}
