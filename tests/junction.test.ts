import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { digest, evidence, save, saved, verify } from "../src/report/audit.js";
import {
  issueJunction,
  junction,
  verifyJunction,
} from "../src/report/junction.js";
import { handover, verifyHandover } from "../src/report/handover.js";
import { parseJunctionStream } from "../src/intake/junction.js";
import { record } from "../src/intake/delimited.js";
import {
  createJunctionWorld,
  junctionPacket,
  JUNCTION_ID,
  REFERENCE,
} from "./junction-kit.js";

async function signedWorld(options?: Parameters<typeof createJunctionWorld>[0]) {
  const world = await createJunctionWorld(options);
  const archive = world.path("audit.json");
  const staged = await save(world.input, 18, archive);
  const packet = world.path("junction.json");
  await world.json("junction.json", junctionPacket(staged.checksum));
  return { world, archive, packet, checksum: staged.checksum };
}

test("two device segments merge only with the same reference and an independent junction witness", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);

  const ruleOptions = { scope: world.input.scope };
  const report = await junction(archive, packet, 22, ruleOptions);
  assert.equal(report.format, "survey-junction-report/1");
  const verdict = report.junctions[0];
  assert.equal(verdict.decision, "continuous");
  assert.equal(verdict.status, "continuous");
  assert.equal(verdict.verdict, "continuous");
  assert.equal(verdict.mergeable, true);
  assert.equal(verdict.reason, "continuous");
  assert.equal(verdict.position, 100);
  assert.equal(verdict.reference, REFERENCE);
  assert.deepEqual(verdict.sides.map(side => [side.role, side.leg, side.device, side.from, side.to, side.actualEdge]), [
    ["first", "Up", "CamA", 0, 100, 100],
    ["second", "Down", "CamB", 100, 200, 100],
  ]);
  assert.deepEqual(verdict.sides[0].boundarySamples.map(s => s.item).sort(), ["ImageUp", "MetricUp"]);
  assert.deepEqual(verdict.sides[1].boundarySamples.map(s => s.item).sort(), ["ImageDown", "MetricDown"]);
  assert.deepEqual(verdict.junctionObservations.map(w => [w.observer, w.team, w.reference, w.from, w.to]), [
    ["Cy", "Gamma", REFERENCE, 99, 101],
  ]);
  assert.deepEqual(verdict.witnessGroups, ["Gamma"]);
  assert.equal(verdict.availableGroups, 1);
  assert.deepEqual(verdict.combined, {
    pipe: "Link", zone: "Seam", from: 0, to: 200, reference: REFERENCE, position: 100,
    witnesses: ["Cy"], teams: ["Gamma"],
  });
  assert.deepEqual(report.combinedScopes, [verdict.combined]);
  assert.deepEqual(report.separateRegions, []);

  // Without the scope contract the same delivery is judged by observer identity alone.
  const bare = await junction(archive, packet, 22);
  assert.equal(bare.junctions[0].decision, "continuous");
  assert.deepEqual(bare.junctions[0].witnessGroups, ["Cy"]);

  // Sign and re-verify the new handover material with the same rule inputs.
  const out = world.path("junction-signed.json");
  const envelope = await issueJunction(archive, packet, 22, out, ruleOptions);
  assert.equal(envelope.checksum, digest(envelope.junction));
  assert.equal(envelope.junction, envelope.result);
  assert.equal(envelope.result.junctions[0].decision, "continuous");
  const checked = await verifyJunction(archive, packet, out, ruleOptions);
  assert.equal(checked.verified, true);
  assert.equal(checked.checksum, envelope.checksum);

  // The same judgment is reachable under the handover vocabulary.
  const alias = await handover(archive, packet, 22, ruleOptions);
  assert.equal(alias.junctions[0].decision, "continuous");
  assert.equal((await verifyHandover(archive, packet, out, ruleOptions)).verified, true);

  // Already-signed single-segment materials still replay against the original bytes.
  assert.equal((await verify(world.input, archive)).verified, true);
  const original = await evidence(archive, world.input.sources, "Up", "MetricUp");
  assert.deepEqual(Buffer.from(original.originalBase64, "base64"), world.upMeasureBytes);
  const down = await evidence(archive, world.input.sources, "Down", "ImageDown");
  assert.deepEqual(Buffer.from(down.originalBase64, "base64"), world.downImageBytes);
});

