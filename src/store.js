function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function summarize({ id, title, updatedAt, pages, revision = 0 }) {
  const ocrTexts = [];
  for (const page of pages) if (page.ocr?.text) ocrTexts.push(page.ocr.text);
  return { id, title, updatedAt, pageCount: pages.length, cover: pages[0]?.image ?? null, ocrTexts, revision };
}

export async function openLibrary() {
  // Close older clients before they can write without checking revisions.
  const request = indexedDB.open('skunk-scan', 3);
  request.onupgradeneeded = ({ oldVersion }) => {
    if (oldVersion >= 2) return;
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

  function write(stores, doc, enqueue) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      let failure;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('저장이 취소됐어요.'));
      // The summary holds the same revision without reading the stored page images.
      const check = tx.objectStore('summaries').get(doc.id);
      check.onsuccess = () => {
        try {
          const current = check.result;
          const revision = current ? current.revision ?? 0 : undefined;
          if (revision !== doc.revision) {
            throw new Error(current
              ? '다른 탭에서 문서가 변경됐어요. 수정 내용을 따로 보관한 뒤 새로고침해 주세요.'
              : '다른 탭에서 문서가 삭제됐어요. 수정 내용을 따로 보관한 뒤 새로고침해 주세요.');
          }
          enqueue(tx);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  return {
    list: () => result(db.transaction('summaries').objectStore('summaries').getAll()),
    async get(id) {
      const doc = await read('documents', id);
      if (doc) doc.revision ??= 0;
      return doc;
    },
    source: (id) => read('sources', id),
    async save(doc, { source, removedSources = [] } = {}) {
      const next = { ...doc, revision: (doc.revision ?? 0) + 1 };
      const summary = summarize(next);
      const stores = ['documents', 'summaries'];
      if (source || removedSources.length) stores.push('sources');
      await write(stores, doc, (tx) => {
        tx.objectStore('documents').put(next);
        tx.objectStore('summaries').put(summary);
        if (stores.length === 3) {
          const originals = tx.objectStore('sources');
          if (source) originals.put(source);
          for (const id of removedSources) originals.delete(id);
        }
      });
      return { doc: next, summary };
    },
    remove(doc) {
      return write(['documents', 'summaries', 'sources'], doc, (tx) => {
        tx.objectStore('documents').delete(doc.id);
        tx.objectStore('summaries').delete(doc.id);
        const originals = tx.objectStore('sources');
        for (const id of new Set(doc.pages.map((page) => page.sourceId))) originals.delete(id);
      });
    },
  };
}
