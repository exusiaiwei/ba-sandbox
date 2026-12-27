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

  /** 逐实例渐隐，沿用同一批次。只使用专用几何和材质。 */
  fading(geometry: THREE.BufferGeometry, capacity: number, order: number, depthWrite = false) {
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    geometry.setAttribute("fxAlpha", alpha.setUsage(THREE.DynamicDrawUsage));
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite, toneMapped: false,
    });
    material.onBeforeCompile = shader => {
      shader.vertexShader = "attribute float fxAlpha; varying float vFxAlpha;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvFxAlpha = fxAlpha;");
      shader.fragmentShader = "varying float vFxAlpha;\n" +
        shader.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.a *= vFxAlpha;");
    };
    const emit = this.batch(geometry, material, capacity, order);
    const mesh = this.meshes[this.meshes.length - 1];
    return (tint: number, opacity: number) => {
      if (mesh.count === capacity || opacity < .01) return;
      alpha.setX(mesh.count, opacity);
      emit(tint);
    };
  }

  reset() {
    for (const mesh of this.meshes) mesh.count = 0;
  }

  flush() {
    for (const mesh of this.meshes) {
      if (!mesh.count) continue;
      for (const attr of [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.getAttribute("fxAlpha") as THREE.InstancedBufferAttribute | undefined]) {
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
