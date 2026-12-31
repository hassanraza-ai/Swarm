import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useRef } from 'react';
import type { Group } from 'three';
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

function Station({ desk, selected, index, focus }: {
  desk: Desk; selected: boolean; index: number; focus: () => void;
}) {
  const shirt = ['#4979a5','#d58155','#627955'][index];
  const skin = ['#b67954','#e2aa78','#915f45'][index];
  const light = desk.state === 'Working' ? '#51dfb2' : desk.state === 'Offline' ? '#708081'
    : ['Needs answer','Blocked'].includes(desk.state) ? '#ff9956' : '#c6e8de';
  return <group position={[(index-1)*2.9,0,.4]} onClick={event => { event.stopPropagation(); focus(); }}>
    <Block at={[0,.025,0]} size={[2.65,.04,2.8]} color={selected ? '#8bb8a3' : '#dbceb3'}/>
    <Block at={[0,.88,.23]} size={[2.35,.15,1.12]} color="#c18755"/>
    {[-1,1].map(side => <Block key={side} at={[side,.47,.23]} size={[.13,.82,.91]} color="#304941"/>)}
    <Block at={[0,1.14,.5]} size={[.13,.37,.12]} color="#243033"/>
    <Block at={[0,1.53,.5]} size={[1.06,.67,.11]} color="#253336"/>
    <Block at={[0,1.53,.563]} size={[.94,.55,.025]} color={light}/>
    {[0,1,2].map(i => <Block key={i} at={[-.14+i*.05,1.68-i*.13,.583]} size={[.42+i*.1,.05,.025]} color="#436364"/>)}
    <Block at={[0,.99,-.12]} size={[.8,.05,.26]} color="#494e4c"/>
    <Block at={[.81,1.09,.1]} size={[.18,.26,.18]} color="#faf0d6"/>
    <Block at={[0,.38,-.78]} size={[.14,.65,.14]} color="#48565a"/>
    <Block at={[0,.69,-.78]} size={[.77,.15,.75]} color="#37504f"/>
    <Block at={[0,1,-1.1]} size={[.77,.8,.14]} color="#37504f"/>
    {desk.state !== 'Offline' && <group>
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

function Room({ desks, selected, select, tasks }: Props) {
  const { size, camera } = useThree();
  useLayoutEffect(() => {
    camera.zoom = Math.min(size.width/13.3, size.height/9.3);
    camera.lookAt(0,1.45,0);
    camera.updateProjectionMatrix();
  }, [size, camera]);
  return <>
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
    <group onClick={event => { event.stopPropagation(); tasks(); }}>
      <Block at={[0,2.18,-2.88]} size={[3.9,1.91,.14]} color="#315047"/>
      <Block at={[0,2.18,-2.79]} size={[3.66,1.69,.07]} color="#f8f6dd"/>
      {desks.map((desk,i) => <group key={desk.id}>
        <Block at={[(i-1)*1.13,2.79,-2.74]} size={[.86,.12,.06]} color="#477767"/>
        {desk.cards.slice(0,3).map(({task,state},j) =>
          <Block key={task.id} at={[(i-1)*1.13,2.44-j*.39,-2.73]} size={[.84,.31,.05]}
            color={state==='done'?'#6caf85':state==='failed'?'#e76c52':'#eab563'}/>)}
      </group>)}
    </group>
    <Block at={[3.34,.55,-2.48]} size={[2.1,1.1,.73]} color="#986849"/>
    <Block at={[3.34,1.13,-2.48]} size={[2.22,.11,.82]} color="#d8a772"/>
    <Plant at={[3.92,1.2,-2.44]}/><Plant at={[-4.32,0,2.24]}/>
    {desks.map((desk,i) => <Station key={desk.id} desk={desk} index={i} selected={selected===desk.id}
      focus={() => select(desk.id)}/>)}
  </>;
}

type Props = { desks: Desk[]; selected: string; select: (id: string) => void; tasks: () => void };
export default function Scene(props: Props) {
  return <div className="scene" aria-hidden="true">
    <Canvas orthographic shadows frameloop="demand" dpr={[1,1.6]} camera={{ position: [6,9,15] }}
      fallback={<p>Use the desk buttons below.</p>}>
      <Room {...props}/>
    </Canvas>
  </div>;
}
