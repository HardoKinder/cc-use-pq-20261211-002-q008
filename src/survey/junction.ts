import { sorted } from "../contracts/scalar.js";
import type { SourceRange } from "../intake/delimited.js";
import type { Finding } from "./coverage.js";
import type { Leg } from "./legs.js";
import type { Observation } from "./observations.js";

export type JunctionDecision = "continuous" | "separate" | "gap";

export type JunctionReason =
  | "continuous"
  | "segment_missing"
  | "segment_incomplete"
  | "overlapping_segments"
  | "gap_between_segments"
  | "reference_unstated"
  | "reference_mismatch"
  | "missing_junction_observation"
  | "junction_receipt_incomplete"
  | "insufficient_independent_witnesses"
  | "observation_obscured"
  | "conflicting_junction_evidence";

export interface JunctionSideClaim {
  leg: string;
  reference?: string;
  /** Endpoint mileage claimed for this side at the handover (the number to check). */
  claimedEdge?: number;
}

export interface JunctionClaim {
  id: string;
  pipe: string;
  zone?: string;
  /** Physical reference the handover is expected to share. */
  reference?: string;
  /** Claimed junction coordinate. */
  at?: number;
  sides: [JunctionSideClaim, JunctionSideClaim];
  /** Minimum independent witness groups; defaults to the zone rule or one. */
  requiredWitnesses?: number;
}

export interface JunctionReceipt {
  /** Dedup/conflict identity within one delivery channel. */
  key: string;
  id?: string;
  observer: string;
  team?: string;
  junction?: string;
  reference?: string;
  from: number;
  to: number;
  observed: number;
  delivered: number;
  state: "confirmed" | "obscured";
  sequence?: number;
  origin: "packet" | "supplement";
  span?: SourceRange;
  leg?: string;
  item?: string;
}

export interface JunctionIssue {
  span?: SourceRange;
  reason: string;
}

export interface AdjudicateInput {
  claim: JunctionClaim;
  sessions: readonly Leg[];
  zones: readonly Finding[];
  acknowledgments: readonly Observation[];
  cutoff: number;
  receipts: readonly JunctionReceipt[];
  supplementIssues: readonly JunctionIssue[];
  observerTeams?: ReadonlyMap<string, string>;
  observerPipes?: ReadonlyMap<string, readonly string[]>;
  requiredWitnesses?: number;
}

export interface BoundarySample {
  leg: string;
  item: string;
  channel: string;
  from: number;
  to: number;
  span: SourceRange;
  byteVerified?: boolean;
}

export interface SideVerdict {
  role: "first" | "second" | "side";
  leg: string;
  device: string | null;
  pipe: string;
  status: Leg["status"] | "missing";
  /** Actual signed extent derived from the archived samples. */
  from: number | null;
  to: number | null;
  reference: string | null;
  claimedEdge: number | null;
  /** Actual edge facing the handover. */
  actualEdge: number | null;
  edgeKind: "start" | "end" | null;
  ready: boolean;
  boundarySamples: BoundarySample[];
  boundaryWitnesses: Observation[];
  region: { pipe: string; zone: string | null; from: number; to: number } | null;
}

export interface UsedJunctionWitness {
  id: string;
  observer: string;
  team: string;
  reference: string;
  from: number;
  to: number;
  delivered: number;
  state: "confirmed" | "obscured";
  origin: "packet" | "supplement";
  span?: SourceRange;
}

export interface IgnoredJunctionReceipt {
  key: string;
  observer: string;
  reason:
    | "delivered_after_cutoff"
    | "other_junction"
    | "observer_scope"
    | "missing_reference"
    | "reference_mismatch"
    | "outside_junction"
    | "conflicting_receipt";
}

export interface GapWindow {
  from: number;
  to: number;
}

export interface CombinedScope {
  pipe: string;
  zone: string | null;
  from: number;
  to: number;
  reference: string;
  position: number;
  witnesses: string[];
  teams: string[];
}

export interface SeparateRegion {
  junction: string;
  pipe: string;
  zone: string | null;
  leg: string;
  from: number;
  to: number;
  reference: string | null;
  action: "process_separately";
  reason: JunctionReason;
}

export interface JunctionVerdict {
  id: string;
  pipe: string;
  zone: string | null;
  reference: string | null;
  claimedPosition: number | null;
  /** Actual handover coordinate derived from the signed samples; null when the sides do not meet. */
  position: number | null;
  decision: JunctionDecision;
  /** Compatibility aliases for callers that name the verdict differently. */
  status: JunctionDecision;
  verdict: JunctionDecision;
  mergeable: boolean;
  reason: JunctionReason;
  reasonCode: JunctionReason;
  requiredWitnesses: number;
  availableGroups: number;
  sides: SideVerdict[];
  junctionObservations: UsedJunctionWitness[];
  witnessGroups: string[];
  ignoredReceipts: IgnoredJunctionReceipt[];
  supplementIssues: JunctionIssue[];
  unconfirmed: GapWindow[];
  combined: CombinedScope | null;
  separateRegions: SeparateRegion[];
}

