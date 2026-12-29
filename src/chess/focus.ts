import * as THREE from "three";
import type { Backdrop } from "../backdrop";
import type { View } from "../view";
import type { splitChessSet } from "./model";

type SetModel = ReturnType<typeof splitChessSet>;

// 坐标印在原有棋盘的石纹边沿上。翻面只转字，不交换格号。
function coordinates(set: SetModel) {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const g = c.getContext("2d")!;
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  const edge = set.size * 10;
  const geo = new THREE.PlaneGeometry(edge, edge).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false });
  const letters = new THREE.Mesh(geo, mat);
  letters.position.y = set.y + set.size * .007;
  set.root.add(letters);
  let side: boolean | undefined;
  return {
    update(flipped: boolean) {
      if (flipped === side) return;
      side = flipped;
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = "#edd3a5";
      g.shadowColor = "#1c1006";
      g.shadowBlur = 4;
      g.shadowOffsetY = 2;
      g.font = "600 21px Georgia, serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (let i = 0; i < 8; i++) {
        const d = (flipped ? 7 - i : i) + .5;
        g.fillText("abcdefgh"[i], (1 + d) * 102.4, 9.43 * 102.4);
        g.fillText(String(i + 1), .57 * 102.4, (9 - d) * 102.4);
      }
      texture.needsUpdate = true;
      letters.rotation.y = flipped ? Math.PI : 0;
    },
    dispose() {
      letters.removeFromParent();
      texture.dispose();
      mat.dispose();
      geo.dispose();
    },
  };
}

// 特写借用同一副棋子与桌面材质。每次提放只绘制桌面，不必重画全图或更新全图阴影。
export function focusBoard(view: View, backdrop: Backdrop, set: SetModel) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(33, 1, 1, 200000);
  const holder = set.root.parent!;
  const anchor = new THREE.Group();
  holder.updateWorldMatrix(true, false);
  holder.matrixWorld.decompose(anchor.position, anchor.quaternion, anchor.scale);
  anchor.add(set.root);
  const marks = coordinates(set);
  const target = set.root.localToWorld(new THREE.Vector3(0, set.y, 0));
  const span = set.size * 9.56 * set.root.getWorldScale(new THREE.Vector3()).x;
  const lamp = new THREE.DirectionalLight(0xffefd7, 1.65);
  lamp.castShadow = view.shadows;
  lamp.position.copy(target).addScaledVector(new THREE.Vector3(-1, 1.45, .55), span);
  lamp.target.position.copy(target);
  lamp.shadow.mapSize.set(1024, 1024);
  const r = span * .75;
  Object.assign(lamp.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: span * .3, far: span * 3 });
  lamp.shadow.camera.updateProjectionMatrix();
  lamp.shadow.normalBias = span * .0009;
  lamp.shadow.bias = -.00012;
  lamp.shadow.radius = 3;
  scene.add(backdrop.group.clone(), anchor, lamp, lamp.target, new THREE.HemisphereLight(0xfff7ef, 0x7d6953, .56));
  return {
    camera,
    frame(flipped: boolean) {
      marks.update(flipped);
      const w = view.canvas.clientWidth, h = view.canvas.clientHeight;
      const fit = h / Math.max(1, Math.min(w * .90, h - (h < 530 ? 98 : 136)));
      const dist = span * fit / (2 * Math.tan(camera.fov * Math.PI / 360));
      camera.aspect = w / h;
      camera.position.set(0, 1, flipped ? -.42 : .42).transformDirection(set.root.matrixWorld)
        .multiplyScalar(dist).add(target);
      camera.lookAt(target);
      camera.setViewOffset(w, h, 0, Math.min(w, h) * .025, w, h);
      camera.updateMatrixWorld();
      view.setDetail({ scene, camera });
    },
    dispose() {
      view.setDetail();
      holder.add(set.root);
      marks.dispose();
      lamp.dispose();
    },
  };
}
