/**
 * In-process async mutex keyed by string (design §5, Requirement 8.13).
 *
 * `runExclusive(key, task)` runs tasks with the same key one at a time, in call
 * order; tasks with different keys run independently. It is a promise chain per
 * key: each call waits for the previous tail of its key, then runs. A key's entry
 * is removed as soon as its last queued task finishes, so the map holds only keys
 * with a running or waiting task and cannot grow without bound.
 *
 * The guarantee covers one Node.js process only. It is not a distributed lock:
 * several processes or instances sharing one database must rely on the
 * adapter's atomic expected-Run_Version check (`RunRepo.commitChange`), which
 * the use cases always perform as well.
 */
export class KeyedMutex {
  readonly #tails = new Map<string, Promise<void>>();

  /** Number of keys with a running or waiting task. */
  get size(): number {
    return this.#tails.size;
  }

  /**
   * Runs `task` after every earlier task with the same key has settled. The
   * returned promise settles like `task`; a rejected task releases the key too.
   */
  async runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    // `previous` and `current` never reject, so the chain never rejects either.
    const tail = previous.then(() => current);
    this.#tails.set(key, tail);
    try {
      await previous;
      return await task();
    } finally {
      release();
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}