interface SideData {
  claim: JunctionSideClaim;
  leg: Leg | undefined;
  extent: { from: number; to: number } | null;
  edge: number | null;
  edgeKind: "start" | "end" | null;
  boundarySamples: BoundarySample[];
  boundaryWitnesses: Observation[];
}

function extentOf(leg: Leg): { from: number; to: number } | null {
  if (!leg.samples.length) {
    return null;
  }
  let from = Infinity;
  let to = -Infinity;
  for (const sample of leg.samples) {
    from = Math.min(from, sample.from);
    to = Math.max(to, sample.to);
  }
  return { from, to };
}

function semanticKey(receipt: JunctionReceipt) {
  return JSON.stringify([receipt.observer, receipt.junction ?? null, receipt.sequence ?? null,
    receipt.reference ?? null, receipt.from, receipt.to, receipt.observed, receipt.delivered,
    receipt.state, receipt.leg ?? null, receipt.item ?? null]);
}

function buildSide(
  claim: JunctionSideClaim,
  index: number,
  sessions: readonly Leg[],
  acknowledgments: readonly Observation[],
  pipe: string,
  zone: string | null,
): SideData {
  const leg = sessions.find(item => item.id === claim.leg && item.pipe === pipe);
  const extent = leg ? extentOf(leg) : null;
  const placeholder = {
    claim, leg, extent, edge: null as number | null, edgeKind: null as "start" | "end" | null,
    boundarySamples: [] as BoundarySample[], boundaryWitnesses: [] as Observation[],
  };
  if (!leg || !extent) {
    return placeholder;
  }
  // The facing edge is chosen after the pair is ordered; default to the claim hint.
  const edge = claim.claimedEdge ?? null;
  const boundarySamples: BoundarySample[] = leg.samples
    .filter(sample => edge === null || sample.from === edge || sample.to === edge)
    .map(sample => ({ leg: leg.id, item: sample.item, channel: sample.channel,
      from: sample.from, to: sample.to, span: sample.span }));
  const items = new Set(boundarySamples.map(sample => sample.item));
  const boundaryWitnesses = acknowledgments
    .filter(vote => vote.leg === leg.id && (items.size === 0 || items.has(vote.item)))
    .sort((a, b) => sorted(a.id, b.id));
  return { ...placeholder, boundarySamples, boundaryWitnesses };
}

function toSideVerdict(data: SideData, role: SideVerdict["role"], zone: string | null): SideVerdict {
  const { claim, leg, extent, edge, edgeKind, boundarySamples, boundaryWitnesses } = data;
  return {
    role,
    leg: claim.leg,
    device: leg?.device ?? null,
    pipe: leg?.pipe ?? "",
    status: leg?.status ?? "missing",
    from: extent?.from ?? null,
    to: extent?.to ?? null,
    reference: claim.reference ?? null,
    claimedEdge: claim.claimedEdge ?? null,
    actualEdge: edge,
    edgeKind,
    ready: !!leg && leg.status === "complete" && !!extent && boundarySamples.length > 0,
    boundarySamples,
    boundaryWitnesses,
    region: extent ? { pipe: leg!.pipe, zone, from: extent.from, to: extent.to } : null,
  };
}

interface ClassifiedReceipts {
  used: UsedJunctionWitness[];
  ignored: IgnoredJunctionReceipt[];
  groups: string[];
  obscured: boolean;
  conflicted: boolean;
  duplicateKeys: number;
}

