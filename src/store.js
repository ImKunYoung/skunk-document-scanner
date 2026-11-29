function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function summarize({ id, title, updatedAt, pages }) {
  const ocrTexts = [];
  for (const page of pages) if (page.ocr?.text) ocrTexts.push(page.ocr.text);
  return { id, title, updatedAt, pageCount: pages.length, cover: pages[0]?.image ?? null, ocrTexts };
}

export async function openLibrary() {
  const request = indexedDB.open('skunk-scan', 2);
  request.onupgradeneeded = ({ oldVersion }) => {
    const db = request.result;
    const summaries = db.createObjectStore('summaries', { keyPath: 'id' });
    if (oldVersion === 0) {
      db.createObjectStore('documents', { keyPath: 'id' });
      db.createObjectStore('sources', { keyPath: 'id' });
    } else {
      // Backfill one document at a time in the schema upgrade transaction.
      const migration = request.transaction.objectStore('documents').openCursor();
      migration.onsuccess = () => {
        const cursor = migration.result;
        if (!cursor) return;
        summaries.put(summarize(cursor.value));
        cursor.continue();
      };
    }
  };
  const db = await result(request);
  db.onversionchange = () => db.close();

  function read(store, key) {
    const data = db.transaction(store).objectStore(store);
    return result(data.get(key));
  }

  function write(stores, enqueue) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('저장이 취소됐어요.'));
      try {
        enqueue(tx);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  return {
    list: () => result(db.transaction('summaries').objectStore('summaries').getAll()),
    get: (id) => read('documents', id),
    source: (id) => read('sources', id),
    async save(doc, { source, removedSources = [] } = {}) {
      const summary = summarize(doc);
      const stores = ['documents', 'summaries'];
      if (source || removedSources.length) stores.push('sources');
      await write(stores, (tx) => {
        tx.objectStore('documents').put(doc);
        tx.objectStore('summaries').put(summary);
        if (stores.length === 3) {
          const originals = tx.objectStore('sources');
          if (source) originals.put(source);
          for (const id of removedSources) originals.delete(id);
        }
      });
      return summary;
    },
    remove(doc) {
      return write(['documents', 'summaries', 'sources'], (tx) => {
        tx.objectStore('documents').delete(doc.id);
        tx.objectStore('summaries').delete(doc.id);
        const originals = tx.objectStore('sources');
        for (const id of new Set(doc.pages.map((page) => page.sourceId))) originals.delete(id);
      });
    },
  };
}
