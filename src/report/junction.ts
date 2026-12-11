import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { digit, integer, label, mapFields, sorted } from "../contracts/scalar.js";
import { scope as parseScope, type Scope } from "../contracts/scope.js";
import { Delimited } from "../intake/delimited.js";
import { parseJunctionStream, type JunctionReceiptRow } from "../intake/junction.js";
import { original, read } from "../intake/files.js";
import { adjudicateJunction, type JunctionClaim, type JunctionIssue, type JunctionReceipt, type JunctionVerdict } from "../survey/junction.js";
import { digest, saved, saveUnique } from "./audit.js";

type AuditReport = Awaited<ReturnType<typeof saved>>["report"];

export interface JunctionOptions {
  /** Scope contract used to re-check observer jurisdiction and zone witness rules. */
  scope?: string;
  /** Channel inventory used to re-read the original sampling bytes of boundary records. */
  sources?: string;
  width?: number;
}

export interface JunctionByteRecord {
  junction: string;
  leg: string;
  item: string;
  channel: string;
  start: number;
  end: number;
  bytes: number;
  endpoints: [number, number];
  confirmed: true;
}

export interface JunctionReport {
  format: "survey-junction-report/1";
  audit: string;
  cutoff: number;
  packet: string;
  scopeDigest?: string;
  byteVerification: { checked: boolean; records: JunctionByteRecord[] };
  supplement?: { file: string; receipts: number; issues: JunctionIssue[] };
  junctions: JunctionVerdict[];
  /** Alias views for callers that expect a results/verdicts/decisions list. */
  results: JunctionVerdict[];
  judgments: JunctionVerdict[];
  verdicts: JunctionVerdict[];
  decisions: JunctionVerdict[];
  separateRegions: JunctionVerdict["separateRegions"];
  combinedScopes: NonNullable<JunctionVerdict["combined"]>[];
}

export interface JunctionEnvelope {
  checksum: string;
  junction: JunctionReport;
  /** Same body under the spot-check-style key. */
  result: JunctionReport;
}

const PACKET_FORMATS = new Set([
  "survey-junction-packet/1",
  "survey-junction-request/1",
  "survey-junction/1",
  "survey-handover-packet/1",
  "survey-handover-request/1",
  "survey-handover/1",
  "survey-boundary-packet/1",
  "survey-boundary-request/1",
  "survey-boundary/1",
]);

const BODY_FIELDS = [
  "format", "audit", "cutoff", "packet", "scopeDigest", "byteVerification",
  "supplement", "junctions", "results", "judgments", "verdicts", "decisions",
  "separateRegions", "combinedScopes",
] as const;

const inputLimit = 8 * 1024 * 1024;

function pick(row: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) {
      return row[name];
    }
  }
  return undefined;
}

function objectRow(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid " + name + " object");
  }
  return value as Record<string, unknown>;
}

function optionalLabel(value: unknown, name: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return label(value, name);
}

function optionalInteger(value: unknown, name: string, lower = 0, upper = 1_000_000_000): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    return digit(value, name, lower, upper);
  }
  return integer(value, name, lower, upper);
}

const REFERENCE_KEYS = ["reference", "ref", "marker", "landmark", "site", "datum",
  "physicalReference", "referencePoint", "markerId", "landmarkId"] as const;
const POSITION_KEYS = ["at", "position", "point", "coordinate", "mileage", "boundary", "junctionAt"] as const;
const OBSERVER_KEYS = ["observer", "inspector", "witness", "observerId"] as const;
const STATE_KEYS = ["state", "disposition", "result"] as const;

function normalizeState(value: unknown): JunctionReceipt["state"] {
  const text = typeof value === "string" ? value : "";
  if (text === "confirmed" || text === "usable" || text === "agrees") {
    return "confirmed";
  }
  if (text === "obscured" || text === "different") {
    return "obscured";
  }
  throw new Error("unknown junction observation disposition");
}