function classifyReceipts(input: AdjudicateInput, targetRef: string | null, point: number | null): ClassifiedReceipts {
  const { claim, cutoff, receipts, observerTeams, observerPipes } = input;
  const conflictPayloads = new Map<string, Set<string>>();
  for (const receipt of receipts) {
    const set = conflictPayloads.get(receipt.key) ?? new Set<string>();
    set.add(semanticKey(receipt));
    conflictPayloads.set(receipt.key, set);
  }
  const conflictKeys = new Set([...conflictPayloads.entries()]
    .filter(([, payloads]) => payloads.size > 1).map(([key]) => key));
  const seenKeys = new Set<string>();
  const used: UsedJunctionWitness[] = [];
  const ignored: IgnoredJunctionReceipt[] = [];
  const teams = new Set<string>();
  let obscured = false;
  let conflicted = false;
  let duplicateKeys = 0;
  const ordered = [...receipts].sort((a, b) =>
    a.delivered - b.delivered || sorted(a.observer, b.observer) || sorted(a.key, b.key));
  for (const receipt of ordered) {
    const ignore = (reason: IgnoredJunctionReceipt["reason"]) => {
      ignored.push({ key: receipt.key, observer: receipt.observer, reason });
    };
    if (receipt.delivered > cutoff) {
      ignore("delivered_after_cutoff");
      continue;
    }
    if (receipt.junction && receipt.junction !== claim.id) {
      ignore("other_junction");
      continue;
    }
    if (observerPipes && !observerPipes.get(receipt.observer)?.includes(claim.pipe)) {
      ignore("observer_scope");
      continue;
    }
    if (!receipt.reference) {
      ignore("missing_reference");
      continue;
    }
    if (targetRef && receipt.reference !== targetRef) {
      ignore("reference_mismatch");
      continue;
    }
    if (point !== null && !(receipt.from <= point && receipt.to >= point)) {
      ignore("outside_junction");
      continue;
    }
    if (conflictKeys.has(receipt.key)) {
      conflicted = true;
      ignore("conflicting_receipt");
      continue;
    }
    if (seenKeys.has(receipt.key)) {
      duplicateKeys++;
      continue;
    }
    seenKeys.add(receipt.key);
    const team = observerTeams?.get(receipt.observer) ?? receipt.team ?? receipt.observer;
    if (receipt.state === "obscured") {
      obscured = true;
    } else {
      teams.add(team);
    }
    used.push({ id: receipt.id ?? receipt.key, observer: receipt.observer, team,
      reference: receipt.reference, from: receipt.from, to: receipt.to,
      delivered: receipt.delivered, state: receipt.state, origin: receipt.origin, span: receipt.span });
  }
  return { used, ignored, groups: [...teams].sort(sorted), obscured, conflicted, duplicateKeys };
}

function regionsFor(verdict: JunctionVerdict): SeparateRegion[] {
  return verdict.sides
    .filter(side => side.region)
    .map(side => ({ junction: verdict.id, pipe: side.pipe, zone: verdict.zone,
      leg: side.leg, from: side.region!.from, to: side.region!.to,
      reference: side.reference, action: "process_separately" as const, reason: verdict.reason }));
}