test("original sampling bytes independently confirm the actual junction endpoints", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  const report = await junction(archive, packet, 22, {
    scope: world.input.scope, sources: world.input.sources, width: 7,
  });
  assert.equal(report.byteVerification.checked, true);
  assert.equal(report.byteVerification.records.length, 4);
  assert.deepEqual(report.byteVerification.records.map(r => [r.leg, r.item, r.endpoints]), [
    ["Down", "ImageDown", [100, 200]],
    ["Down", "MetricDown", [100, 200]],
    ["Up", "ImageUp", [0, 100]],
    ["Up", "MetricUp", [0, 100]],
  ]);
  assert.ok(report.junctions[0].sides.every(side => side.boundarySamples.every(s => s.byteVerified === true)));

  const out = world.path("junction-bytes.json");
  const envelope = await issueJunction(archive, packet, 22, out, {
    scope: world.input.scope, sources: world.input.sources,
  });
  assert.equal((await verifyJunction(archive, packet, out, {
    scope: world.input.scope, sources: world.input.sources,
  })).verified, true);
  await assert.rejects(() => verifyJunction(archive, packet, out), /cannot be reproduced/);
  assert.equal(envelope.checksum.length, 64);
});

test("equal endpoint numbers with different physical references cannot be merged", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  const { checksum } = await saved(archive);
  await world.json("junction.json", junctionPacket(checksum, {
    junctions: [{
      id: JUNCTION_ID, pipe: "Link", zone: "Seam", reference: REFERENCE, at: 100,
      sides: [{ leg: "Up", reference: "REF-7" }, { leg: "Down", reference: "REF-9" }],
    }],
  }));
  const report = await junction(archive, packet, 22);
  const verdict = report.junctions[0];
  assert.equal(verdict.decision, "separate");
  assert.equal(verdict.mergeable, false);
  assert.equal(verdict.reason, "reference_mismatch");
  assert.equal(verdict.position, 100);
  assert.deepEqual(verdict.sides.map(s => s.reference), ["REF-7", "REF-9"]);
  assert.deepEqual(report.separateRegions.map(r => [r.leg, r.from, r.to, r.reason, r.action]), [
    ["Up", 0, 100, "reference_mismatch", "process_separately"],
    ["Down", 100, 200, "reference_mismatch", "process_separately"],
  ]);
  assert.deepEqual(report.combinedScopes, []);
});

test("equal numbers without any physical-reference claim stay separate", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  const { checksum } = await saved(archive);
  await world.json("junction.json", junctionPacket(checksum, {
    junctions: [{
      id: JUNCTION_ID, pipe: "Link", zone: "Seam", at: 100,
      sides: [{ leg: "Up" }, { leg: "Down" }],
    }],
  }));
  const verdict = (await junction(archive, packet, 22)).junctions[0];
  assert.equal(verdict.reason, "reference_unstated");
  assert.equal(verdict.mergeable, false);
  assert.equal(verdict.separateRegions.length, 2);
});

test("a half-record supplement leaves a tail span and cannot connect the segments", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  await world.write("junction.log", world.halfRecord);
  const report = await junction(archive, packet, 22);
  const verdict = report.junctions[0];
  assert.equal(verdict.decision, "separate");
  assert.equal(verdict.reason, "junction_receipt_incomplete");
  assert.deepEqual(verdict.junctionObservations, []);
  assert.equal(verdict.supplementIssues.length, 1);
  assert.equal(verdict.supplementIssues[0].reason, "format:tail");
  assert.deepEqual(verdict.supplementIssues[0].span, {
    channel: "junction.log", start: 0, end: world.halfRecord.length,
  });
  assert.equal(report.supplement?.receipts, 0);
  assert.equal(report.separateRegions.length, 2);

  // The same half record is understood by the stream parser with its exact span.
  const stream = parseJunctionStream("junction.log", world.halfRecord, 1);
  assert.deepEqual(stream.receipts, []);
  assert.equal(stream.issues[0].reason, "format:tail");

  // A complete record plus a trailing half still yields the complete witness;
  // the half is retained as a diagnostic but does not erase the good proof.
  await world.write("junction.log", Buffer.concat([world.supplementRecord(), world.halfRecord]));
  const mixed = await junction(archive, packet, 22);
  assert.equal(mixed.junctions[0].decision, "continuous");
  assert.equal(mixed.junctions[0].supplementIssues[0].reason, "format:tail");
});