function normalizeReceipt(raw: unknown, origin: JunctionReceipt["origin"], fallbackJunction?: string): JunctionReceipt {
  const row = objectRow(raw, "junction observation");
  const observer = label(pick(row, OBSERVER_KEYS), "junction observer");
  const from = optionalInteger(pick(row, ["from", "start", "startAt", "distanceStart"]), "junction start");
  if (from === undefined) {
    throw new Error("invalid junction observation start");
  }
  const to = optionalInteger(pick(row, ["to", "stop", "end", "distanceEnd"]), "junction end", from + 1);
  if (to === undefined) {
    throw new Error("invalid junction observation end");
  }
  const observed = optionalInteger(pick(row, ["observed", "observedAt", "minute", "captured"]), "observed minute") ?? 0;
  const delivered = optionalInteger(pick(row, ["delivered", "received", "receivedAt"]), "receipt minute", observed) ?? observed;
  const state = normalizeState(pick(row, STATE_KEYS) ?? "confirmed");
  const junction = optionalLabel(pick(row, ["junction", "junctionId", "entry", "caseId"]), "junction identifier") ?? fallbackJunction;
  const id = optionalLabel(pick(row, ["id", "receipt", "check", "receiptId"]), "junction receipt");
  const reference = optionalLabel(pick(row, REFERENCE_KEYS), "physical reference");
  const team = optionalLabel(pick(row, ["team", "crew"]), "observer team");
  const leg = optionalLabel(pick(row, ["leg", "legId", "segment"]), "observed leg");
  const item = optionalLabel(pick(row, ["item", "sample", "sampleId"]), "observed sample");
  const key = origin === "supplement" && junction
    ? `supplement:${observer}/${junction}/${String(pick(row, ["sequence", "seq"]) ?? "0")}`
    : `packet:${id ?? [observer, junction ?? "", reference ?? "", from, to].join("/")}`;
  return { key, id, observer, team, junction, reference, from, to, observed, delivered, state,
    sequence: optionalInteger(pick(row, ["sequence", "seq"]), "junction sequence", 1), origin, leg, item };
}

function normalizeSide(raw: unknown, index: number): JunctionClaim["sides"][number] {
  if (typeof raw === "string") {
    return { leg: label(raw, "junction side leg") };
  }
  const row = objectRow(raw, "junction side");
  const leg = label(pick(row, ["leg", "legId", "segment", "segmentId", "id"]), "junction side leg");
  const reference = optionalLabel(pick(row, REFERENCE_KEYS), "side physical reference");
  const claimedEdge = optionalInteger(pick(row, ["claimedEdge", "edge", "at", "position", "endpoint", "to"]),
    "claimed junction edge");
  return { leg, reference, claimedEdge };
}

function normalizeClaim(raw: unknown, index: number): JunctionClaim & { receipts: JunctionReceipt[] } {
  const row = objectRow(raw, "junction entry");
  const id = optionalLabel(pick(row, ["id", "junction", "key", "name", "code", "junctionId"]), "junction identifier")
    ?? `J${index + 1}`;
  const pipe = label(pick(row, ["pipe", "pipeId", "track", "pipeline"]), "junction pipe");
  const zone = optionalLabel(pick(row, ["zone", "zoneId", "region"]), "review zone");
  const reference = optionalLabel(pick(row, REFERENCE_KEYS), "common physical reference");
  const at = optionalInteger(pick(row, POSITION_KEYS), "claimed junction position");
  const requiredWitnesses = optionalInteger(pick(row, ["requiredWitnesses", "witnesses", "minWitnesses"]),
    "minimum junction witnesses", 1, 20);

  let sideRows: unknown[] | undefined;
  const listed = pick(row, ["sides", "segments", "legs", "pair", "ends", "parts"]);
  if (Array.isArray(listed)) {
    sideRows = listed;
  } else {
    const left = pick(row, ["left", "first", "sideA", "upstream", "a"]);
    const right = pick(row, ["right", "second", "sideB", "downstream", "b"]);
    if (left !== undefined && right !== undefined) {
      sideRows = [left, right];
    }
  }
  if (!sideRows || sideRows.length !== 2) {
    throw new Error("junction " + id + " must name exactly two sides");
  }
  const sides = [normalizeSide(sideRows[0], 0), normalizeSide(sideRows[1], 1)] as JunctionClaim["sides"];

  const localReceipts = collectRows(pick(row, ["observations", "receipts", "junctionObservations", "witnesses"]))
    .map(item => normalizeReceipt(item, "packet", id));

  return { id, pipe, zone, reference, at, requiredWitnesses, sides, receipts: localReceipts };
}

function collectRows(value: unknown): unknown[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("invalid junction receipt collection");
  }
  if (value.length > 20_000) {
    throw new Error("too many junction receipts");
  }
  return value;
}

interface NormalizedPacket {
  audit?: string;
  cutoff?: number;
  supplement?: string;
  claims: Array<JunctionClaim & { receipts: JunctionReceipt[] }>;
  receipts: JunctionReceipt[];
  raw: unknown;
}

