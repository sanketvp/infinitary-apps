import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PLACED_WORK_SQL, PlacedWorkScores } from "./placedWork";

it("reads each task's newest route once, however often the task was routed", () => {
  const db = freshDatabase();
  const tasks = new TaskService({ db });
  const decisions = new DecisionStore(db);
  const route = (taskId: string, model: string | null) =>
    decisions.recordRouting({
      taskId,
      provider: "anthropic-claude",
      model,
      bucket: "medium",
      served: "medium",
      rule: "R4",
      reasons: [],
    });
  for (const id of ["often", "once", "unrouted", "unplaced"])
    seedTask(tasks, { id, title: id, status: "running" });
  for (let at = 0; at < 40; at++) route("often", `model-${at}`);
  route("once", "model-once");
  // Its newest route placed it on no model, so its earlier one says nothing.
  route("unplaced", "model-before");
  route("unplaced", null);

  const { work } = new PlacedWorkScores(db, new SettingsStore(db)).data(Date.now());
  expect(work.map(({ id, model }) => [id, model]).sort()).toEqual([
    ["often", "model-39"],
    ["once", "model-once"],
  ]);

  // A subquery run again at every route costs the square of a task's routes.
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${PLACED_WORK_SQL}`).all() as { detail: string }[];
  expect(plan.map(({ detail }) => detail).filter((d) => d.includes("CORRELATED"))).toEqual([]);
});