test("a junction observation for another physical reference does not corroborate the seam", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  await world.write("junction.log", world.supplementRecord("Cy", "REF-OTHER"));
  const verdict = (await junction(archive, packet, 22)).junctions[0];
  assert.equal(verdict.reason, "missing_junction_observation");
  assert.deepEqual(verdict.ignoredReceipts.map(r => [r.observer, r.reason]), [
    ["Cy", "reference_mismatch"],
  ]);
});

test("exactly one unit neither segment confirms is reported as the gap", async t => {
  const world = await createJunctionWorld({ gap: true });
  t.after(world.close);
  const archive = world.path("gap-audit.json");
  const staged = await save(world.input, 18, archive);
  const packet = world.path("gap-packet.json");
  await world.json("gap-packet.json", junctionPacket(staged.checksum, {
    supplement: "junction.log",
    junctions: [{
      id: JUNCTION_ID, pipe: "Link", zone: "Seam", reference: REFERENCE, at: 100,
      sides: [{ leg: "Up", reference: REFERENCE }, { leg: "Down", reference: REFERENCE }],
    }],
  }));
  // Default supplement straddles 99..101 and is delivered in time.
  const report = await junction(archive, packet, 22);
  const verdict = report.junctions[0];
  assert.equal(verdict.decision, "gap");
  assert.equal(verdict.reason, "gap_between_segments");
  assert.equal(verdict.position, null);
  assert.deepEqual(verdict.unconfirmed, [{ from: 99, to: 100 }]);
  assert.deepEqual(verdict.sides.map(s => [s.leg, s.from, s.to, s.actualEdge]), [
    ["Up", 0, 99, 99],
    ["Down", 100, 200, 100],
  ]);
  assert.deepEqual(report.separateRegions.map(r => [r.leg, r.from, r.to]), [
    ["Up", 0, 99], ["Down", 100, 200],
  ]);
  assert.deepEqual(report.combinedScopes, []);
});

test("an obscured junction receipt blocks the merge", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  await world.write("junction.log", world.supplementRecord("Cy", REFERENCE, 99, 101, "obscured"));
  const verdict = (await junction(archive, packet, 22)).junctions[0];
  assert.equal(verdict.reason, "observation_obscured");
  assert.equal(verdict.mergeable, false);
  assert.equal(verdict.junctionObservations[0].state, "obscured");
});

test("one observer group counts once even with several submitters, and an explicit threshold can require more", async t => {
  const world = await createJunctionWorld({ zoneWitnesses: 2 });
  t.after(world.close);
  const archive = world.path("two-witness-audit.json");
  const staged = await save(world.input, 18, archive);
  const packet = world.path("two-witness-packet.json");
  await world.json("two-witness-packet.json", junctionPacket(staged.checksum));

  // Two receipts from two people in the SAME team are one independent group.
  await world.write("junction.log", Buffer.concat([
    world.supplementRecord("Ava", REFERENCE, 99, 101, "confirmed", 1),
    world.supplementRecord("Ann", REFERENCE, 99, 101, "confirmed", 2),
  ]));
  const sameTeam = await junction(archive, packet, 22, { scope: world.input.scope });
  assert.equal(sameTeam.junctions[0].requiredWitnesses, 1);
  assert.equal(sameTeam.junctions[0].decision, "continuous");
  assert.deepEqual(sameTeam.junctions[0].witnessGroups, ["Alpha"]);
  assert.deepEqual(sameTeam.junctions[0].combined!.witnesses, ["Ann", "Ava"]);

  // Two distinct groups satisfy the default predicate as well.
  await world.write("junction.log", Buffer.concat([
    world.supplementRecord("Cy", REFERENCE, 99, 101, "confirmed", 1),
    world.supplementRecord("Dee", REFERENCE, 99, 101, "confirmed", 2),
  ]));
  const two = await junction(archive, packet, 22, { scope: world.input.scope });
  assert.equal(two.junctions[0].decision, "continuous");
  assert.deepEqual(two.junctions[0].witnessGroups, ["Delta", "Gamma"]);
  assert.deepEqual(two.junctions[0].combined!.witnesses, ["Cy", "Dee"]);

  // A packet may demand two groups explicitly; one group then stays separate.
  const strictPacket = world.path("strict-packet.json");
  await world.json("strict-packet.json", junctionPacket(staged.checksum, {
    junctions: [{
      id: JUNCTION_ID, pipe: "Link", zone: "Seam", reference: REFERENCE, at: 100,
      requiredWitnesses: 2,
      sides: [{ leg: "Up", reference: REFERENCE }, { leg: "Down", reference: REFERENCE }],
    }],
  }));
  await world.write("junction.log", world.supplementRecord("Cy", REFERENCE));
  const strict = await junction(archive, strictPacket, 22, { scope: world.input.scope });
  assert.equal(strict.junctions[0].requiredWitnesses, 2);
  assert.equal(strict.junctions[0].reason, "insufficient_independent_witnesses");
  assert.equal(strict.junctions[0].mergeable, false);
});

