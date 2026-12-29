import * as THREE from "three";
import type { MapDecor, MapDecorBatch } from "../../server/map-pack.mjs";

/** 只接受验签和预算检查后的静态三角网格。几何与材质按批共享，楼号用于选取和拆楼。 */
function makeBatch(data: MapDecorBatch, textures: THREE.Texture[]) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(data.normals, 3));
  if (data.uv.length) geo.setAttribute("uv", new THREE.Float32BufferAttribute(data.uv, 2));
  if (data.index.length) geo.setIndex(data.index);
  const [r, g, b, tex, opacity, roughness, cast, receive, alphaTest, flat, basic] = data.material;
  const props = { color: new THREE.Color(r, g, b), map: textures[tex] ?? null, opacity,
    transparent: opacity < 1, depthWrite: opacity >= 1, alphaTest, side: THREE.DoubleSide };
  const mat = basic ? new THREE.MeshBasicMaterial(props) :
    new THREE.MeshStandardMaterial({ ...props, roughness, flatShading: !!flat });
  const mesh = new THREE.InstancedMesh(geo, mat, data.instances.length);
  const bIdx = new Int32Array(data.instances.length);
  mesh.userData.building = data.layer === 0;
  return { mesh, bIdx, mat, data, cast, receive, bound: data.instances.some(row => row[16] >= 0) };
}

export class PackArt {
  readonly root = new THREE.Group();
  private textures: THREE.Texture[] = [];
  private batches: ReturnType<typeof makeBatch>[] = [];
  private active = true;

  constructor(art: MapDecor, refresh: () => void) {
    const loader = new THREE.TextureLoader();
    for (const png of art.textures) {
      const t = loader.load("data:image/png;base64," + png, () => {
        if (this.active) refresh();
      });
      t.colorSpace = THREE.SRGBColorSpace;
      this.textures.push(t);
    }
    for (const data of art.batches) {
      const batch = makeBatch(data, this.textures);
      this.batches.push(batch);
      this.root.add(batch.mesh);
    }
  }

  get details() { return this.batches.filter(b => b.bound); }

  layout(exag: number, destroyed: (idx: number) => boolean, damageOnly = false) {
    const m = new THREE.Matrix4(), c = new THREE.Color();
    for (const { mesh, data, bIdx, bound } of this.batches) {
      if (damageOnly && !bound) continue;
      let n = 0;
      for (const a of data.instances) {
        const owner = a[16];
        if (owner >= 0 && destroyed(owner)) continue;
        // 高程缩放只改变地基，保持建筑自身的高度和比例。
        m.set(a[0], a[3], a[6], a[9],
          a[1], a[4], a[7], a[10] + a[15] * (exag - 1),
          a[2], a[5], a[8], a[11],
          0, 0, 0, 1);
        mesh.setMatrixAt(n, m);
        mesh.setColorAt(n, c.setRGB(a[12], a[13], a[14]));
        bIdx[n++] = owner;
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  layers(buildings: boolean, trees: boolean, shadows: boolean) {
    for (const { mesh, data, cast, receive } of this.batches) {
      mesh.visible = data.layer === 0 ? buildings : data.layer === 1 ? trees : true;
      mesh.castShadow = !!cast && shadows;
      mesh.receiveShadow = !!receive && shadows;
    }
  }

  dispose() {
    this.active = false;
    this.root.removeFromParent();
    for (const { mesh, mat } of this.batches) {
      mesh.dispose();
      mesh.geometry.dispose();
      mat.dispose();
    }
    for (const t of this.textures) t.dispose();
    this.root.clear();
  }
}