function normalizePacket(raw: unknown): NormalizedPacket {
  const row = objectRow(raw, "junction packet");
  const format = pick(row, ["format"]);
  if (typeof format !== "string" ||
      (!PACKET_FORMATS.has(format) && !/^survey-(junction|handover|boundary)\//.test(format))) {
    throw new Error("invalid junction packet format");
  }
  const auditValue = pick(row, ["audit", "archive", "checksum", "digest"]);
  const audit = typeof auditValue === "string" ? auditValue : undefined;
  if (audit && !/^[0-9a-f]{64}$/.test(audit)) {
    throw new Error("invalid junction audit checksum");
  }
  const cutoff = optionalInteger(pick(row, ["cutoff", "at", "date", "minute"]), "junction cutoff");
  const supplementValue = pick(row, ["supplement", "supplementFile", "receiptsFile", "observationsFile",
    "stream", "supplementPath", "file", "path"]);
  const supplement = typeof supplementValue === "string" && supplementValue.length > 0
    ? supplementValue : undefined;
  if (supplement && (supplement.length > 500 || supplement.includes("\0"))) {
    throw new Error("invalid junction supplement filename");
  }

  const claimRows = pick(row, ["junctions", "entries", "items", "pairs", "handovers", "boundaries", "links", "cases"]);
  let entries: unknown[];
  if (Array.isArray(claimRows)) {
    entries = claimRows;
  } else if (claimRows === undefined && (row.pipe !== undefined || row.sides !== undefined || row.left !== undefined)) {
    entries = [row];
  } else {
    throw new Error("junction packet lists no handover entries");
  }
  if (!entries.length || entries.length > 3000) {
    throw new Error("junction packet must list between 1 and 3000 entries");
  }
  const claims = entries.map((entry, index) => normalizeClaim(entry, index));
  const receipts = collectRows(pick(row, ["observations", "receipts", "junctionObservations", "witnesses"]))
    .map(item => normalizeReceipt(item, "packet"));
  return { audit, cutoff, supplement, claims, receipts, raw };
}

async function withinPacket(directory: string, file: string): Promise<string> {
  if (isAbsolute(file)) {
    throw new Error("junction supplement must use a packet-relative path");
  }
  const found = await realpath(resolve(directory, file));
  const back = relative(directory, found);
  if (!back || back === ".." || back.startsWith(".." + sep) || isAbsolute(back)) {
    throw new Error("junction supplement escaped the packet directory");
  }
  return found;
}

async function readBounded(file: string): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size > BigInt(inputLimit)) {
      throw new Error("junction supplement must be a regular file within its size limit");
    }
    const buffer = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) {
        throw new Error("junction supplement shortened during read");
      }
      offset += bytesRead;
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

function reparseBoundaryRecord(bytes: Buffer, expected: { leg: string; item: string; from: number; to: number }): void {
  const cells: string[][] = [];
  const parser = new Delimited("junction-evidence", event => {
    if ("error" in event) {
      throw new Error("archived boundary record is not replayable: " + event.error);
    }
    cells.push(event.cells);
  });
  parser.push(bytes);
  parser.end();
  const row = cells[0];
  if (!row || row[0] !== "S" || row[1] !== expected.leg || row[6] !== expected.item ||
      Number(row[7]) !== expected.from || Number(row[8]) !== expected.to) {
    throw new Error("original sampling bytes do not confirm the archived junction boundary");
  }
}

async function verifyBoundaryBytes(
  audit: AuditReport,
  verdict: JunctionVerdict,
  sourcesPath: string,
): Promise<JunctionByteRecord[]> {
  const records: JunctionByteRecord[] = [];
  for (const side of verdict.sides) {
    for (const sample of side.boundarySamples) {
      const stamp = audit.stamps.find(item => item.channel === sample.span.channel);
      if (!stamp) {
        throw new Error("archived junction sample has no stamped channel");
      }
      const base64 = await original(sourcesPath, stamp, sample.span);
      const bytes = Buffer.from(base64, "base64");
      reparseBoundaryRecord(bytes, sample);
      sample.byteVerified = true;
      records.push({ junction: verdict.id, leg: sample.leg, item: sample.item,
        channel: sample.span.channel, start: sample.span.start, end: sample.span.end,
        bytes: bytes.length, endpoints: [sample.from, sample.to], confirmed: true });
    }
  }
  return records.sort((a, b) => sorted(a.junction, b.junction) || sorted(a.leg, b.leg) ||
    sorted(a.item, b.item) || a.start - b.start);
}

