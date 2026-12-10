import { emptyDb } from './index.js';

// In-memory store for tests.
export class MemoryStore {
  constructor() { this.db = emptyDb(); this.queue = Promise.resolve(); }
  transact(fn) {
    const run = this.queue.then(async () => {
      const copy = structuredClone(this.db);
      const out = await fn(copy);
      // Save a detached copy, like the file and Redis stores do by serialising, so nothing
      // holding a reference from inside the change can edit the ledger afterwards.
      this.db = structuredClone(copy);
      return out;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
