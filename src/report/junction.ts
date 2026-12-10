import { integer, sorted } from "../contracts/scalar.js";
import type { SourceRange } from "../intake/delimited.js";
import { original } from "../intake/files.js";
import type { Finding } from "../survey/coverage.js";
import { junctions, separateRanges, type JunctionReceipt } from "../survey/junction.js";
import { saved } from "./audit.js";

type Archive = Awaited<ReturnType<typeof saved>>["report"];
type Certificate = NonNullable<Finding["pieces"][number]["measurement"]>;

export interface JunctionOptions {
  pipe?: string;
  zone?: string;
  cutoff?: number;
  state?: "confirmed" | "unconfirmed";
}

export interface Original {
  channel: string;
  start: number;
  end: number;
  base64: string;
}

export async function junctionReport(archive: string, options: JunctionOptions = {}) {
  const { report, checksum } = await saved(archive);
  const cutoff = options.cutoff === undefined ? report.cutoff
    : integer(options.cutoff, "junction cutoff", 0, report.cutoff);
  const findings = report.zones.filter(item =>
    (!options.pipe || item.pipe === options.pipe) && (!options.zone || item.zone === options.zone));
  if (findings.length === 0) {
    throw new Error("selected pipe or zone is absent from the archived survey");
  }
  const found = junctions(findings, report.witnesses.acknowledgments, cutoff);
  const points = found.filter(item => !options.state || item.state === options.state);
  return { format: "survey-junction/1" as const, audit: checksum, cutoff,
    junctions: points, separate: separateRanges(findings, found) };
}

/** Every sample record the junction judgment cites, including incomplete attempts. */
function citations(material: Awaited<ReturnType<typeof junctionReport>>) {
  const ranges = new Map<string, SourceRange>();
  const add = (value: Certificate | JunctionReceipt) => {
    ranges.set(value.origin.channel + "/" + value.origin.start + "/" + value.origin.end, value.origin);
  };
  for (const point of material.junctions) {
    for (const side of [point.left, point.right]) {
      add(side.measurement);
      add(side.image);
    }
    for (const link of point.links) {
      add(link.left);
      add(link.right);
    }
    for (const attempt of point.attempts) {
      add(attempt);
    }
  }
  return [...ranges.values()].sort((a, b) =>
    sorted(a.channel, b.channel) || a.start - b.start || a.end - b.end);
}

/**
 * The junction judgment together with the exact original bytes of every record it uses,
 * so the handover position and its observations can be checked against raw sampling.
 */
export async function junctionEvidence(archive: string, sources: string, options: JunctionOptions = {}) {
  const material = await junctionReport(archive, options);
  const { report } = await saved(archive);
  const originals: Original[] = [];
  for (const range of citations(material)) {
    const stamp = report.stamps.find(row => row.channel === range.channel);
    if (!stamp) {
      throw new Error("archived junction sample has no stamped channel");
    }
    originals.push({ channel: range.channel, start: range.start, end: range.end,
      base64: await original(sources, stamp, range) });
  }
  return { ...material, originals };
}