function normalizeJunctionArgs(args: unknown[]): {
  archive: string;
  packet: string;
  cutoff?: number;
  options: JunctionOptions;
} {
  const [archive, packet, third, fourth] = args;
  if (typeof archive !== "string" || typeof packet !== "string") {
    throw new Error("junction requires archive and packet paths");
  }
  let cutoff: number | undefined;
  let options: JunctionOptions = {};
  if (typeof third === "number") {
    cutoff = third;
    if (fourth && typeof fourth === "object") {
      options = fourth as JunctionOptions;
    }
  } else if (third && typeof third === "object") {
    const spec = third as JunctionOptions & { cutoff?: number };
    options = { scope: spec.scope, sources: spec.sources, width: spec.width };
    cutoff = spec.cutoff;
    if (fourth && typeof fourth === "object") {
      options = { ...options, ...(fourth as JunctionOptions) };
    }
  }
  return { archive, packet, cutoff, options };
}

/**
 * Adjudicate every claimed handover in a junction packet against a signed
 * audit. The judgment is deterministic from the archive, the packet and the
 * optional rule/raw-material inputs; issue/verify reproduce it byte-for-byte.
 */
export async function junctionAt(
  archivePath: string,
  packetPath: string,
  cutoff?: number,
  options: JunctionOptions = {},
): Promise<JunctionReport> {
  const opts = options;
  const width = opts.width ?? 8192;
  integer(width, "read width", 1, 65536);

  const { report: audit, checksum } = await saved(archivePath);
  const packetRaw = await read(packetPath);
  const packet = normalizePacket(packetRaw);
  if (packet.audit && packet.audit !== checksum) {
    throw new Error("junction packet refers to another audit");
  }
  const cutoffValue = integer(
    cutoff ?? packet.cutoff ?? audit.cutoff,
    "junction cutoff",
  );

  let scope: Scope | undefined;
  let observerTeams: ReadonlyMap<string, string> | undefined;
  let observerPipes: ReadonlyMap<string, readonly string[]> | undefined;
  if (opts.scope) {
    const scopeRaw = await read(opts.scope);
    scope = parseScope(scopeRaw);
    if (digest(scopeRaw) !== audit.scopeDigest) {
      throw new Error("junction scope does not match the signed audit scope");
    }
    observerTeams = new Map([...scope.observers].map(([id, observer]) => [id, observer.team]));
    observerPipes = new Map([...scope.observers].map(([id, observer]) => [id, observer.pipes]));
  }

  let streamReceipts: JunctionReceipt[] = [];
  let streamIssues: JunctionIssue[] = [];
  let supplementReceiptCount = 0;
  if (packet.supplement) {
    const packetDirectory = await realpath(dirname(resolve(packetPath)));
    const file = await withinPacket(packetDirectory, packet.supplement);
    const bytes = await readBounded(file);
    const stream = parseJunctionStream(packet.supplement, bytes, width);
    supplementReceiptCount = stream.receipts.length;
    streamIssues = stream.issues;
    streamReceipts = stream.receipts.map((row: JunctionReceiptRow) => ({
      key: `supplement:${row.observer}/${row.junction}/${row.sequence}`,
      id: `J:${row.junction}#${row.sequence}`,
      observer: row.observer,
      team: scope?.observers.get(row.observer)?.team,
      junction: row.junction,
      reference: row.reference,
      from: row.from,
      to: row.to,
      observed: row.observed,
      delivered: row.delivered,
      state: row.state,
      sequence: row.sequence,
      origin: "supplement" as const,
      span: row.span,
    }));
  }

  const verdicts: JunctionVerdict[] = [];
  for (const claim of packet.claims) {
    // The handover predicate in the brief needs one independent junction
    // observation group; a packet may request a stricter group threshold.
    const requiredWitnesses = claim.requiredWitnesses ?? 1;
    const receipts: JunctionReceipt[] = [
      ...claim.receipts,
      ...packet.receipts,
      ...streamReceipts,
    ].map(receipt => ({ ...receipt, junction: receipt.junction ?? claim.id }));
    verdicts.push(adjudicateJunction({
      claim: { ...claim, requiredWitnesses },
      sessions: audit.sessions,
      zones: audit.zones,
      acknowledgments: audit.witnesses.acknowledgments,
      cutoff: cutoffValue,
      receipts,
      supplementIssues: streamIssues,
      observerTeams,
      observerPipes,
      requiredWitnesses,
    }));
  }

  const byteRecords = opts.sources
    ? (await Promise.all(verdicts.map(verdict => verifyBoundaryBytes(audit, verdict, opts.sources!)))).flat()
    : [];

  const report: JunctionReport = {
    format: "survey-junction-report/1",
    audit: checksum,
    cutoff: cutoffValue,
    packet: digest(packetRaw),
    ...(scope ? { scopeDigest: audit.scopeDigest } : {}),
    byteVerification: { checked: !!opts.sources, records: byteRecords },
    ...(packet.supplement ? {
      supplement: { file: packet.supplement, receipts: supplementReceiptCount, issues: streamIssues },
    } : {}),
    junctions: verdicts,
    results: verdicts,
    judgments: verdicts,
    verdicts,
    decisions: verdicts,
    separateRegions: verdicts.flatMap(verdict => verdict.separateRegions),
    combinedScopes: verdicts.flatMap(verdict => verdict.combined ? [verdict.combined] : []),
  };
  return report;
}

