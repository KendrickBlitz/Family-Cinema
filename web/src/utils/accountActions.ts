// Keep interactive operations in order. A session change invalidates work
// queued against the previous account, even if its handle is reused.
export class AccountActions {
  private tail = Promise.resolve();
  private pending = new Set<string>();
  get busy() { return this.pending.size !== 0; }

  enqueue(action: string, automatic: boolean, current: () => boolean, run: () => Promise<boolean>) {
    const key = (automatic ? 'auto:' : 'manual:') + action;
    if ((automatic && this.busy) || this.pending.has(key)) return Promise.resolve(false);
    this.pending.add(key);
    const task = this.tail.then(() => current() ? run() : false)
      .finally(() => { this.pending.delete(key); });
    this.tail = task.then(() => {}, () => {});
    return task;
  }
}
