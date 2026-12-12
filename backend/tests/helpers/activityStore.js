export function createActivityStore(seed = {}) {
  const records = new Map(Object.entries(seed));
  const listeners = new Set();
  let released;
  let nextId = 0;
  const snapshot = ref => ({ id: ref.id, exists: records.has(ref.path), data: () => records.get(ref.path) });
  function collection(path, filters = [], max = Infinity, ordered = false) {
    const query = {
      doc: (id = String(++nextId).padStart(20, '0')) => {
        const full = `${path}/${id}`;
        const ref = { id, path: full, get: async () => snapshot(ref), collection: sub => collection(`${full}/${sub}`),
          update: async fields => {
            if (!records.has(full)) throw Object.assign(new Error('Missing document'), { code: 5 });
            records.set(full, { ...records.get(full), ...fields });
            publish();
          } };
        return ref;
      },
      where: (field, _operator, value) => collection(path, [...filters, [field, value]], max, ordered),
      limit: count => collection(path, filters, count, ordered),
      orderBy: () => collection(path, filters, max, true),
      get: async () => {
        const rows = [...records.entries()].filter(([key, row]) => key.startsWith(path + '/') &&
          key.split('/').length === path.split('/').length + 1 && filters.every(([field, value]) => row[field] === value));
        if (ordered) rows.sort((a, b) => b[1].timestamp - a[1].timestamp);
        const docs = rows.slice(0, max).map(([key]) => snapshot(query.doc(key.split('/').at(-1))));
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
      onSnapshot: listener => {
        const observe = () => query.get().then(listener);
        listeners.add(observe);
        void observe();
        return () => {
          listeners.delete(observe);
          if (!listeners.size) released?.();
        };
      }
    };
    return query;
  }
  function publish() {
    for (const listener of listeners) void listener();
  }
  function batch() {
    const writes = [];
    return {
      get: ref => ref.get(),
      set: (ref, data) => writes.push([ref.path, data]),
      update: (ref, data) => writes.push([ref.path, { ...records.get(ref.path), ...data }]),
      commit: async () => {
        for (const [key, data] of writes) records.set(key, data);
        publish();
      }
    };
  }
  const db = { collection, batch, runTransaction: async run => {
    const transaction = batch();
    const result = await run(transaction);
    await transaction.commit();
    return result;
  } };
  return { records, listeners, db, whenIdle() { return listeners.size ? new Promise(resolve => { released = resolve; }) : Promise.resolve(); } };
}
