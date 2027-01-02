import { CameraMotion } from './camera-motion.js';
import { TeamScene } from './team-scene.js';
import { useSceneHost } from './renderer.js';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { Vector3, type Group } from 'three';
import type { Wall } from './wall.js';
import type { Desk } from './desks.js';

type XYZ = [number, number, number];
function Block({ at, size, color }: { at: XYZ; size: XYZ; color: string }) {
  return <mesh position={at} castShadow receiveShadow>
    <boxGeometry args={size}/><meshStandardMaterial color={color}/>
  </mesh>;
}

function Plant({ at }: { at: XYZ }) {
  return <group position={at}>
    <mesh position={[0,.29,0]} castShadow><cylinderGeometry args={[.32,.23,.56,10]}/>
      <meshStandardMaterial color="#ce724e"/></mesh>
    {[0,1,2,3,4,5].map(i => <group key={i} rotation={[0,i * 2.4,0]}>
      <mesh position={[.13,.77 + i*.07,0]} rotation={[0,0,-.65+i*.08]} scale={[.18,.48,.1]} castShadow>
        <sphereGeometry args={[1,8,6]}/><meshStandardMaterial color={i%2 ? '#498059' : '#86ae65'}/>
      </mesh>
    </group>)}
  </group>;
}

function Arm({ side, skin, shirt, working }: {
  side: number; skin: string; shirt: string; working: boolean;
}) {
  const arm = useRef<Group>(null);
  useFrame(({ clock, invalidate }) => {
    if (!arm.current) return;
    const animate = working && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    arm.current.rotation.x = animate ? .1 * Math.sin(clock.elapsedTime * 9) * side : 0;
    if (animate) invalidate();
  });
  return <group ref={arm} position={[.38*side,1.14,-.72]}>
    <Block at={[0,0,.22]} size={[.17,.2,.51]} color={shirt}/>
    <Block at={[-.02*side,-.02,.52]} size={[.16,.15,.16]} color={skin}/>
  </group>;
}

function Station({ desk, selected, index, focus, zoom }: {
  desk: Desk; selected: boolean; index: number; focus: () => void; zoom: () => void;
}) {
  const shirt = ['#4979a5','#d58155','#627955'][index];
  const skin = ['#b67954','#e2aa78','#915f45'][index];
  const reviewing = desk.state === 'Reviewing';
  const paused = desk.stopping || desk.state === 'Room paused' || desk.state === 'Computer paused';
  const disconnected = ['Offline', 'Lost contact', 'Status unknown'].includes(desk.state);
  const seat = disconnected ? '#acbab8' : '#37504f';
  const light = paused ? '#523e2b' : disconnected ? '#435052' : desk.booking ? '#a1aee5'
    : desk.state === 'Working' ? '#51dfb2'
    : reviewing ? '#263345' : desk.state === 'Planning' ? '#aacfeb'
    : ['Needs answer','Blocked'].includes(desk.state) ? '#ff9956' : '#c6e8de';
  return <group position={[(index-1)*2.9,0,.4]} onClick={event => { event.stopPropagation(); focus(); }}
    onDoubleClick={event => { event.stopPropagation(); zoom(); }}>
    <Block at={[0,.025,0]} size={[2.65,.04,2.8]} color={selected ? '#8bb8a3' : '#dbceb3'}/>
    <Block at={[0,.88,.23]} size={[2.35,.15,1.12]} color="#c18755"/>
    {[-1,1].map(side => <Block key={side} at={[side,.47,.23]} size={[.13,.82,.91]} color="#304941"/>)}
    <Block at={[0,1.14,.5]} size={[.13,.37,.12]} color="#243033"/>
    <Block at={[0,1.53,.5]} size={[1.06,.67,.11]} color="#253336"/>
    <Block at={[0,1.53,.563]} size={[.94,.55,.025]} color={light}/>
    {disconnected ? <group position={[0,1.53,.584]} rotation={[0,0,Math.PI / 4]}>
      <Block at={[0,0,0]} size={[.46,.08,.024]} color="#e3b7a4"/>
      <Block at={[0,0,0]} size={[.08,.46,.026]} color="#e3b7a4"/>
    </group> : paused ? [-1,1].map(side =>
      <Block key={side} at={[.11*side,1.53,.583]} size={[.1,.34,.025]} color="#ffd584"/>) : reviewing ? <>
      <Block at={[-.09,1.66,.583]} size={[.65,.07,.025]} color="#ff9987"/>
      <Block at={[-.04,1.52,.583]} size={[.75,.07,.025]} color="#84e0af"/>
      <Block at={[-.14,1.38,.583]} size={[.55,.07,.025]} color="#84e0af"/>
    </> : [0,1,2].map(i => <Block key={i} at={[-.14+i*.05,1.68-i*.13,.583]} size={[.42+i*.1,.05,.025]} color="#436364"/>)}
    <Block at={[0,.99,-.12]} size={[.8,.05,.26]} color="#494e4c"/>
    <Block at={[.81,1.09,.1]} size={[.18,.26,.18]} color="#faf0d6"/>
    <Block at={[0,.38,-.78]} size={[.14,.65,.14]} color="#48565a"/>
    <Block at={[0,.69,-.78]} size={[.77,.15,.75]} color={seat}/>
    <Block at={[0,1,-1.1]} size={[.77,.8,.14]} color={seat}/>
    {!paused && !desk.booking && !disconnected && <group>
      <Block at={[0,1.15,-.77]} size={[.63,.82,.51]} color={shirt}/>
      {[-1,1].map(side => <group key={side}>
        <Arm side={side} skin={skin} shirt={shirt} working={desk.state === 'Working'}/>
        <Block at={[.19*side,.47,-.45]} size={[.21,.57,.25]} color="#2a3d50"/>
      </group>)}
      <Block at={[0,1.84,-.7]} size={[.61,.61,.55]} color={skin}/>
      <Block at={[0,2.1,-.73]} size={[.67,.24,.63]} color="#422e26"/>
      <Block at={[0,1.91,-.95]} size={[.64,.37,.18]} color="#422e26"/>
      {[-1,1].map(side => <Block key={side} at={[.14*side,1.86,-.412]} size={[.06,.08,.03]} color="#271a1b"/>)}
    </group>}
  </group>;
}

