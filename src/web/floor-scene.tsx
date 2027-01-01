import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { Color, Object3D, Vector3, type InstancedMesh } from 'three';
import type { FloorRoom } from './lobby.js';
import { useSceneHost } from './renderer.js';

type Point = [number, number, number];
type Part = { position: Point; size: Point; color: string; tilt?: number };
type Kit = { blocks: Part[]; rounds: Part[]; leaves: Part[] };

// A room has three draw calls, independent of how many books, floorboards,
// desk parts or people are visible. Rebuild only when the visible state changes.
function Batch({ parts, shape }: { parts: Part[]; shape: keyof Kit }) {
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

const palettes = [
  ['#669b91', '#c4d8c3', '#356c66', '#d68946'],
  ['#7293ae', '#c6d5da', '#355470', '#df8749'],
  ['#b68161', '#e6caa7', '#984e40', '#678679'],
  ['#9185aa', '#d2cbdc', '#664e80', '#db9f50'],
];
const wood = '#c28959', cream = '#fff2d8', ink = '#243c3d';

function buildRoom(slot: number, selected: boolean, light: string, seats: string): Kit {
  const kit: Kit = { blocks: [], rounds: [], leaves: [] };
  const block = (position: Point, size: Point, color: string) => kit.blocks.push({ position, size, color });
  const round = (position: Point, size: Point, color: string) => kit.rounds.push({ position, size, color });
  const [wall, carpet, accent, contrast] = palettes[slot];
  const plant = (x: number, y: number, z: number) => {
    round([x,y+.26,z], [.58,.52,.58], '#cc7348');
    round([x,y+.51,z], [.62,.1,.62], '#f29965');
    for (let i = -2; i <= 2; i++) {
      kit.leaves.push({ position: [x+i*.13, y+.88-Math.abs(i)*.08, z+Math.sin(i*3.8)*.19],
        size: [.32,.84,.32], tilt: -i*.54, color: ['#4b8862','#77a450','#34644d','#579565','#95b76a'][i+2] });
    }
  };

  // Timber plinth, parquet strips, rear wall and cutaway window.
  block([0,-.24,0], [6.72,.44,5.12], '#946142');
  block([0,-.13,0], [6.76,.15,5.16], selected ? '#fff5ab' : '#bc8659');
  for (let i = 0; i < 12; i++) block([0,-.015,(i-5.5)*.42], [6.64,.08,.415],
    ['#eec996','#f2d5a9','#f0cf9d'][i%3]);
  block([0,1.14,-2.46], [6.68,2.3,.17], wall);
  block([0,2.32,-2.46], [6.78,.11,.22], cream);
  block([-3.25,1.14,-.5], [.19,2.3,3.94], carpet);
  block([-3.13,1.36,-.51], [.09,1.42,2.96], '#c2e1e7');
  for (let i = 0; i < 4; i++) block([-3.06,1.36,-1.97+i*.98], [.08,1.47,.07], cream);
  for (const y of [.63,2.1]) block([-3.04,y,-.51], [.21,.09,3.12], cream);
  block([-3.25,2.32,-.5], [.24,.11,4], cream);
  block([0,.04,.4], [5.3,.04,3.35], carpet);
  for (const x of [-2.52,2.52]) block([x,.064,.4], [.04,.012,3.14], cream);
  for (const z of [-1.16,1.96]) block([0,.064,z], [5.08,.012,.04], cream);

  // Low cabinets, reference shelves and a colour-coded room beacon.
  block([1.94,.45,-1.99], [2.35,.86,.69], wood);
  block([1.94,.91,-1.99], [2.42,.08,.75], '#efd19f');
  for (const x of [1.22,1.96,2.7]) {
    block([x,.46,-1.63], [.7,.68,.06], '#aa7145');
    block([x,.58,-1.58], [.2,.045,.07], cream);
  }
  plant(2.65,.96,-2);
  plant(-2.78,.04,1.97);
  block([-1.86,1.41,-2.19], [1.91,.1,.44], wood);
  for (let i = 0; i < 8; i++) {
    const h = .32 + .07*((slot+i)%4);
    block([-2.59+.18*i,1.46+h/2,-2.18], [.155,h,.29], [contrast,cream,ink,carpet][(slot+i)%4]);
  }
  block([-.04,1.36,-2.29], [1.26,1.26,.09], cream);
  block([-.04,1.36,-2.23], [1.08,1.08,.06], accent);
  for (const side of [-1,1]) {
    block([-.04+side*.22,1.57,-2.18], [.35,.33,.05], side < 0 ? contrast : cream);
    block([-.04+side*.22,1.15,-2.18], [.35,.33,.05], side < 0 ? cream : contrast);
  }
  round([1.37,1.03,-2], [.43,.16,.43], ink);
  round([1.37,1.28,-2], [.3,.37,.3], light);

  for (let index = 0; index < 2; index++) {
    const x = index ? 1.18 : -1.18;
    const person = seats[index];
    for (const side of [-1,1]) block([x+.9*side,.42,.66], [.13,.77,.91], ink);
    block([x,.87,.66], [2.14,.15,1.12], wood);
    block([x,.96,.66], [2.14,.06,1.12], '#edbc82');
    round([x,1.04,.91], [.43,.08,.43], ink);
    block([x,1.21,.91], [.11,.33,.11], ink);
    block([x,1.53,.91], [1.03,.66,.11], ink);
    block([x,1.53,.98], [.93,.55,.04], person ? '#213d43' : '#a3bcc1');
    if (person) {
      for (let i = 0; i < 3; i++) block([x-.12+i*.06,1.66-i*.13,1.006], [.45+i*.1,.054,.018],
        person === 'R' && i === 0 ? '#ff987f' : '#85e8bf');
    }
    block([x,1.03,.37], [.72,.07,.25], '#45595a');
    round([x+.76,1.13,.44], [.19,.26,.19], cream);
    block([x,.32,-.34], [.12,.59,.12], ink);
    round([x,.12,-.34], [.62,.1,.62], ink);
    block([x,.64,-.34], [.72,.17,.76], accent);
    block([x,1.02,-.74], [.72,.93,.13], accent);
    if (person) {
      const skin = ['#a36944','#e3ae80','#8c5740','#be865a'][(slot+index)%4];
      const shirt = index ? accent : contrast;
      block([x,1.1,-.31], [.56,.78,.49], shirt);
      block([x,1.75,-.29], [.59,.57,.58], skin);
      block([x,2.02,-.34], [.65,.2,.67], '#443128');
      block([x,1.86,-.55], [.65,.27,.23], '#443128');
      for (const dir of [-1,1]) {
        block([x+.14*dir,1.79,.01], [.06,.08,.04], ink);
        block([x+.34*dir,1.18,-.07], [.17,.18,.55], shirt);
        block([x+.32*dir,1.16,.25], [.16,.15,.17], skin);
      }
    }
  }
  return kit;
}

function position(index: number, count: number): Point {
  return [count === 1 ? 0 : (index % 2 ? 3.5 : -3.5), 0, count <= 2 ? 0 : (index > 1 ? 2.85 : -2.85)];
}

const Furniture = memo(function Furniture({ slot, selected, light, seats }: {
  slot: number; selected: boolean; light: string; seats: string;
}) {
  const room = useMemo(() => buildRoom(slot, selected, light, seats), [slot, selected, light, seats]);
  return <>{(['blocks','rounds','leaves'] as const).map(shape =>
    <Batch key={shape} parts={room[shape]} shape={shape}/>)}</>;
});

type Props = {
  rooms: FloorRoom[]; selected: string; labels: (HTMLButtonElement | null)[];
  choose: (id: string) => void; enter: (id: string) => void;
  ready: () => void; fail: () => void; stale: boolean;
};

function Floor({ rooms, selected, labels, choose, enter, stale }: Props) {
  const { size, camera, invalidate } = useThree();
  const count = rooms.length;
  const point = useMemo(() => new Vector3(), []);
  useLayoutEffect(() => {
    camera.zoom = Math.min(size.width / (count === 1 ? 9.1 : 17.8),
      size.height / (count === 1 ? 9.4 : count === 2 ? 11.1 : 15.3));
    camera.lookAt(0,1.36,0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    invalidate();
  }, [size, camera, count, invalidate]);
  useFrame(() => {
    rooms.forEach((_, index) => {
      const label = labels[index];
      if (!label) return;
      const [x,,z] = position(index, count);
      point.set(x,2.66,z-1.96).project(camera);
      label.style.left = (1 + point.x)*50 + '%';
      label.style.top = (1 - point.y)*50 + '%';
    });
  });
  return <>
    <hemisphereLight args={['#fff9ee','#e9cebc',1.95]}/>
    <directionalLight position={[5,13,8]} intensity={2.05} castShadow
      shadow-mapSize={[1536,1536]} shadow-camera-left={-10} shadow-camera-right={10}
      shadow-camera-top={10} shadow-camera-bottom={-10} shadow-bias={-.00035} shadow-normalBias={.018}/>
    <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.48,0]} receiveShadow>
      <planeGeometry args={[40,40]}/><shadowMaterial opacity={.18} transparent/>
    </mesh>
    {rooms.map(({ project, staffed }, i) => {
      const light = stale ? '#829391' : project.phase === 'blocked' ? '#f27954' :
        project.budget?.held || ['owner_input','review'].includes(project.phase) ? '#ffc440' :
        staffed.length ? '#71e4b1' : '#d4e7e3';
      return <group key={project.id} position={position(i, count)}
        onClick={e => { e.stopPropagation(); choose(project.id); }}
        onDoubleClick={e => { e.stopPropagation(); enter(project.id); }}>
        <Furniture slot={i} selected={selected === project.id} light={light}
          seats={staffed.slice(0,2).map(card => card.desk === '$reviewer' ? 'R' : 'W').join('')}/>
      </group>;
    })}
  </>;
}

export default function FloorScene(props: Props) {
  const stage = useSceneHost(props.fail);
  return <div ref={stage} className="lobby-surface" aria-hidden="true">
    <Canvas orthographic shadows frameloop="demand" dpr={[1,1.6]} camera={{ position: [6,20,16] }}
      onCreated={props.ready}>
      <Floor {...props}/>
    </Canvas>
  </div>;
}
