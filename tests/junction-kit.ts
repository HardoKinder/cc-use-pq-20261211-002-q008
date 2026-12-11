import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { record } from "../src/intake/delimited.js";
import type { Inputs } from "../src/report/audit.js";

export const JUNCTION_ID = "SeamJ";
export const REFERENCE = "REF-7";

export interface WorldOptions {
  /** Up segment ends at 99 while Down starts at 100: a one-unit unconfirmed spot. */
  gap?: boolean;
  zoneWitnesses?: number;
  /** Extra observer authorized only on a second pipe (scope-authorization tests). */
  extraPipe?: boolean;
}

export interface JunctionWorld {
  root: string;
  path: (name: string) => string;
  json: (name: string, data: unknown) => Promise<void>;
  write: (name: string, data: Buffer | string) => Promise<void>;
  input: Inputs;
  scopeDocument: ReturnType<typeof junctionScope>;
  sourcesDocument: { sources: Array<{ channel: string; file: string }> };
  observationRows: Array<Record<string, unknown>>;
  upMeasureBytes: Buffer;
  upImageBytes: Buffer;
  downMeasureBytes: Buffer;
  downImageBytes: Buffer;
  supplementRecord: (observer?: string, reference?: string, from?: number, to?: number, state?: string, seq?: number) => Buffer;
  halfRecord: Buffer;
  close: () => Promise<void>;
}

function junctionScope(witnesses: number, extraPipe: boolean) {
  return {
    format: "survey-scope/1",
    edition: "Junction",
    pipes: [
      { id: "Link", length: 200, zones: [{ zone: "Seam", from: 0, to: 200, witnesses }] },
      ...(extraPipe ? [{ id: "Yard", length: 50, zones: [{ zone: "YardZone", from: 0, to: 50, witnesses: 1 }] }] : []),
    ],
    devices: [
      { device: "CamA", pipes: ["Link"], from: 0, to: 100 },
      { device: "CamB", pipes: ["Link"], from: 0, to: 100 },
      ...(extraPipe ? [{ device: "YardCam", pipes: ["Yard"], from: 0, to: 100 }] : []),
    ],
    observers: [
      { observer: "Ava", team: "Alpha", pipes: ["Link"] },
      { observer: "Ann", team: "Alpha", pipes: ["Link"] },
      { observer: "Ben", team: "Beta", pipes: ["Link"] },
      { observer: "Cy", team: "Gamma", pipes: ["Link"] },
      { observer: "Dee", team: "Delta", pipes: ["Link"] },
      ...(extraPipe ? [{ observer: "Outsider", team: "X", pipes: ["Yard"] }] : []),
    ],
  };
}

function segment(leg: string, device: string, pipe: string, from: number, to: number,
  metricItem: string, imageItem: string) {
  const begin = record(["B", leg, "1", "7", "9", device, pipe]);
  const measure = record(["S", leg, "2", "10", "12", "measurement", metricItem,
    String(from), String(to), "usable", "metric note"]);
  const image = record(["S", leg, "3", "11", "13", "image", imageItem,
    String(from), String(to), "usable", "image 17"]);
  const end = record(["E", leg, "4", "14", "15", "complete"]);
  return { source: Buffer.concat([begin, measure, image, end]), begin, measure, image, end };
}

export function junctionWitness(id: string, observer: string, leg: string, item: string,
  from: number, to: number, delivered = 18) {
  return { id, observer, leg, item, from, to, observed: 15, delivered, state: "confirmed" };
}

export function junctionPacket(archiveChecksum: string, overrides: Record<string, unknown> = {}) {
  return {
    format: "survey-junction-packet/1",
    audit: archiveChecksum,
    cutoff: 22,
    supplement: "junction.log",
    junctions: [{
      id: JUNCTION_ID,
      pipe: "Link",
      zone: "Seam",
      reference: REFERENCE,
      at: 100,
      sides: [
        { leg: "Up", reference: REFERENCE },
        { leg: "Down", reference: REFERENCE },
      ],
    }],
    ...overrides,
  };
}

export async function createJunctionWorld(options: WorldOptions = {}): Promise<JunctionWorld> {
  const { gap = false, zoneWitnesses = 1, extraPipe = false } = options;
  const root = await mkdtemp(join(tmpdir(), "junction-fixture-"));
  const path = (name: string) => join(root, name);
  const json = async (name: string, data: unknown) =>
    writeFile(path(name), JSON.stringify(data));
  const write = async (name: string, data: Buffer | string) =>
    writeFile(path(name), data);

  const upTo = gap ? 99 : 100;
  const downFrom = gap ? 100 : 100;
  const up = segment("Up", "CamA", "Link", 0, upTo, "MetricUp", "ImageUp");
  const down = segment("Down", "CamB", "Link", downFrom, 200, "MetricDown", "ImageDown");
  await write("up.log", up.source);
  await write("down.log", down.source);

  const scopeDocument = junctionScope(zoneWitnesses, extraPipe);
  await json("scope.json", scopeDocument);
  const sourcesDocument = { sources: [
    { channel: "RecA", file: "up.log" },
    { channel: "RecB", file: "down.log" },
  ] };
  await json("sources.json", sourcesDocument);

  const observationRows = [
    junctionWitness("AUpM", "Ava", "Up", "MetricUp", 0, upTo),
    junctionWitness("AUpI", "Ava", "Up", "ImageUp", 0, upTo),
    junctionWitness("BDownM", "Ben", "Down", "MetricDown", downFrom, 200),
    junctionWitness("BDownI", "Ben", "Down", "ImageDown", downFrom, 200),
  ];
  await json("observations.json", { observations: observationRows });

  const supplementRecord = (observer = "Cy", reference = REFERENCE, from = 99, to = 101,
    state = "confirmed", seq = 1) =>
    record(["J", JUNCTION_ID, String(seq), "19", "21", observer, reference,
      String(from), String(to), state]);
  // A delivery cut after the distance start field: no terminator -> tail error only.
  const halfRecord = Buffer.from(`J;${JUNCTION_ID};1;19;21;Cy;${REFERENCE};99;10`);
  await write("junction.log", supplementRecord());

  const input: Inputs = {
    scope: path("scope.json"),
    sources: path("sources.json"),
    observations: path("observations.json"),
    width: 512,
  };

  return {
    root, path, json, write, input, scopeDocument, sourcesDocument, observationRows,
    upMeasureBytes: up.measure, upImageBytes: up.image,
    downMeasureBytes: down.measure, downImageBytes: down.image,
    supplementRecord, halfRecord,
    close: () => rm(root, { recursive: true, force: true }),
  };
}
