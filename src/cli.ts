import { resolve } from "node:path";
import { digit, label } from "./contracts/scalar.js";
import { evidence, report, save, saved, verify, type Inputs } from "./report/audit.js";
import { compareAudits } from "./report/comparison.js";
import { dossier, issueDossier, verifyDossier } from "./report/dossier.js";
import { followup, issueFollowup, verifyFollowup } from "./report/followup.js";

import { saveSiteCheck, siteCheck, verifySiteCheck } from "./report/site-check.js";
import { summary } from "./report/summary.js";
import { issueJunctionAt, junction, verifyJunctionAt } from "./report/junction.js";

function flags(args: string[]) {
  if (args.length % 2 !== 0) {
    throw new Error("command options must have values");
  }
  const result = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--") || !args[i + 1] || result.has(args[i])) {
      throw new Error("invalid or repeated flag " + args[i]);
    }
    result.set(args[i], args[i + 1]);
  }
  return result;
}

function opts(args: string[]) {
  const set = flags(args);
  function get(name: string, otherwise?: string) {
    const key = "--" + name;
    const value = set.get(key) ?? otherwise;
    if (value === undefined) {
      throw new Error("missing flag " + key);
    }
    set.delete(key);
    return value;
  }
  const path = (name: string) => resolve(get(name));
  function getAny(names: readonly string[], otherwise?: string): string | undefined {
    for (const name of names) {
      const key = "--" + name;
      if (set.has(key)) {
        const value = set.get(key)!;
        set.delete(key);
        return value;
      }
    }
    return otherwise;
  }
  function result<T>(action: () => T): T {
    if (set.size > 0) {
      throw new Error("unexpected flag " + set.keys().next().value);
    }
    return action();
  }
  function inputs(): Inputs {
    return { scope: path("scope"), sources: path("sources"), observations: path("observations"),
      width: digit(get("width", "8192"), "read width", 1, 65536) };
  }
  return { get, getAny, path, result, inputs, set };
}

