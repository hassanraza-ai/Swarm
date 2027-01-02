import { useThree } from '@react-three/fiber';
import { useLayoutEffect, useRef } from 'react';
import { Color, Object3D, type InstancedMesh } from 'three';

export type Point = [number, number, number];
type Part = { position: Point; size: Point; color: string; tilt?: number };
export type Kit = { blocks: Part[]; rounds: Part[]; leaves: Part[] };

// A room has three draw calls, independent of how many books, floorboards,
// desk parts or people are visible. Rebuild only when the visible state changes.
export function Batch({ parts, shape }: { parts: Part[]; shape: keyof Kit }) {
  const mesh = useRef<InstancedMesh>(null);
  const invalidate = useThree(state => state.invalidate);
  useLayoutEffect(() => {
    const node = mesh.current!;
    const transform = new Object3D(), color = new Color();
    parts.forEach(({ position, size, color: tint, tilt }, i) => {
      transform.position.set(...position);
      transform.scale.set(...size);
      transform.rotation.z = tilt ?? 0;
      transform.updateMatrix();
      node.setMatrixAt(i, transform.matrix);
      node.setColorAt(i, color.set(tint));
    });
    node.instanceMatrix.needsUpdate = true;
    if (node.instanceColor) node.instanceColor.needsUpdate = true;
    node.computeBoundingSphere();
    invalidate();
  }, [parts, invalidate]);
  return <instancedMesh ref={mesh} args={[undefined, undefined, parts.length]} castShadow receiveShadow>
    {shape === 'blocks' ? <boxGeometry/> : shape === 'rounds' ?
      <cylinderGeometry args={[.5,.45,1,16]}/> : <icosahedronGeometry args={[.5,1]}/>}
    <meshStandardMaterial roughness={.88}/>
  </instancedMesh>;
}
