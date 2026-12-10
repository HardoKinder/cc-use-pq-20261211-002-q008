import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { save } from "../src/report/audit.js";
import { dossier, issueDossier } from "../src/report/dossier.js";
import { junctionEvidence, junctionReport } from "../src/report/junction.js";
import { contract, fixture, sampling, witness, type Sample } from "./fixtures.js";

type Coverage = { leg: string; pipe: string; device: string; from: number; to: number };
type Receipt = ReturnType<typeof witness>;

function twoLegs(overrides: Partial<Sample>[] = []) {
  const defaults: Sample[] = [
    { leg: "Alpha", device: "Scout", pipe: "PipeA", from: 0, to: 50 },
    { leg: "Beta", device: "Probe", pipe: "PipeA", from: 50, to: 100 },
  ];
  return defaults.map((row, index) => sampling({ ...row, ...overrides[index] }));
}

async function build(t: { after: (fn: () => Promise<void>) => void },
    sources: Array<{ channel: string; log: Buffer }>, receipts: Receipt[],
    zones = [{ zone: "Arch", from: 0, to: 100, witnesses: 1 }]) {
  const f = await fixture();
  t.after(f.close);
  const rules = contract();
  rules.pipes = [{ id: "PipeA", length: 120, zones }];
  rules.devices = [
    { device: "Scout", pipes: ["PipeA"], from: 0, to: 25 },
    { device: "Probe", pipes: ["PipeA"], from: 0, to: 25 },
  ];
  rules.observers = [
    { observer: "Glass", team: "Blue", pipes: ["PipeA"] },
    { observer: "Mirror", team: "Blue", pipes: ["PipeA"] },
    { observer: "Quartz", team: "Gold", pipes: ["PipeA"] },
    { observer: "Stone", team: "Grey", pipes: ["PipeA"] },
    { observer: "Slate", team: "Grey", pipes: ["PipeA"] },
  ];
  const inventory = [];
  for (const [index, source] of sources.entries()) {
    await writeFile(f.path("leg" + index + ".log"), source.log);
    inventory.push({ channel: source.channel, file: "leg" + index + ".log" });
  }
  await f.json("scope.json", rules);
  await f.json("sources.json", { sources: inventory });
  await f.json("observations.json", { observations: receipts });
  return { f, input: f.input };
}

function base(routes: Coverage[]) {
  const rows: Receipt[] = [];
  const observers = [["Glass", "Quartz"], ["Mirror", "Slate"]];
  for (const [index, row] of routes.entries()) {
    const [metric, image] = observers[index % observers.length];
    rows.push(witness("M" + row.leg, row.leg, "Metric", metric, row.from, row.to));
    rows.push(witness("I" + row.leg, row.leg, "Image", image, row.from, row.to));
  }
  return rows;
}

const alpha: Coverage = { leg: "Alpha", pipe: "PipeA", device: "Scout", from: 0, to: 50 };
const beta: Coverage = { leg: "Beta", pipe: "PipeA", device: "Probe", from: 50, to: 100 };

test("a junction is continuous only with one independent observation reaching both cited sides", async t => {
  const legs = twoLegs();
  const rows = base([alpha, beta]);
  rows.push(witness("BridgeLeft", "Alpha", "Metric", "Stone", 0, 50));
  rows.push(witness("BridgeRight", "Beta", "Metric", "Stone", 50, 100));
  const { f } = await build(t, [{ channel: "RecorderA", log: legs[0].source },
    { channel: "RecorderB", log: legs[1].source }], rows);
  const archive = f.path("audit.json");
  await save(f.input, 18, archive);
  const state = await junctionReport(archive);
  assert.deepEqual(state.junctions.map(row => [row.pipe, row.zone, row.at, row.state]), [["PipeA", "Arch", 50, "confirmed"]]);
  assert.deepEqual(state.junctions[0].links.map(link => [link.observer, link.left.item, link.right.item]),
    [["Stone", "Metric", "Metric"]]);
  assert.deepEqual(state.separate, []);
});

test("a half record that only reaches one side leaves the two ranges apart", async t => {
  const legs = twoLegs();
  const rows = base([alpha, beta]);
  rows.push(witness("HalfLeft", "Alpha", "Metric", "Stone", 0, 50));
  const { f } = await build(t, [{ channel: "RecorderA", log: legs[0].source },
    { channel: "RecorderB", log: legs[1].source }], rows);
  await save(f.input, 18, f.path("audit.json"));
  const state = await junctionReport(f.path("audit.json"));
  assert.equal(state.junctions[0].state, "unconfirmed");
  assert.deepEqual(state.junctions[0].links, []);
  assert.deepEqual(state.junctions[0].attempts.map(row => [row.observer, row.reason]),
    [["Glass", "one_sided"], ["Mirror", "one_sided"], ["Quartz", "one_sided"],
      ["Slate", "one_sided"], ["Stone", "one_sided"]]);
  assert.deepEqual(state.separate, [{ pipe: "PipeA", zone: "Arch", at: 50,
    left: { from: 0, to: 50 }, right: { from: 50, to: 100 } }]);
});

