import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Appearance } from "../appearance.ts";
import type { TreeType } from "../maps.ts";
import { detailedCrown } from "../canopy.ts";
import { grassTexture } from "../grass.ts";

function treeGeometry(kind: TreeType["kind"], detailed: boolean, style: Appearance["vegetation"]["crown"]): THREE.BufferGeometry {
  const paint = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.getAttribute("position").count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(a, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(a, 3));
    return g.index ? g.toNonIndexed() : g;
  };
  const crownC = new THREE.Color(1, 1, 1), trunkC = new THREE.Color(0.35, 0.3, 0.26);
  const trunk = (h: number, r: number) => paint(new THREE.CylinderGeometry(r * 0.7, r, h, 5, 1).translate(0, h / 2, 0), trunkC);
  if (style === "round") {
    const bush = kind === "bush";
    const radius = kind === "birch" || kind === "conifer" ? .79 : .99;
    const h = bush ? .5 : .39;
    const globe = new THREE.DodecahedronGeometry(1, detailed ? 1 : 0).scale(radius, h, radius).translate(0, 1 - h, 0);
    const crown = paint(globe, crownC);
    return bush ? crown : mergeGeometries([crown, trunk(.34, .074)])!;
  }
  if (detailed) {
    const crown = detailedCrown(kind);
    return kind === "bush" ? crown : mergeGeometries([crown, trunk(.32, .073)])!;
  }
  let crown: THREE.BufferGeometry;
  switch (kind) {
    case "conifer":
      crown = new THREE.ConeGeometry(1, 0.85, 7, 1).translate(0, 0.15 + 0.425, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.2, 0.08)])!;
    case "birch":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(0.75, 0.38, 0.75).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.35, 0.06)])!;
    case "bush":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.5, 1).translate(0, 0.45, 0);
      return paint(crown, crownC);
    default:
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.4, 1).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.3, 0.09)])!;
  }
}

/** 一套资源归一张图的所有区块共享。只提供外形与材质，不接触地表、视野或实例坐标。 */
export function createTreeArt(style: Appearance["vegetation"], brief: THREE.IUniform<boolean>, terrain: THREE.IUniform<boolean>) {
  const leafGrain = grassTexture();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, color: style.tint, roughness: style.roughness, metalness: 0 });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uBrief = brief;
    sh.uniforms.uTerrain = terrain;
    sh.uniforms.uGrain = { value: leafGrain };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCrown;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vCrown = vec3(position.xz + position.y * vec2(.32,.54),position.y);
        vCrown.xy += fract(instanceMatrix[3].xz * .037);
      `);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform bool uBrief, uTerrain;
        uniform sampler2D uGrain;
        varying vec3 vCrown;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (uBrief) diffuseColor.rgb = vec3(.012,.05,.058) * (.8 + diffuseColor.g);
        else if (uTerrain && !isOrthographic) {
          vec2 grain = texture2D(uGrain, vCrown.xy * .47).rg - .5;
          float shade = mix(.70,1.22,smoothstep(.15,.92,vCrown.z));
          vec3 leaf = mix(diffuseColor.rgb, vec3(.054,.162,.083),.32);
          diffuseColor.rgb = leaf * shade * (1. + 1.02 * grain.r + .52 * grain.g);
        }`);
  };
  const shapes = new Map<string, { near: THREE.BufferGeometry; far: THREE.BufferGeometry }>();
  return {
    material: mat,
    shape(kind: TreeType["kind"]) {
      let pair = shapes.get(kind);
      if (!pair) {
        const far = treeGeometry(kind, false, style.crown);
        const near = treeGeometry(kind, true, style.crown);
        pair = { near, far };
        shapes.set(kind, pair);
      }
      return pair;
    },
    dispose() {
      for (const { near, far } of shapes.values()) {
        near.dispose();
        far.dispose();
      }
      shapes.clear();
      mat.dispose();
      leafGrain.dispose();
    },
  };
}