test("junction observers must be authorized for the junction pipe when scope is supplied", async t => {
  const world = await createJunctionWorld({ extraPipe: true });
  t.after(world.close);
  const archive = world.path("scope-audit.json");
  const staged = await save(world.input, 18, archive);
  const packet = world.path("scope-packet.json");
  await world.json("scope-packet.json", junctionPacket(staged.checksum));
  await world.write("junction.log", world.supplementRecord("Outsider", REFERENCE));

  const scoped = await junction(archive, packet, 22, { scope: world.input.scope });
  const verdict = scoped.junctions[0];
  assert.equal(verdict.reason, "missing_junction_observation");
  assert.deepEqual(verdict.ignoredReceipts.map(r => [r.observer, r.reason]), [
    ["Outsider", "observer_scope"],
  ]);

  // Without the scope contract the packet delivery is still adjudicated on its own terms.
  const unscoped = await junction(archive, packet, 22);
  assert.equal(unscoped.junctions[0].decision, "continuous");
});

test("conflicting copies of one junction receipt invalidate the evidence", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  await world.write("junction.log", Buffer.concat([
    world.supplementRecord("Cy", REFERENCE, 99, 101, "confirmed", 1),
    world.supplementRecord("Cy", REFERENCE, 98, 102, "confirmed", 1),
  ]));
  const verdict = (await junction(archive, packet, 22)).junctions[0];
  assert.equal(verdict.reason, "conflicting_junction_evidence");
  assert.ok(verdict.ignoredReceipts.some(r => r.reason === "conflicting_receipt"));
});

test("a packet bound to another audit is rejected", async t => {
  const { world, archive } = await signedWorld();
  t.after(world.close);
  await world.json("tampered.json", junctionPacket("a".repeat(64)));
  await assert.rejects(() => junction(archive, world.path("tampered.json"), 22), /another audit/);
});

test("the CLI exposes and round-trips the junction judgment", async t => {
  const { world, archive, packet } = await signedWorld();
  t.after(world.close);
  const run = (...args: string[]) => spawnSync(process.execPath, ["dist/src/cli.js", ...args], { encoding: "utf8" });
  const help = run("help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /junction/);
  assert.match(help.stdout, /issue-junction/);

  const preview = run("junction", "--archive", archive, "--packet", packet, "--at", "22");
  assert.equal(preview.status, 0, preview.stderr);
  const parsed = JSON.parse(preview.stdout);
  assert.equal(parsed.junctions[0].decision, "continuous");

  const out = world.path("cli-junction.json");
  const issued = run("issue-junction", "--archive", archive, "--packet", packet, "--at", "22", "--out", out);
  assert.equal(issued.status, 0, issued.stderr);
  const envelope = JSON.parse(issued.stdout);
  assert.equal(envelope.junction.junctions[0].decision, "continuous");

  const verified = run("verify-junction", "--archive", archive, "--packet", packet, "--out", out);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).verified, true);

  const alias = run("handover", "--archive", archive, "--packet", packet, "--at", "22");
  assert.equal(alias.status, 0, alias.stderr);
  assert.equal(JSON.parse(alias.stdout).junctions[0].mergeable, true);

  const bad = run("junction", "--archive", archive, "--packet", packet, "--at", "x");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /numeric field/);
});

test("junction stream parser survives arbitrary byte splits", () => {
  const row = record(["J", JUNCTION_ID, "1", "19", "21", "Cy", REFERENCE, "99", "101", "confirmed"]);
  const whole = parseJunctionStream("junction.log", row, 64);
  assert.equal(whole.receipts.length, 1);
  assert.equal(whole.receipts[0].reference, REFERENCE);
  for (const width of [1, 2, 3, 7, 64]) {
    const split = parseJunctionStream("junction.log", row, width);
    assert.deepEqual(split.receipts.map(r => [r.observer, r.reference, r.from, r.to]),
      [["Cy", REFERENCE, 99, 101]]);
  }
});
