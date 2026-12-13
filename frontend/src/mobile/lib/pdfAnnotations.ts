// PWA 的 PDF 批注本地持久化。
// EmbedPDF 把批注写进文档字节，但这里的 PDF 来自只读的 /media 地址，改不回服务器；
// 所以把批注 bundle 序列化后按文件路径存进 IndexedDB，打开文档时再导入还原。
// 局限：只在这台设备的这个浏览器里有效，清站点数据会一起清掉。

const DB_NAME = 'aling-pdf-annotations'
const STORE_NAME = 'bundles'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** 读取某个文件上次保存的批注 JSON（AnnotationTransfer.stringify 的结果），没有则 null。 */
export function loadPdfAnnotations(key: string): Promise<string | null> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const request = tx.objectStore(STORE_NAME).get(key)
        request.onsuccess = () =>
          resolve(typeof request.result === 'string' ? request.result : null)
        request.onerror = () => reject(request.error)
        tx.oncomplete = () => db.close()
      }),
  )
}

/** 覆盖保存某个文件的批注 JSON。 */
export function savePdfAnnotations(key: string, json: string): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(json, key)
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }),
  )
}

/** 删除某个文件的批注（bundle 为空时调用，避免留空记录）。 */
export function clearPdfAnnotations(key: string): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).delete(key)
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }),
  )
}
