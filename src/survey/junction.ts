import { sorted } from "../contracts/scalar.js";
import type { SourceRange } from "../intake/delimited.js";
import type { Finding } from "./coverage.js";
import type { Observation } from "./observations.js";

type Piece = Finding["pieces"][number];
type Certificate = NonNullable<Piece["measurement"]>;
type Channel = "measurement" | "image";
type Name = "left" | "right";

/** The two certificates a covered piece rests on. */
export interface JunctionSide {
  measurement: Certificate;
  image: Certificate;
}

/** A cited receipt used on one side of the junction. */
export interface JunctionReceipt {
  id: string;
  observer: string;
  leg: string;
  item: string;
  channel: Channel;
  device: string;
  side: Name;
  from: number;
  to: number;
  observed: number;
  origin: SourceRange;
}

/** One observer holding a confirmed receipt on a cited sample of each side. */
export interface JunctionLink {
  observer: string;
  left: JunctionReceipt;
  right: JunctionReceipt;
}

/** Material delivered for a junction that cannot tie both sides together. */
export interface JunctionAttempt extends JunctionReceipt {
  reason: "short_of_junction" | "one_sided" | "obscured";
}

export interface Junction {
  pipe: string;
  zone: string;
  at: number;
  state: "confirmed" | "unconfirmed";
  changed: Channel[];
  left: JunctionSide;
  right: JunctionSide;
  links: JunctionLink[];
  attempts: JunctionAttempt[];
}

/** Two covered ranges a reviewer may handle separately but not yet as one range. */
export interface SeparateRange {
  pipe: string;
  zone: string;
  at: number;
  left: { from: number; to: number };
  right: { from: number; to: number };
}

interface Crossing {
  finding: Finding;
  at: number;
  left: Piece;
  right: Piece;
}

interface Citation {
  channel: Channel;
  device: string;
  origin: SourceRange;
  side: Name;
}

interface Touch {
  receipt: Observation;
  citation: Citation;
}

const channels: Channel[] = ["measurement", "image"];
const sides: Name[] = ["left", "right"];
const listed = 64;

function key(value: { leg: string; item: string }) {
  return value.leg + "/" + value.item;
}

function side(piece: Piece): JunctionSide {
  return { measurement: piece.measurement!, image: piece.image! };
}

function crossing(left: Piece, right: Piece): boolean {
  if (left.state !== "covered" || right.state !== "covered" || left.to !== right.from ||
      !left.measurement || !left.image || !right.measurement || !right.image) {
    return false;
  }
  return changed(left, right).length > 0;
}

function changed(left: Piece, right: Piece): Channel[] {
  return channels.filter(channel => {
    const before = left[channel]!;
    const after = right[channel]!;
    return before.device !== after.device && key(before) !== key(after);
  });
}

function crossings(findings: Finding[]): Crossing[] {
  const result: Crossing[] = [];
  for (const finding of findings) {
    for (let position = 1; position < finding.pieces.length; position++) {
      const left = finding.pieces[position - 1];
      const right = finding.pieces[position];
      if (crossing(left, right)) {
        result.push({ finding, at: left.to, left, right });
      }
    }
  }
  return result;
}

function cite(receipt: Observation, citation: Citation): JunctionReceipt {
  return { id: receipt.id, observer: receipt.observer, leg: receipt.leg, item: receipt.item,
    channel: citation.channel, device: citation.device, side: citation.side,
    from: receipt.from, to: receipt.to, observed: receipt.observed, origin: citation.origin };
}

function sortedLinks(values: JunctionLink[]) {
  return values.sort((a, b) => sorted(a.observer, b.observer) ||
    sorted(a.left.leg, b.left.leg) || sorted(a.left.item, b.left.item) ||
    sorted(a.right.leg, b.right.leg) || sorted(a.right.item, b.right.item));
}

function sortedAttempts(values: JunctionAttempt[]) {
  return values.sort((a, b) => sorted(a.observer, b.observer) || sorted(a.side, b.side) ||
    sorted(a.leg, b.leg) || sorted(a.item, b.item) || sorted(a.id, b.id) ||
    a.from - b.from || sorted(a.reason, b.reason));
}

