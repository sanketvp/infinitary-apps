import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import {
  STANDBY_APPLY_ORDER,
  STANDBY_PIECE_ORDER,
  type StandbyChange,
  type StandbyOrderChannel,
  type StandbyView,
} from "@shared/standby";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordDigest } from "../../../tests/helpers/recordDigest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openDatabase } from "../storage/db";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "./keeper";
import { StandbyStream } from "./stream";

/**
 * How a long file that keeps growing reaches a copy (docs/devices.md,
 * "Keeping a copy on another computer"): a home's real files, one
 * computer's copy, and the orders crossing as JSON.
 */

vi.setConfig({ testTimeout: 20_000 });

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0).reverse()) close();
});

function keptCopy(fill: (userData: string) => void) {
  const userData = scratchDir("infinitary-standby-grown-home-");
  const db = openDatabase(userData);
  fill(userData);
  const workDir = scratchDir("infinitary-standby-grown-one-");
  const keeper = new StandbyKeeper({ workDir, log: () => {} });
  const orders: { channel: string; args: unknown }[] = [];
  /** Hears each order once the copy took it, before its answer goes back. */
  const link: { afterOrder?: (channel: string) => void } = {};
  let views: StandbyView[] = [];
  const s = new StandbyStream({
    userData,
    claudeDir: null,
    stagingDir: join(scratchDir("infinitary-standby-grown-staging-"), "standby-stream"),
    pagesDatabases: () => [{ path: "firstmate.db", connection: () => db }],
    ask: async (_deviceId, channel, args) => {
      const order = JSON.parse(JSON.stringify(args));
      orders.push({ channel, args: order });
      const answer = await keeper.answer(channel as StandbyOrderChannel, order);
      link.afterOrder?.(channel);
      return JSON.parse(JSON.stringify(answer));
    },
    inReach: () => true,
    speaksCopy: () => true,
    speaksPacks: () => true,
    onReach: () => () => {},
    emit: (next) => {
      views = next;
    },
    log: () => {},
    watchApart: false,
  });
  opened.push(() => s.dispose());
  const inSync = () =>
    vi.waitFor(() => expect(views[0]?.state).toBe("in-sync"), { timeout: 8_000, interval: 10 });
  return { userData, copy: join(workDir, STANDBY_DIR, STANDBY_COPY), s, orders, link, inSync };
}

describe("a long file that added more than 2 MB", () => {
  const TRANSCRIPT = "crewmates/t1/transcript.jsonl";
  const MB = 1024 * 1024;
  const lines = (letter: string, mb: number) => `${letter.repeat(1023)}\n`.repeat(mb * 1024);

  async function kept(mb: number) {
    const at = keptCopy((userData) => {
      mkdirSync(join(userData, "crewmates", "t1"), { recursive: true });
      writeFileSync(join(userData, TRANSCRIPT), lines("a", mb));
    });
    const { s, orders } = at;
    s.start();
    s.name("one", true);
    await at.inSync();
    await s.rescan();
    s.flush();
    await at.inSync();
    orders.length = 0;
    const appends = () =>
      orders
        .filter((order) => order.channel === STANDBY_APPLY_ORDER)
        .flatMap((order) => (order.args as [{ changes: StandbyChange[] }])[0].changes)
        .filter((change) => change.path === TRANSCRIPT);
    const pieces = () => orders.filter((order) => order.channel === STANDBY_PIECE_ORDER).length;
    return { ...at, transcript: join(at.userData, TRANSCRIPT), appends, pieces };
  }

  const said = (changes: StandbyChange[]) =>
    changes.map((change) =>
      change.kind === "append"
        ? [change.offset / MB, Buffer.from(change.data, "base64").length / MB]
        : change.kind,
    );

  it("crosses as only what it added, in one change", async () => {
    const at = await kept(8);
    appendFileSync(at.transcript, lines("b", 4));
    await at.s.rescan();
    at.s.flush();
    await at.inSync();
    expect(said(at.appends())).toEqual([[8, 4]]);
    expect(at.pieces()).toBe(0);
    expect(recordDigest(at.copy)).toEqual(recordDigest(at.userData));
  });

  it("crosses whole when its start was written anew under the same end", async () => {
    const at = await kept(8);
    // Grown once first, so the home keeps its ending and could skip its start.
    appendFileSync(at.transcript, lines("a", 1));
    await at.s.rescan();
    at.s.flush();
    await at.inSync();
    expect(said(at.appends())).toEqual([[8, 1]]);
    at.orders.length = 0;
    const fd = openSync(at.transcript, "r+");
    writeSync(fd, "z", 0);
    closeSync(fd);
    appendFileSync(at.transcript, lines("b", 4));
    await at.s.rescan();
    at.s.flush();
    await at.inSync();
    expect(said(at.appends())).toEqual(["file"]);
    expect(recordDigest(at.copy)).toEqual(recordDigest(at.userData));
  });

  it("crosses whole past what one change carries", async () => {
    const at = await kept(8);
    appendFileSync(at.transcript, lines("b", 5));
    await at.s.rescan();
    at.s.flush();
    await at.inSync();
    expect(said(at.appends())).toEqual(["file"]);
    expect(recordDigest(at.copy)).toEqual(recordDigest(at.userData));
  });

  it("is held whole once the wait before an act ends, though the answer was lost", async () => {
    const at = await kept(8);
    let lost = false;
    at.link.afterOrder = (channel) => {
      if (channel !== STANDBY_APPLY_ORDER || lost) return;
      lost = true;
      throw new Error("the answer was lost on the way back");
    };
    appendFileSync(at.transcript, lines("b", 4));
    await at.s.rescan();
    await at.s.settled();
    expect(lost).toBe(true);
    expect(statSync(join(at.copy, TRANSCRIPT)).size).toBe(12 * MB);
  });
});
