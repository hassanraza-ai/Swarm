import { CameraMotion, OverviewResolution } from './camera-motion.js';
import { useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { Vector3 } from 'three';
import type { Desk } from './desks.js';
import { Batch, type Kit, type Point } from './furniture.js';

const ink = '#24373c', cream = '#fff2d2';
const swatches = ['#2d6967','#bf6147','#566593','#876094','#b58b35','#356285'];
const skins = ['#9d6241','#efb887','#d29061','#714b38','#e5a778'];
const hair = ['#382b24','#4b3120','#865732','#24252b','#633a2b'];

function lamp(state: string) {
  if (['Working','Planning','Reviewing'].includes(state)) return '#59e6bb';
  if (['Blocked','Budget hold','Needs answer','Stop requested'].includes(state)) return '#ff785b';
  if (['Queued','Waiting','Plan review','Held'].includes(state)) return '#f5c359';
  if (state === 'Booked elsewhere') return '#9396ef';
  return '#b4c7c6';
}

function teamKit(spots: Point[], width: number, depth: number, lights: string, active: number) {
  const kit: Kit = { blocks: [], rounds: [], leaves: [] };
  const block = (position: Point, size: Point, color: string) => kit.blocks.push({ position, size, color });
  const round = (position: Point, size: Point, color: string) => kit.rounds.push({ position, size, color });
  block([0,-.23,0], [width,.42,depth], '#9c6745');
  block([0,-.13,0], [width+.02,.13,depth+.02], '#d3a577');
  const boards = Math.ceil(depth / .39);
  for (let i = 0; i < boards; i++) {
    block([0,0,(i + .5)*depth/boards-depth/2], [width,.06,depth/boards-.009], ['#e6bc8c','#eac89b','#ebbe89'][i%3]);
  }
  const back = .08-depth/2;
  block([0,1.17,back], [width,2.36,.16], '#9bbcb2');
  block([0,2.38,back], [width+.04,.1,.21], cream);
  const windows = Math.round(width/3.2);
  for (let i = 0; i < windows; i++) {
    const w = (width-2.6)/windows, x = (i-(windows-1)/2)*w;
    block([x,1.46,back+.11], [w-.23,1.42,.11], cream);
    for (const side of [-1,1]) block([x+side*(w-.35)/4,1.47,back+.18], [(w-.51)/2,1.22,.06], '#aed4df');
    block([x,.77,back+.22], [w-.15,.1,.42], cream);
  }
  for (const side of [-1,1]) {
    const x = (width/2-.64)*side;
    round([x,.43,back+.63], [.72,.8,.72], '#b45d40');
    round([x,.79,back+.63], [.78,.18,.78], '#dc9264');
    for (let i = -2; i <= 2; i++) kit.leaves.push({ position: [x+i*.14,1.18,back+.67+Math.sin(i*4)*.22],
      size: [.32,1.2,.35], tilt: -i*.45, color: ['#416e4a','#78a656','#326347','#6b955a','#438457'][i+2] });
  }

  const colors = lights.split(',');
  spots.forEach(([x,,z], i) => {
    const shirt = swatches[i%swatches.length], skin = skins[i%skins.length], cap = hair[(i*3)%hair.length];
    const part = (dx: number, y: number, dz: number, w: number, h: number, d: number, color: string) =>
      block([x+dx,y,z+dz],[w,h,d],color);
    part(0,.06,0,2.73,.045,2.83,i === active ? '#15684e' : '#e3dabf');
    part(0,.09,0,2.56,.025,2.66,i === active ? '#83c0a3' : ['#ced7c4','#bcd1cc','#dbc8b9','#bcc9d5'][i%4]);
    for (const side of [-1,1]) part(side*.94,.48,.56,.12,.79,.95,ink);
    part(0,.91,.56,2.24,.17,1.2,'#ad734f');
    part(0,1,.56,2.24,.07,1.2,'#f8d5a2');
    part(0,1.08,.79,.53,.075,.34,ink);
    part(0,1.29,.79,.1,.46,.11,ink);
    part(0,1.56,.79,1.07,.7,.09,ink);
    part(0,1.56,.85,.96,.57,.04,'#264751');
    for (let l = 0; l < 3; l++) part(-.14+l*.06,1.7-l*.14,.88,.46+l*.08,.06,.02,colors[i]);
    part(0,1.09,.24,.79,.08,.25,'#394a50');
    round([x+.82,1.18,z+.51],[.21,.29,.21],cream);
    round([x+.82,1.33,z+.51],[.17,.02,.17],'#563729');
    round([x,.18,z-.55],[.7,.12,.7],ink);
    part(0,.4,-.55,.14,.48,.15,ink);
    part(0,.69,-.55,.83,.19,.75,shirt);
    part(0,1.13,-.9,.83,.95,.14,shirt);
    part(0,1.18,-.45,.6,.8,.51,shirt);
    part(0,1.86,-.4,.62,.61,.58,skin);
    part(0,2.15,-.46,.68,.22,.66,cap);
    part(0,1.92,-.7,.67,.41,.16,cap);
    if (i%3 === 2) round([x,2.35,z-.56],[.37,.36,.37],cap);
    for (const side of [-1,1]) {
      part(side*.14,1.88,-.1,.065,.075,.04,ink);
      part(side*.38,1.24,-.18,.18,.21,.58,shirt);
      part(side*.33,1.19,.16,.18,.17,.19,skin);
      part(side*.17,.74,0,.23,.25,.73,ink);
      part(side*.17,.51,.3,.22,.54,.22,ink);
    }
    part(-.87,1.16,.52,.22,.32,.22,ink);
    round([x-.87,1.39,z+.52],[.29,.25,.29],colors[i]);
  });
  return kit;
}

export function TeamScene({ desks, selected, angle, labels, select }: {
  desks: Desk[]; selected: string; angle: number; labels: (HTMLSpanElement | null)[];
  select: (id: string, zoomed?: boolean) => void;
}) {
  const { size, camera, invalidate, gl } = useThree();
  const count = desks.length, columns = Math.ceil(Math.sqrt(count * 1.24)), rows = Math.ceil(count / columns);
  const width = columns * 3.15 + .94, depth = rows * 3.34 + 1.8;
  const spots = useMemo<Point[]>(() => Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    const inRow = Math.min(columns, count - row * columns);
    return [((i % columns) - (inRow-1)/2)*3.15, 0, (row-(rows-1)/2)*3.34+.55];
  }), [columns, rows, count]);
  const active = desks.findIndex(d => d.id === selected);
  const lights = desks.map(d => lamp(d.state)).join(',');
  const kit = useMemo(() => teamKit(spots, width, depth, lights, active), [spots, width, depth, lights, active]);
  const goal = (angle-1)*.26 + .09;
  const heading = useRef(goal);
  const point = useMemo(() => new Vector3(), []);
  const motion = useMemo(() => new CameraMotion(), []);
  useLayoutEffect(() => { motion.restart(performance.now()); invalidate(); }, [goal, motion, invalidate]);
  useLayoutEffect(() => { invalidate(); }, [spots, size, active, invalidate]);
  const resolution = useMemo(() => new OverviewResolution(), []);
  useLayoutEffect(() => () => {
    if (gl.getPixelRatio() < 1) gl.setPixelRatio(1);
  }, [gl]);
  useFrame(() => {
    const now = performance.now();
    const weight = motion.step(now, matchMedia('(prefers-reduced-motion: reduce)').matches);
    const moving = weight < 1 && heading.current !== goal;
    // Scale just the drawing buffer. Labels and hit targets stay in CSS pixels.
    gl.setPixelRatio(resolution.ratio(now, moving, size.width));
    heading.current = moving ? heading.current + (goal-heading.current)*weight : goal;
    const x = Math.sin(heading.current), z = Math.cos(heading.current);
    camera.position.set(18*x, 31, 18*z);
    camera.lookAt(0,1,0);
    camera.zoom = .95*Math.min(size.width/(width*z+depth*Math.abs(x)),
      size.height/((depth*z+width*Math.abs(x))*.866+1.8));
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    spots.forEach(([x,,z], i) => {
      const label = labels[i];
      if (!label) return;
      const pos = point.set(x,.95,z+1.48).project(camera);
      label.style.transform = 'translate(-50%, -50%) translate(' + Math.round((pos.x+1)*size.width/2) +
        'px,' + Math.round((1-pos.y)*size.height/2) + 'px)';
      label.style.maxWidth = Math.max(18, camera.zoom * 2.55) + 'px';
    });
    if (moving) invalidate();
  });
  return <>
    <color attach="background" args={['#dbe5db']}/>
    <hemisphereLight args={['#fff9ec','#e9cebc',2]}/>
    <directionalLight position={[-8,16,10]} intensity={2} castShadow
      shadow-autoUpdate={false} shadow-needsUpdate={true} shadow-mapSize={[1024,1024]} shadow-camera-left={-15} shadow-camera-right={15}
      shadow-camera-top={15} shadow-camera-bottom={-15} shadow-bias={-.00035} shadow-normalBias={.018}/>
    <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.46,0]} receiveShadow>
      <planeGeometry args={[60,60]}/><shadowMaterial opacity={.18} transparent/>
    </mesh>
    <Batch parts={kit.blocks} shape="blocks"/>
    <Batch parts={kit.rounds} shape="rounds"/>
    <Batch parts={kit.leaves} shape="leaves"/>
    {spots.map(([x,,z], i) => <mesh key={desks[i].id} position={[x,1,z]}
      onClick={e => { e.stopPropagation(); select(desks[i].id); }}
      onDoubleClick={e => { e.stopPropagation(); select(desks[i].id,true); }}>
      <boxGeometry args={[2.78,2.3,2.88]}/><meshBasicMaterial visible={false}/>
    </mesh>)}
  </>;
}
