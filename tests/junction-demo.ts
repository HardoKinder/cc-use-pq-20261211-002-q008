import { save } from "../src/report/audit.js";
import { junction } from "../src/report/junction.js";
import { createJunctionWorld, junctionPacket, REFERENCE } from "./junction-kit.js";

/**
 * Offline walkthrough of the handover-boundary workbench.
 * Run with: npm run junction-demo
 *
 * It builds a two-device pipe (CamA covers [0,100), CamB covers [100,200))
 * and shows the three judgments from the field brief:
 *   1. same physical reference + independent junction witness -> merged scope;
 *   2. equal mileage numbers but different physical references -> stay separate;
 *   3. the supplement is only a half record -> cannot connect the segments.
 */
const world = await createJunctionWorld();
try {
  const archive = world.path("demo-audit.json");
  const staged = await save(world.input, 18, archive);
  const packet = world.path("demo-packet.json");
  await world.json("demo-packet.json", junctionPacket(staged.checksum));

  const line = (title: string, value: unknown) =>
    console.log("\n== " + title + " ==\n" + JSON.stringify(value, null, 2));

  const ok = await junction(archive, packet, 22, { scope: world.input.scope });
  const good = ok.junctions[0];
  line("1. 同一物理参照 + 独立交界处观察 => 可合并复查范围", {
    decision: good.decision,
    reason: good.reason,
    actualJunction: good.position,
    reference: good.reference,
    combined: good.combined,
    usedObservations: good.junctionObservations.map(w => ({ observer: w.observer, team: w.team, range: [w.from, w.to] })),
    separatelyActionableRegions: ok.separateRegions,
  });

  const mismatchPacket = world.path("mismatch-packet.json");
  await world.json("mismatch-packet.json", junctionPacket(staged.checksum, {
    junctions: [{
      id: "SeamJ", pipe: "Link", zone: "Seam", reference: REFERENCE, at: 100,
      sides: [{ leg: "Up", reference: "REF-7" }, { leg: "Down", reference: "REF-9" }],
    }],
  }));
  const mismatch = await junction(archive, mismatchPacket, 22, { scope: world.input.scope });
  line("2. 起止数字相等但物理参照不一致 => 不得冒充连续", {
    decision: mismatch.junctions[0].decision,
    reason: mismatch.junctions[0].reason,
    separateRegions: mismatch.separateRegions.map(r => ({ pipe: r.pipe, zone: r.zone, leg: r.leg, range: [r.from, r.to], reference: r.reference })),
  });

  const halfPacket = world.path("half-packet.json");
  await world.write("half.log", world.halfRecord);
  await world.json("half-packet.json", junctionPacket(staged.checksum, { supplement: "half.log" }));
  const half = await junction(archive, halfPacket, 22, { scope: world.input.scope });
  line("3. 补送材料只有半条记录 => 不足以连起两段", {
    decision: half.junctions[0].decision,
    reason: half.junctions[0].reason,
    supplementIssues: half.junctions[0].supplementIssues,
    separateRegions: half.separateRegions.map(r => ({ leg: r.leg, range: [r.from, r.to] })),
  });

  console.log("\nDemo workspace: " + world.root);
} finally {
  await world.close();
}