export function adjudicateJunction(input: AdjudicateInput): JunctionVerdict {
  const { claim, sessions, zones, acknowledgments, cutoff, supplementIssues } = input;
  const zone = claim.zone
    ?? zones.find(item => item.pipe === claim.pipe)?.zone
    ?? null;
  const requiredWitnesses = input.requiredWitnesses ?? claim.requiredWitnesses ?? 1;

  const rawSides = claim.sides.map((sideClaim, index) =>
    buildSide(sideClaim, index, sessions, acknowledgments, claim.pipe, zone));

  const base: JunctionVerdict = {
    id: claim.id, pipe: claim.pipe, zone,
    reference: claim.reference ?? null,
    claimedPosition: claim.at ?? null,
    position: null,
    decision: "separate", status: "separate", verdict: "separate",
    mergeable: false, reason: "segment_missing", reasonCode: "segment_missing",
    requiredWitnesses, availableGroups: 0,
    sides: [], junctionObservations: [], witnessGroups: [],
    ignoredReceipts: [], supplementIssues: [...supplementIssues], unconfirmed: [], combined: null, separateRegions: [],
  };

  // 1. Both signed segments must exist and be complete.
  const missingIndex = rawSides.findIndex(data => !data.leg);
  if (missingIndex !== -1) {
    const sides = rawSides.map((data, index) => toSideVerdict(data, index === 0 ? "first" : "second", zone));
    const verdict: JunctionVerdict = { ...base, sides, reason: "segment_missing", reasonCode: "segment_missing" };
    verdict.separateRegions = regionsFor(verdict);
    return verdict;
  }
  const incomplete = rawSides.some(data => data.leg!.status !== "complete" || !data.extent);
  if (incomplete) {
    const sides = rawSides.map((data, index) => toSideVerdict(data, index === 0 ? "first" : "second", zone));
    const verdict: JunctionVerdict = { ...base, sides, reason: "segment_incomplete", reasonCode: "segment_incomplete" };
    verdict.separateRegions = regionsFor(verdict);
    return verdict;
  }

  // 2. Order the two segments by their actual signed extents and locate the handover edges.
  const [a, b] = rawSides;
  const aFirst = a.extent!.to <= b.extent!.from;
  const ordered = aFirst ? [a, b] : [b, a];
  const [first, second] = ordered;
  const firstEdge = first.extent!.to;
  const secondEdge = second.extent!.from;
  first.edge = firstEdge;
  first.edgeKind = "end";
  second.edge = secondEdge;
  second.edgeKind = "start";
  // Recompute boundary samples against the true facing edges when no claim hint matched.
  for (const [data, edge, kind] of [[first, firstEdge, "end"], [second, secondEdge, "start"]] as const) {
    data.boundarySamples = data.leg!.samples
      .filter(sample => kind === "end" ? sample.to === edge : sample.from === edge)
      .map(sample => ({ leg: data.leg!.id, item: sample.item, channel: sample.channel,
        from: sample.from, to: sample.to, span: sample.span }));
    const items = new Set(data.boundarySamples.map(sample => sample.item));
    data.boundaryWitnesses = acknowledgments
      .filter(vote => vote.leg === data.leg!.id && items.has(vote.item))
      .sort((x, y) => sorted(x.id, y.id));
  }

  const sides = [
    toSideVerdict(first, "first", zone),
    toSideVerdict(second, "second", zone),
  ];

  // 3. Geometry: overlap is not a handover; a positive gap is the one spot neither segment confirms.
  if (firstEdge > secondEdge) {
    const verdict: JunctionVerdict = { ...base, sides, reason: "overlapping_segments", reasonCode: "overlapping_segments" };
    verdict.separateRegions = regionsFor(verdict);
    return verdict;
  }
  if (firstEdge < secondEdge) {
    const gap: GapWindow = { from: firstEdge, to: secondEdge };
    const classified = classifyReceipts(input, claim.reference ?? null, claim.at ?? null);
    const verdict: JunctionVerdict = {
      ...base, sides, position: null, decision: "gap", status: "gap", verdict: "gap",
      reason: "gap_between_segments", reasonCode: "gap_between_segments",
      unconfirmed: [gap],
      junctionObservations: classified.used, witnessGroups: classified.groups,
      availableGroups: classified.groups.length, ignoredReceipts: classified.ignored,
    };
    verdict.separateRegions = regionsFor(verdict);
    return verdict;
  }

  // 4. Numeric endpoints are equal: equality alone never proves the same physical site.
  const position = firstEdge;
  const refA = first.claim.reference ?? null;
  const refB = second.claim.reference ?? null;
  const sideReference = refA && refB && refA === refB ? refA : null;
  const targetRef = claim.reference ?? sideReference;
  const classified = classifyReceipts(input, targetRef, position);

  const finish = (reason: JunctionReason, decision: JunctionDecision = "separate"): JunctionVerdict => {
    const verdict: JunctionVerdict = {
      ...base, sides, position, reference: targetRef,
      decision, status: decision, verdict: decision,
      reason, reasonCode: reason,
      junctionObservations: classified.used, witnessGroups: classified.groups,
      availableGroups: classified.groups.length, ignoredReceipts: classified.ignored,
    };
    verdict.separateRegions = regionsFor(verdict);
    return verdict;
  };

  if (!refA || !refB) {
    return finish("reference_unstated");
  }
  if (refA !== refB) {
    return finish("reference_mismatch");
  }
  if (classified.conflicted) {
    return finish("conflicting_junction_evidence");
  }
  if (classified.obscured) {
    return finish("observation_obscured");
  }
  if (classified.groups.length < requiredWitnesses) {
    // A delivery consisting only of a truncated half record leaves a lexical
    // issue but no usable witness: name that specific failure.
    const hasLexicalFailure = supplementIssues.some(issue =>
      /^format:(tail|quote|utf8|oversize)$/.test(issue.reason));
    if (classified.used.length === 0 && hasLexicalFailure) {
      return finish("junction_receipt_incomplete");
    }
    if (classified.used.length === 0) {
      return finish("missing_junction_observation");
    }
    return finish("insufficient_independent_witnesses");
  }

  // 5. Same physical reference on both sides + sufficient independent junction witnesses.
  const witnessObservers = [...new Set(classified.used.map(witness => witness.observer))].sort(sorted);
  const combined: CombinedScope = {
    pipe: claim.pipe, zone,
    from: first.extent!.from, to: second.extent!.to,
    reference: refA, position,
    witnesses: witnessObservers, teams: classified.groups,
  };
  const merged: JunctionVerdict = {
    ...base, sides, position, reference: refA,
    decision: "continuous", status: "continuous", verdict: "continuous", mergeable: true,
    reason: "continuous", reasonCode: "continuous",
    junctionObservations: classified.used, witnessGroups: classified.groups,
    availableGroups: classified.groups.length, ignoredReceipts: classified.ignored,
    combined, separateRegions: [],
  };
  return merged;
}

/** Aliases for callers that prefer evaluate/judge/decide naming. */
export const evaluateJunction = adjudicateJunction;
export const judgeJunction = adjudicateJunction;
export const decideJunction = adjudicateJunction;