type Projection = { labels: (HTMLSpanElement | null)[]; screen: React.RefObject<HTMLDivElement | null> };
function Camera({ index, angle, zoomed, labels, screen }: Projection & {
  index: number; angle: number; zoomed: boolean;
}) {
  const { size, camera, invalidate } = useThree();
  const destination = new Vector3(zoomed ? (index - 1) * 2.9 : 0, zoomed ? 1.18 : 1.45, zoomed ? .28 : 0);
  const zoom = Math.min(size.width / (zoomed ? 5.6 : 13.3), size.height / (zoomed ? 3.95 : 9.3));
  const azimuth = [.02, .38, .78][angle];
  const target = useRef(destination.clone());
  const heading = useRef(azimuth);
  const scale = useRef(zoom);
  const point = useRef(new Vector3());
  const motion = useMemo(() => new CameraMotion(), []);
  useLayoutEffect(() => {
    motion.restart(performance.now());
    invalidate();
  }, [index, angle, zoomed, zoom, motion, invalidate]);
  useFrame(() => {
    const weight = motion.step(performance.now(), matchMedia('(prefers-reduced-motion: reduce)').matches);
    const animate = weight < 1 && (!target.current.equals(destination) ||
      heading.current !== azimuth || scale.current !== zoom);
    if (animate) {
      target.current.lerp(destination, weight);
      heading.current += (azimuth - heading.current) * weight;
      scale.current += (zoom - scale.current) * weight;
    } else {
      target.current.copy(destination);
      heading.current = azimuth;
      scale.current = zoom;
    }
    camera.position.set(16 * Math.sin(heading.current), 7.55, 16 * Math.cos(heading.current)).add(target.current);
    camera.lookAt(target.current);
    camera.zoom = scale.current;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    labels.forEach((label, i) => {
      if (!label) return;
      const pos = point.current.set((i - 1) * 2.9, 0, 2.1).project(camera);
      const transform = 'translate(-50%, -10%) translate(' + Math.round((pos.x + 1) * size.width / 2) + 'px,' +
        Math.round((1 - pos.y) * size.height / 2) + 'px)';
      if (label.style.transform !== transform) label.style.transform = transform;
    });
    // Orthographic projection is affine. Project three corners so the live
    // HTML stays on the screen through rotation without a texture upload.
    if (screen.current) {
      const project = (x: number, y: number) => {
        const pos = point.current.set(x, y, -2.78).project(camera);
        return [(pos.x + 1) * size.width / 2, (1 - pos.y) * size.height / 2];
      };
      const [x, y] = project(-2.5, 3.23);
      const [right, top] = project(2.5, 3.23);
      const [left, bottom] = project(-2.5, 1.33);
      const matrix = [(right-x)/500, (top-y)/500, (left-x)/190, (bottom-y)/190, x, y];
      const transform = 'matrix(' + matrix.join(',') + ')';
      if (screen.current.style.transform !== transform) screen.current.style.transform = transform;
    }
    if (animate) invalidate();
  });
  return null;
}

