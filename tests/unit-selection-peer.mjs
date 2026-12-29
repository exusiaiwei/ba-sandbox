import * as Y from "yjs";

// 在浏览器里实际合并另一份文档的删除增量。直接调用本机编辑器删除会污染本机撤销栈。
export function removeFromPeer(doc, id) {
  const peer = new Y.Doc();
  try {
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const marks = peer.getMap("marks");
    if (!marks.has(id)) throw new Error("队友尚未收到待删单位");
    marks.delete(id);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), "provider");
  } finally { peer.destroy(); }
}
