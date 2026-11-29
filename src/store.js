function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openLibrary() {
  const request = indexedDB.open('skunk-scan', 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    db.createObjectStore('documents', { keyPath: 'id' });
    db.createObjectStore('sources', { keyPath: 'id' });
  };
  const db = await result(request);
  db.onversionchange = () => db.close();

  function read(store, key) {
    const data = db.transaction(store).objectStore(store);
    return result(key === undefined ? data.getAll() : data.get(key));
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
    list: () => read('documents'),
    source: (id) => read('sources', id),
    save(doc, { source, removedSources = [] } = {}) {
      const hasSources = source || removedSources.length > 0;
      return write(hasSources ? ['documents', 'sources'] : ['documents'], (tx) => {
        tx.objectStore('documents').put(doc);
        if (hasSources) {
          const originals = tx.objectStore('sources');
          if (source) originals.put(source);
          for (const id of removedSources) originals.delete(id);
        }
      });
    },
    remove(doc) {
      return write(['documents', 'sources'], (tx) => {
        tx.objectStore('documents').delete(doc.id);
        const originals = tx.objectStore('sources');
        for (const id of new Set(doc.pages.map((page) => page.sourceId))) originals.delete(id);
      });
    },
  };
}