/**
 * The covered boundaries whose two sides do not rest on the same device records. Equal
 * start and end numbers say nothing about the field: the boundary is continuous only when
 * one observer holds a confirmed receipt reaching it from a cited sample of each side, so
 * both device datums point at the same physical place. A receipt that stops short, covers
 * one side only, or is obscured is an incomplete attempt, not junction evidence.
 */
export function junctions(findings: Finding[], receipts: Observation[], cutoff?: number): Junction[] {
  const result: Junction[] = [];
  for (const { finding, at, left, right } of crossings(findings)) {
    const citations = new Map<string, Citation>();
    for (const name of sides) {
      for (const channel of channels) {
        const certificate = (name === "left" ? left : right)[channel]!;
        citations.set(key(certificate), { channel, device: certificate.device,
          origin: certificate.origin, side: name });
      }
    }
    const groups = new Map<string, Touch[]>();
    const attempts: JunctionAttempt[] = [];
    const record = (row: Observation, citation: Citation,
        reason: JunctionAttempt["reason"]) => ({ ...cite(row, citation), reason });
    for (const receipt of receipts) {
      const citation = citations.get(key(receipt));
      if (!citation || (cutoff !== undefined && receipt.delivered > cutoff)) {
        continue;
      }
      if (attempts.length < listed && (receipt.from > at || receipt.to < at)) {
        attempts.push(record(receipt, citation, "short_of_junction"));
      } else if (attempts.length < listed && receipt.state !== "confirmed") {
        attempts.push(record(receipt, citation, "obscured"));
      } else {
        const group = groups.get(receipt.observer) ?? [];
        group.push({ receipt, citation });
        groups.set(receipt.observer, group);
      }
    }
    const links: JunctionLink[] = [];
    for (const observer of [...groups.keys()].sort(sorted)) {
      const own = groups.get(observer)!;
      const start = own.find(item => item.citation.side === "left");
      const finish = own.find(item => item.citation.side === "right");
      if (start && finish) {
        links.push({ observer, left: cite(start.receipt, start.citation),
          right: cite(finish.receipt, finish.citation) });
      } else {
        for (const item of own.slice(0, Math.max(0, listed - attempts.length))) {
          attempts.push(record(item.receipt, item.citation, "one_sided"));
        }
      }
    }
    result.push({ pipe: finding.pipe, zone: finding.zone, at, changed: changed(left, right),
      state: links.length ? "confirmed" : "unconfirmed",
      left: side(left), right: side(right),
      links: sortedLinks(links), attempts: sortedAttempts(attempts) });
  }
  return result;
}

/**
 * Covered runs that remain reviewable on their own but stop at every junction without a
 * two-sided observation. The pair of runs beside such a junction is the region that can
 * be handled separately but not yet as one continuous range.
 */
export function separateRanges(findings: Finding[], points: Junction[]): SeparateRange[] {
  const blocked = new Set(points.filter(item => item.state === "unconfirmed")
    .map(item => item.pipe + "/" + item.zone + "/" + item.at));
  const result: SeparateRange[] = [];
  for (const finding of findings) {
    const runs: Array<{ from: number; to: number }> = [];
    let run: { from: number; to: number } | undefined;
    let previous: Piece | undefined;
    for (const piece of finding.pieces) {
      if (piece.state !== "covered") {
        if (run) {
          runs.push(run);
        }
        run = undefined;
        previous = piece;
        continue;
      }
      const joins = !!run && !!previous && previous.state === "covered" && previous.to === piece.from &&
        !blocked.has(finding.pipe + "/" + finding.zone + "/" + piece.from);
      if (joins) {
        run!.to = piece.to;
      } else {
        if (run) {
          runs.push(run);
        }
        run = { from: piece.from, to: piece.to };
      }
      previous = piece;
    }
    if (run) {
      runs.push(run);
    }
    for (const point of points) {
      if (point.pipe !== finding.pipe || point.zone !== finding.zone || point.state !== "unconfirmed") {
        continue;
      }
      const left = runs.find(item => item.to === point.at);
      const right = runs.find(item => item.from === point.at);
      if (left && right) {
        result.push({ pipe: finding.pipe, zone: finding.zone, at: point.at,
          left: { from: left.from, to: left.to }, right: { from: right.from, to: right.to } });
      }
    }
  }
  return result;
}
