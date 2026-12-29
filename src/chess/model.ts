import * as THREE from "three";

type Color = "w" | "b";
type PieceType = "p" | "n" | "b" | "r" | "q" | "k";

// chess_set.glb 顶面八格宽 0.4631，外缘的木框不计入格宽。
const SIZE = 0.05789;

/** 只取一格用到的顶点。GLB 的位置和法线是量化交错属性，用解码后的值保留 UV 和法线。 */
function extract(source: THREE.Mesh, indices: number[]): THREE.Mesh {
  const remap = new Map<number, number>();
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices.map(index => {
    if (!remap.has(index)) remap.set(index, remap.size);
    return remap.get(index)!;
  }));
  for (const [name, attr] of Object.entries(source.geometry.attributes)) {
    const copy = new THREE.Float32BufferAttribute(remap.size * attr.itemSize, attr.itemSize);
    for (const [from, to] of remap) {
      for (let k = 0; k < attr.itemSize; k++) copy.setComponent(to, k, attr.getComponent(from, k));
    }
    geometry.setAttribute(name, copy);
  }
  geometry.applyMatrix4(source.matrixWorld);
  geometry.computeBoundingBox();
  const floor = geometry.boundingBox!.min.y;
  // 马头挑出底座，旋转轴取底座中心。
  const pos = geometry.getAttribute("position");
  const base = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    point.fromBufferAttribute(pos, i);
    if (point.y < floor + SIZE / 6) base.expandByPoint(point);
  }
  const center = base.getCenter(point);
  // 原件白子在 -Z，但后和王已分别在 d、e 列。交换两方的行，棋子各自掉头，保持格色。
  geometry.translate(-center.x, -floor, -center.z).rotateY(Math.PI);
  const piece = new THREE.Mesh(geometry, source.material);
  piece.castShadow = source.castShadow;
  piece.receiveShadow = source.receiveShadow;
  return piece;
}

function separate(source: THREE.Mesh): THREE.Mesh[] {
  const { index, attributes: { position } } = source.geometry;
  if (!index) throw new Error("棋具缺少索引");
  const vertices = Array.from({ length: position.count }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(source.matrixWorld),
  );
  const buckets = Array.from({ length: 16 }, (): number[] => []);
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    const x = (vertices[a].x + vertices[b].x + vertices[c].x) / 3;
    const z = (vertices[a].z + vertices[b].z + vertices[c].z) / 3;
    const file = Math.floor(x / SIZE + 4);
    const row = 3 - Math.floor(Math.abs(z) / SIZE);
    if (file < 0 || file > 7 || row < 0 || row > 1) throw new Error("棋子超出开局范围");
    buckets[row * 8 + file].push(a, b, c);
  }
  if (buckets.some(group => group.length === 0)) throw new Error("棋具不完整");
  return buckets.map(indices => extract(source, indices));
}

/** 棋盘和材质归模板所有。每套只拆一次，重开、悔棋和升变复用拆出的 32 份几何。 */
export function splitChessSet(model: THREE.Object3D) {
  const root = model.clone();
  root.updateMatrixWorld(true);
  const pools = new Map<string, THREE.Mesh[]>();
  for (const color of ["w", "b"] as const) {
    const source = root.getObjectByName(color === "w" ? "piece_rook_white_01" : "piece_rook_black_01");
    if (!(source instanceof THREE.Mesh)) throw new Error("棋具缺少棋子");
    separate(source).forEach((piece, i) => {
      const key = color + "rnbqkbnrpppppppp"[i];
      if (!pools.has(key)) pools.set(key, []);
      pools.get(key)!.push(piece);
    });
    source.removeFromParent();
  }
  const y = new THREE.Box3().setFromObject(root, true).max.y;
  return {
    root,
    size: SIZE,
    y,
    square(name: string): THREE.Vector3 {
      if (!/^[a-h][1-8]$/.test(name)) throw new RangeError("无效棋格");
      const file = name.charCodeAt(0) - 97;
      return new THREE.Vector3((file - 3.5) * SIZE, y, (4.5 - Number(name[1])) * SIZE);
    },
    piece(color: Color, type: PieceType): THREE.Object3D {
      const variants = pools.get(color + type);
      if (!variants) throw new Error("棋具中没有此棋子");
      const next = variants.shift()!;
      variants.push(next);
      return new THREE.Group().add(next.clone());
    },
    dispose() {
      for (const variants of pools.values()) for (const mesh of variants) mesh.geometry.dispose();
      pools.clear();
    },
  };
}
