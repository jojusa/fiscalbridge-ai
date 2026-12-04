import { describe, expect, it } from "vitest";
import { KeyedMutex } from "./keyed-mutex.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("KeyedMutex", () => {
  it("runs tasks with the same key one at a time, in call order", async () => {
    const mutex = new KeyedMutex();
    const events: string[] = [];
    const gate = deferred();
    const first = mutex.runExclusive("run-1", async () => {
      events.push("first:start");
      await gate.promise;
      events.push("first:end");
      return 1;
    });
    const second = mutex.runExclusive("run-1", () => {
      events.push("second:start");
      return Promise.resolve(2);
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["first:start"]);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("does not block tasks with a different key", async () => {
    const mutex = new KeyedMutex();
    const gate = deferred();
    const blocked = mutex.runExclusive("run-1", () => gate.promise.then(() => "a"));
    expect(await mutex.runExclusive("run-2", () => Promise.resolve("b"))).toBe("b");
    gate.resolve();
    expect(await blocked).toBe("a");
  });

  it("releases the key after a rejected task and removes idle keys", async () => {
    const mutex = new KeyedMutex();
    await expect(mutex.runExclusive("run-1", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await mutex.runExclusive("run-1", () => Promise.resolve("next"))).toBe("next");
    expect(mutex.size).toBe(0);
  });
});