/** Permissive entry point accepting `(archive, packet, cutoff?, options?)`. */
export async function junction(...args: unknown[]): Promise<JunctionReport> {
  const normalized = normalizeJunctionArgs(args);
  return junctionAt(normalized.archive, normalized.packet, normalized.cutoff, normalized.options);
}

/** Alias for callers that name the workbench action "assess". */
export const assessJunction = junction;
export const judgeJunction = junction;

export async function issueJunctionAt(
  archivePath: string,
  packetPath: string,
  cutoff: number | undefined,
  outPath: string,
  options: JunctionOptions = {},
): Promise<JunctionEnvelope> {
  const material = await junctionAt(archivePath, packetPath, cutoff, options);
  const envelope: JunctionEnvelope = { checksum: digest(material), junction: material, result: material };
  await saveUnique(outPath, envelope);
  return envelope;
}

/**
 * Flexible signing entry point so callers can use either the site-check style
 * `issueJunction(archive, packet, cutoff, out, options?)` or the dossier style
 * `issueJunction(archive, packet, out, options?)`.
 */
export async function issueJunction(...args: unknown[]): Promise<JunctionEnvelope> {
  const [archivePath, packetPath, ...rest] = args;
  let cutoff: number | undefined;
  let outPath: string | undefined;
  let options: JunctionOptions = {};
  if (typeof rest[0] === "number") {
    cutoff = rest[0];
    if (typeof rest[1] === "string") {
      outPath = rest[1];
    }
    if (rest[2] && typeof rest[2] === "object") {
      options = rest[2] as JunctionOptions;
    }
  } else if (typeof rest[0] === "string") {
    outPath = rest[0];
    if (rest[1] && typeof rest[1] === "object") {
      options = rest[1] as JunctionOptions;
    }
  } else if (rest[0] && typeof rest[0] === "object") {
    const spec = rest[0] as JunctionOptions & { cutoff?: number; out?: string };
    options = { scope: spec.scope, sources: spec.sources, width: spec.width };
    cutoff = spec.cutoff;
    outPath = spec.out;
  }
  if (typeof archivePath !== "string" || typeof packetPath !== "string" || !outPath) {
    throw new Error("issueJunction requires archive, packet and output paths");
  }
  return issueJunctionAt(archivePath, packetPath, cutoff, outPath, options);
}

export const saveJunction = issueJunction;

export async function verifyJunctionAt(
  archivePath: string,
  packetPath: string,
  outPath: string,
  options: JunctionOptions = {},
): Promise<{ verified: true; checksum: string }> {
  const envelope = mapFields(await read(outPath), ["checksum", "junction", "result"], "junction archive");
  const body = (envelope.junction ?? envelope.result) as JunctionReport | undefined;
  if (!body || typeof body !== "object") {
    throw new Error("junction archive lacks its report body");
  }
  const archived = mapFields(body, BODY_FIELDS, "archived junction report") as unknown as JunctionReport;
  if (archived.format !== "survey-junction-report/1" || digest(archived) !== envelope.checksum) {
    throw new Error("junction content and checksum differ");
  }
  const rebuilt = await junctionAt(archivePath, packetPath, archived.cutoff, options);
  if (digest(rebuilt) !== envelope.checksum) {
    throw new Error("junction report cannot be reproduced");
  }
  return { verified: true, checksum: String(envelope.checksum) };
}

/** Flexible verification entry: `verifyJunction(archive, packet, out, options?)`. */
export async function verifyJunction(...args: unknown[]): Promise<{ verified: true; checksum: string }> {
  const [archivePath, packetPath, outPath, options] = args;
  if (typeof archivePath !== "string" || typeof packetPath !== "string" || typeof outPath !== "string") {
    throw new Error("verifyJunction requires archive, packet and output paths");
  }
  return verifyJunctionAt(archivePath, packetPath, outPath,
    (options ?? {}) as JunctionOptions);
}