test("a receipt that stops at the junction number is only half a record", async t => {
  const legs = twoLegs();
  const rows = base([alpha, beta]);
  rows.push(witness("StopsShort", "Alpha", "Metric", "Stone", 0, 49));
  rows.push(witness("BridgeRight", "Beta", "Metric", "Stone", 50, 100));
  const { f } = await build(t, [{ channel: "RecorderA", log: legs[0].source },
    { channel: "RecorderB", log: legs[1].source }], rows);
  await save(f.input, 18, f.path("audit.json"));
  const state = await junctionReport(f.path("audit.json"));
  assert.equal(state.junctions[0].state, "unconfirmed");
  assert.deepEqual(state.junctions[0].attempts.filter(row => row.observer === "Stone")
    .map(row => [row.reason, row.from, row.to]), [["short_of_junction", 0, 49], ["one_sided", 50, 100]]);
});

test("a junction within one selected interval does not block the separately signed halves", async t => {
  const legs = twoLegs();
  const { f, input } = await build(t, [{ channel: "RecorderA", log: legs[0].source },
    { channel: "RecorderB", log: legs[1].source }], base([alpha, beta]));
  const archive = f.path("audit.json");
  const staged = await save(input, 18, archive);
  const selection = { format: "survey-dossier-selection/1", purpose: "Split", archive: staged.checksum,
    cutoff: 19, pieces: [{ pipe: "PipeA", zone: "Arch", from: 0, to: 50 },
      { pipe: "PipeA", zone: "Arch", from: 50, to: 100 }] };
  await f.json("selection.json", selection);
  const material = await dossier(archive, f.path("selection.json"));
  assert.deepEqual(material.fulfilled.map(row => [row.from, row.to]), [[0, 50], [50, 100]]);
  assert.deepEqual(material.gaps, []);
  assert.deepEqual(material.separate, []);
});

test("equal numbers alone cannot pass as continuous in a newly issued dossier", async t => {
  const legs = twoLegs();
  const { f, input } = await build(t, [{ channel: "RecorderA", log: legs[0].source },
    { channel: "RecorderB", log: legs[1].source }], base([alpha, beta]));
  const archive = f.path("audit.json");
  const staged = await save(input, 18, archive);
  const selection = { format: "survey-dossier-selection/1", purpose: "Merge", archive: staged.checksum,
    cutoff: 19, pieces: [{ pipe: "PipeA", zone: "Arch", from: 0, to: 100 }] };
  await f.json("selection.json", selection);
  const output = await issueDossier(archive, f.path("selection.json"), f.path("dossier.json"));
  assert.deepEqual(output.material.fulfilled, []);
  assert.deepEqual(output.material.gaps.map(row => [row.reason, row.junctions]), [["unconfirmed_junction", [50]]]);
  assert.deepEqual(output.material.separate, [{ pipe: "PipeA", zone: "Arch", at: 50,
    left: { from: 0, to: 50 }, right: { from: 50, to: 100 } }]);
  assert.deepEqual(output.material.stamps.map(stamp => stamp.channel), ["RecorderA", "RecorderB"]);
  const single = { ...selection, pieces: [{ pipe: "PipeA", zone: "Arch", from: 0, to: 50 }] };
  await f.json("selection.json", single);
  const partial = await dossier(archive, f.path("selection.json"));
  assert.deepEqual(partial.fulfilled.map(row => [row.from, row.to]), [[0, 50]]);
});

test("junction evidence ties the handover to the exact original records", async t => {
  const legs = twoLegs();
  const rows = base([alpha, beta]);
  rows.push(witness("BridgeLeft", "Alpha", "Metric", "Stone", 0, 50));
  rows.push(witness("BridgeRight", "Beta", "Metric", "Stone", 50, 100));
  const { f, input } = await build(t, [{ channel: "First", log: legs[0].source },
    { channel: "Second", log: legs[1].source }], rows);
  await save(input, 18, f.path("audit.json"));
  const material = await junctionEvidence(f.path("audit.json"), f.path("sources.json"));
  assert.equal(material.junctions[0].state, "confirmed");
  const first = material.originals.find(row => row.channel === "First" && row.base64 === legs[0].measure.toString("base64"));
  assert.ok(first, "the original measurement record is returned");
  const image = material.originals.find(row => row.channel === "First" &&
    Buffer.from(row.base64, "base64").equals(legs[0].image));
  assert.ok(image, "the original image record is returned");
});
