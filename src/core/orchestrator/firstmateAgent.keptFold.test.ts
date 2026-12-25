import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  decodeContext,
  fakeClockEachTest,
  setup,
  tick,
} from "../../../tests/helpers/firstmateHarness";
import { DELIVERY_CHANGES, DELIVERY_COMPLETE } from "./contextDelivery";
import { FOLD_RECOVERY, FOLD_RECOVERY_KEPT } from "./firstmateContext";

fakeClockEachTest();

/**
 * A fold inside a running turn steers the next context in at once. When the
 * fold kept the complete one the model read, that steer carries the recovery
 * and no second copy (issue #984).
 */
it.each([
  { kept: ["id:first"], delivery: DELIVERY_CHANGES, recovery: FOLD_RECOVERY_KEPT },
  { kept: ["id:other"], delivery: DELIVERY_COMPLETE, recovery: FOLD_RECOVERY },
])("steers $kept kept by a fold with the context it leaves missing", async (fold) => {
  const { agent, session } = setup({
    seedTasks: [{ id: "t1", title: "Steady the meter", status: "running" }],
  });
  // The harness reads a prompt without naming it; this one is held and read by name.
  await agent.converse("hello");
  session.emitTurnEnd("Hello.");
  session.resolveNextPrompt();
  await tick();
  session.emit({ type: "context_compacted" });
  session.holdSteers();
  await agent.converse("keep going");
  session.emit({ type: "context_compacted", turn: "unknown" });
  await tick();
  const complete = session.steers.at(-1) as string;
  expect(decodeContext(complete).delivery).toBe(DELIVERY_COMPLETE);
  const textSha256 = createHash("sha256").update(complete).digest("hex");
  session.emit({ type: "input_read", textSha256, entry: "id:first" });

  const kept = fold.kept.map((entry) => ({ entry, textSha256 }));
  session.emit({ type: "context_compacted", turn: "unknown", kept });
  await tick();
  const next = decodeContext(session.steers.at(-1) as string);
  expect(next.delivery).toBe(fold.delivery);
  expect(next.recovery).toBe(fold.recovery);
  expect("crew" in next).toBe(fold.delivery === DELIVERY_COMPLETE);
});
