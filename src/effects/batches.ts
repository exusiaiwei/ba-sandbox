import * as THREE from "three";

/** 单种几何的一组实例。接管专用几何和材质的所有权，宿主共享的几何须先克隆。 */
export class EffectBatches {
  readonly group = new THREE.Group();
  readonly pose = new THREE.Object3D();
  private meshes: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>[] = [];
  private color = new THREE.Color();

  batch(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, order: number) {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.meshes.push(mesh);
    this.group.add(mesh);
    return (tint?: number | THREE.Color) => {
      if (mesh.count === capacity) return;
      this.pose.updateMatrix();
      mesh.setMatrixAt(mesh.count, this.pose.matrix);
      if (tint !== undefined) mesh.setColorAt(mesh.count, this.color.set(tint));
      mesh.count++;
    };
  }

  reset() {
    for (const mesh of this.meshes) mesh.count = 0;
  }

  flush() {
    for (const mesh of this.meshes) {
      if (!mesh.count) continue;
      for (const attr of [mesh.instanceMatrix, mesh.instanceColor]) {
        if (!attr) continue;
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, mesh.count * attr.itemSize);
        attr.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.group.removeFromParent();
    for (const mesh of this.meshes) {
      mesh.count = 0;
      mesh.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.meshes.length = 0;
    this.group.clear();
  }
}
