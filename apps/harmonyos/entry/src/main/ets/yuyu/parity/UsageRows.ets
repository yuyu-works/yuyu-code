// Diff the flattened list without invalidating cells whose identity and presentation did not change.
export class UsageRows<T> implements IDataSource {
  private rows: T[] = [];
  private keys: string[] = [];
  private listeners: DataChangeListener[] = [];

  totalCount(): number { return this.rows.length; }
  getData(index: number): T { return this.rows[index]; }
  registerDataChangeListener(listener: DataChangeListener): void {
    if (!this.listeners.includes(listener)) this.listeners.push(listener);
  }
  unregisterDataChangeListener(listener: DataChangeListener): void {
    const i = this.listeners.indexOf(listener);
    if (i >= 0) this.listeners.splice(i, 1);
  }

  set(rows: T[], keys: string[]): void {
    const old = this.keys;
    this.rows = rows;
    this.keys = keys;
    if (old.length !== keys.length) {
      for (const listener of this.listeners) listener.onDataReloaded();
      return;
    }
    for (let i = 0; i < keys.length; i++) {
      if (old[i] !== keys[i]) for (const listener of this.listeners) listener.onDataChange(i);
    }
  }
}