async function main(args: string[]) {
  const [name, ...options] = args;
  const { get, getAny, path, result, inputs, set } = opts(options);
  if (name === "help" || name === "--help") {
    return result(() => ({
      inputs: ["--scope FILE", "--sources FILE", "--observations FILE", "--width BYTES"],
      commands: {
        preview: "--scope FILE --sources FILE --observations FILE --at MINUTE",
        issue: "--scope FILE --sources FILE --observations FILE --at MINUTE --out ARCHIVE",
        verify: "--scope FILE --sources FILE --observations FILE --archive ARCHIVE",
        evidence: "--archive ARCHIVE --sources FILE --leg ID --item ID",
        compare: "--before ARCHIVE --after ARCHIVE",
        summary: "--archive ARCHIVE [--pipe ID]",
        "spot-check": "--archive ARCHIVE --packet FILE --at MINUTE",
        followup: "--archive ARCHIVE --plan FILE",
        dossier: "--archive ARCHIVE --selection FILE",
        junction: "--archive ARCHIVE --packet FILE [--at MINUTE] [--scope FILE] [--sources FILE] [--width BYTES]",
        "issue-junction": "--archive ARCHIVE --packet FILE --out ARCHIVE [--at MINUTE] [--scope FILE] [--sources FILE]",
        "verify-junction": "--archive ARCHIVE --packet FILE --out ARCHIVE [--scope FILE] [--sources FILE]",
        handover: "alias of junction",
        "issue-handover": "alias of issue-junction",
        "verify-handover": "alias of verify-junction",
        boundary: "alias of junction",
        "issue-boundary": "alias of issue-junction",
        "verify-boundary": "alias of verify-junction",
      },
    }));
  }

  const junctionCommands = new Set([
    "junction", "issue-junction", "verify-junction", "save-junction",
    "handover", "issue-handover", "verify-handover", "save-handover",
    "boundary", "issue-boundary", "verify-boundary", "save-boundary",
  ]);
  if (junctionCommands.has(name)) {
    const archive = path("archive");
    const packetValue = getAny(["packet", "request", "selection"]);
    if (!packetValue) {
      throw new Error("missing flag --packet");
    }
    const packet = resolve(packetValue);
    const scopeValue = getAny(["scope", "rules"]);
    const sourcesValue = getAny(["sources", "source", "inventory"]);
    const width = digit(getAny(["width"]) ?? "8192", "read width", 1, 65536);
    const cutoffValue = getAny(["at", "cutoff"]);
    const cutoff = cutoffValue === undefined ? undefined : digit(cutoffValue, "junction cutoff");
    const jopts = {
      ...(scopeValue ? { scope: resolve(scopeValue) } : {}),
      ...(sourcesValue ? { sources: resolve(sourcesValue) } : {}),
      width,
    };
    const isVerify = name === "verify-junction" || name === "verify-handover" || name === "verify-boundary";
    const isIssue = name === "issue-junction" || name === "save-junction" ||
      name === "issue-handover" || name === "save-handover" ||
      name === "issue-boundary" || name === "save-boundary";
    if (isVerify) {
      const output = path("out");
      return result(() => verifyJunctionAt(archive, packet, output, jopts));
    }
    if (isIssue) {
      const output = path("out");
      return result(() => issueJunctionAt(archive, packet, cutoff, output, jopts));
    }
    return result(() => junction(archive, packet, cutoff, jopts));
  }

  if (name === "spot-check" || name === "save-spot-check" || name === "verify-spot-check") {
    const archive = path("archive");
    const packet = path("packet");
    if (name === "verify-spot-check") {
      const output = path("out");
      return result(() => verifySiteCheck(archive, packet, output));
    }
    const cutoff = digit(get("at"), "spot-check cutoff");
    if (name === "save-spot-check") {
      const output = path("out");
      return result(() => saveSiteCheck(archive, packet, cutoff, output));
    }
    return result(() => siteCheck(archive, packet, cutoff));
  }
  if (name === "summary") {
    const archive = path("archive");
    const pipe = get("pipe", "");
    return result(() => summary(archive, pipe ? label(pipe, "pipe") : undefined));
  }
  if (name === "compare") {
    const before = path("before");
    const after = path("after");
    return result(() => compareAudits(before, after));
  }
  if (name === "dossier" || name === "issue-dossier" || name === "verify-dossier") {
    const archive = path("archive");
    const selection = path("selection");
    if (name === "verify-dossier") {
      const output = path("out");
      return result(() => verifyDossier(archive, selection, output));
    }
    if (name === "issue-dossier") {
      const output = path("out");
      return result(() => issueDossier(archive, selection, output));
    }
    return result(() => dossier(archive, selection));
  }
  if (name === "followup" || name === "issue-followup" || name === "verify-followup") {
    const archive = path("archive");
    const plan = path("plan");
    if (name === "issue-followup") {
      const output = path("out");
      return result(() => issueFollowup(archive, plan, output));
    }
    if (name === "verify-followup") {
      const output = path("out");
      return result(() => verifyFollowup(archive, plan, output));
    }
    return result(() => followup(archive, plan));
  }
  if (name === "show" || name === "evidence") {
    const archive = path("archive");
    if (name === "show") {
      return result(() => saved(archive));
    }
    const sources = path("sources");
    const leg = label(get("leg"), "leg");
    const item = label(get("item"), "sample");
    return result(() => evidence(archive, sources, leg, item));
  }
  if (name === "preview" || name === "issue" || name === "verify") {
    const input = inputs();
    if (name === "verify") {
      const archive = path("archive");
      return result(() => verify(input, archive));
    }
    const cutoff = digit(get("at"), "cutoff");
    if (name === "issue") {
      const output = path("out");
      return result(() => save(input, cutoff, output));
    }
    return result(() => report(input, cutoff));
  }
  throw new Error("unknown command");
}

try {
  const value = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}