function Room({ desks, selected, select, showWall, zoomed, angle, labels, screen }: Props & Projection) {
  return <>
    <Camera index={desks.findIndex(desk => desk.id === selected)} angle={angle} zoomed={zoomed} labels={labels} screen={screen}/>
    <hemisphereLight args={['#fffcf4','#fff0db',1.65]}/>
    <directionalLight position={[4,9,6]} intensity={2} castShadow
      shadow-mapSize={[1024,1024]} shadow-camera-left={-8} shadow-camera-right={8}
      shadow-camera-top={8} shadow-camera-bottom={-8} shadow-bias={-.0004}/>
    <Block at={[0,-.25,0]} size={[10,.45,6]} color="#a76d46"/>
    <Block at={[0,0,0]} size={[10,.06,6]} color="#f2d8ae"/>
    <Block at={[0,1.75,-3]} size={[10,3.5,.15]} color="#749b90"/>
    <Block at={[-5,1.75,0]} size={[.15,3.5,6.15]} color="#b3ccbb"/>
    <Block at={[-4.9,2.1,0]} size={[.08,1.95,4]} color="#e7f8fb"/>
    {[-2,-1,0,1,2].map(z => <Block key={z} at={[-4.82,2.1,z]} size={[.12,2,.07]} color="#fef7e5"/>)}
    <Block at={[-4.79,1.12,0]} size={[.32,.1,4.25]} color="#fef7e5"/>
    <group onClick={event => { event.stopPropagation(); showWall(); }}>
      <Block at={[0,2.28,-2.88]} size={[5.2,2.1,.14]} color="#18392f"/>
      <Block at={[0,2.28,-2.81]} size={[5,1.9,.06]} color="#214839"/>
    </group>
    <Block at={[3.34,.55,-2.48]} size={[2.1,1.1,.73]} color="#986849"/>
    <Block at={[3.34,1.13,-2.48]} size={[2.22,.11,.82]} color="#d8a772"/>
    <Plant at={[3.92,1.2,-2.44]}/><Plant at={[-4.32,0,2.24]}/>
    {desks.map((desk,i) => <Station key={desk.id} desk={desk} index={i} selected={selected===desk.id}
      focus={() => select(desk.id)} zoom={() => select(desk.id, true)}/>)}
  </>;
}

type Props = { overview: boolean; ready: () => void; fail: () => void; desks: Desk[]; angle: number; zoomed: boolean; selected: string; select: (id: string, zoomed?: boolean) => void; wall: Wall; showWall: () => void };
export default function Scene(props: Props) {
  const screen = useRef<HTMLDivElement>(null);
  const stage = useSceneHost(props.fail);
  const { counts, items, stale } = props.wall;
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  return <div ref={stage} className="scene" aria-hidden="true">
    <Canvas onCreated={props.ready} orthographic shadows frameloop="demand" dpr={props.overview ? 1 : [1,1.6]} camera={{ position: [6,9,15] }}
      fallback={<p>Use the desk buttons below.</p>}>
      {props.overview ? <TeamScene {...props} labels={labels.current}/>
        : <Room {...props} labels={labels.current} screen={screen}/>}
    </Canvas>
    {!props.overview && !props.zoomed && <div className="wall-screen" ref={screen}>
      <div><b>TEAM WALL</b><span>{stale ? 'LAST KNOWN' : items.length + (items.length === 1 ? ' TASK' : ' TASKS')}</span></div>
      {items.length ? <div className="wall-stats">
        <span><b>{counts.Blocked}</b>Blocked</span>
        <span><b>{counts.Active}</b>Active</span>
        <span><b>{counts.Done}</b>Done</span>
      </div> : <strong>Awaiting plan</strong>}
    </div>}
    {!props.zoomed && props.desks.map((desk, i) => <span key={desk.id} className={props.overview ? 'nameplate seat-label' : 'nameplate'}
      data-active={desk.id === props.selected} ref={node => { labels.current[i] = node; }}>
      {props.overview && <b>{i+1}</b>}<span>{props.overview && desk.id === '$lead' ? 'Lead' : desk.title.split(' · ')[0]}</span></span>)}
  </div>;
}
