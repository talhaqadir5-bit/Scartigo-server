import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Float, Sparkles } from '@react-three/drei';
import * as THREE from 'three';

// Brand palette (matches the Scartigo mobile app)
const C = { orange: '#FF9E20', lime: '#D8F581', forest: '#103F32', teal: '#215E61', ink: '#06150F' };
const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const Glow = ({ color = C.orange, intensity = 1.4, ...p }) => (
  <meshStandardMaterial color={color} emissive={color} emissiveIntensity={intensity} toneMapped={false} {...p} />
);

function Edges({ geometry, color = C.orange }) {
  const geo = useMemo(() => new THREE.EdgesGeometry(geometry, 20), [geometry]);
  return <lineSegments geometry={geo}><lineBasicMaterial color={color} /></lineSegments>;
}

// ---- Holographic shopping cart: the Scartigo trolley ----
function HoloCart(props) {
  const basket = useMemo(() => new THREE.CylinderGeometry(1.55, 1.05, 1.15, 4, 1, true), []);
  const g = useRef();
  useFrame((s, dt) => { if (!reduceMotion && g.current) g.current.rotation.y += dt * 0.35; });
  return (
    <group ref={g} {...props}>
      <group position={[0, 0.15, 0]} rotation={[0, Math.PI / 4, 0]} scale={[1.15, 1, 0.8]}>
        <mesh geometry={basket}><meshStandardMaterial color={C.forest} transparent opacity={0.45} side={THREE.DoubleSide} roughness={0.3} metalness={0.4} /></mesh>
        <Edges geometry={basket} />
        {[-0.35, 0, 0.35].map((y) => (
          <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, Math.PI / 4]} scale={1 - (0.35 - y) * 0.19}>
            <torusGeometry args={[1.28, 0.012, 4, 4]} /><Glow color={C.lime} intensity={0.8} />
          </mesh>
        ))}
      </group>
      {/* handle */}
      <mesh position={[-1.55, 1.05, 0]} rotation={[0, 0, -0.5]}><boxGeometry args={[0.9, 0.07, 0.07]} /><Glow /></mesh>
      <mesh position={[-1.1, 0.55, 0]} rotation={[0, 0, -0.5]}><boxGeometry args={[0.07, 1.0, 0.07]} /><Glow color={C.lime} intensity={0.9} /></mesh>
      {/* wheels */}
      {[[-0.75, 0.55], [0.75, 0.55], [-0.75, -0.55], [0.75, -0.55]].map(([x, z], i) => (
        <mesh key={i} position={[x * 0.9, -0.7, z * 0.75]} rotation={[0, 0, 0]}><torusGeometry args={[0.13, 0.05, 8, 20]} /><Glow color={C.lime} /></mesh>
      ))}
      {/* products inside */}
      <Float speed={2} floatIntensity={0.4} rotationIntensity={0.4}>
        <mesh position={[-0.45, 0.85, 0.1]}><boxGeometry args={[0.45, 0.8, 0.4]} /><Glow color={C.orange} intensity={0.6} /></mesh>
        <mesh position={[0.35, 0.75, -0.1]}><cylinderGeometry args={[0.22, 0.22, 0.7, 20]} /><Glow color={C.lime} intensity={0.5} /></mesh>
        <mesh position={[0.75, 0.7, 0.25]} rotation={[0.2, 0.5, 0.1]} scale={[1, 1.2, 0.35]}><boxGeometry args={[0.55, 0.6, 0.6]} /><Glow color="#5FD4C4" intensity={0.5} /></mesh>
      </Float>
    </group>
  );
}

// ---- Product shapes orbiting the cart ----
const SHAPES = [
  (c) => <><cylinderGeometry args={[0.28, 0.28, 0.7, 24]} /></>,
  () => <boxGeometry args={[0.55, 0.75, 0.38]} />,
  () => <capsuleGeometry args={[0.2, 0.55, 6, 16]} />,
  () => <octahedronGeometry args={[0.4]} />,
  () => <boxGeometry args={[0.7, 0.45, 0.45]} />,
];
function Orbit({ radius = 3.6, count = 7, speed = 0.18 }) {
  const g = useRef();
  const items = useMemo(() => Array.from({ length: count }, (_, i) => ({
    a: (i / count) * Math.PI * 2, y: Math.sin(i * 1.7) * 0.9, shape: SHAPES[i % SHAPES.length],
    color: [C.orange, C.lime, '#5FD4C4', C.orange, '#FFC46B', C.lime, '#5FD4C4'][i % 7],
  })), [count]);
  useFrame((s, dt) => { if (!reduceMotion && g.current) g.current.rotation.y -= dt * speed; });
  return (
    <group ref={g}>
      {items.map((it, i) => (
        <Float key={i} speed={1.5 + (i % 3) * 0.4} floatIntensity={1.2} rotationIntensity={1.4}>
          <mesh position={[Math.cos(it.a) * radius, it.y, Math.sin(it.a) * radius]}>
            {it.shape(it.color)}<Glow color={it.color} intensity={0.55} roughness={0.25} metalness={0.2} />
          </mesh>
        </Float>
      ))}
    </group>
  );
}

// ---- Barcode scan frame with sweeping beam: the app's core "Scan" moment ----
function ScanFrame({ position = [0, 0, 2.4], size = 2.6 }) {
  const beam = useRef();
  useFrame(({ clock }) => {
    if (!beam.current) return;
    const t = reduceMotion ? 0.5 : (Math.sin(clock.elapsedTime * 1.6) + 1) / 2;
    beam.current.position.y = (t - 0.5) * size;
    beam.current.material.opacity = 0.35 + t * 0.45;
  });
  const h = size / 2, L = 0.55, T = 0.045;
  const corners = [[-1, 1], [1, 1], [-1, -1], [1, -1]];
  return (
    <group position={position}>
      {corners.map(([sx, sy], i) => (
        <group key={i} position={[sx * h, sy * h, 0]}>
          <mesh position={[-sx * L / 2, 0, 0]}><boxGeometry args={[L, T, T]} /><Glow color={C.lime} intensity={1.8} /></mesh>
          <mesh position={[0, -sy * L / 2, 0]}><boxGeometry args={[T, L, T]} /><Glow color={C.lime} intensity={1.8} /></mesh>
        </group>
      ))}
      <mesh ref={beam}><planeGeometry args={[size - 0.2, 0.05]} /><meshBasicMaterial color={C.orange} transparent opacity={0.7} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} /></mesh>
    </group>
  );
}

// camera parallax that follows the pointer
function Rig({ strength = 1, base = [0, 1.2, 8.5] }) {
  useFrame(({ camera, pointer }) => {
    if (reduceMotion) return;
    camera.position.x += (pointer.x * 1.4 * strength - camera.position.x + base[0]) * 0.04;
    camera.position.y += (pointer.y * 0.7 * strength + base[1] - camera.position.y) * 0.04;
    camera.lookAt(0, 0, 0);
  });
  return null;
}

function Floor() {
  return (
    <group position={[0, -1.9, 0]}>
      <gridHelper args={[40, 40, C.teal, '#0E3A32']} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}><circleGeometry args={[6, 64]} /><meshBasicMaterial color={C.orange} transparent opacity={0.07} /></mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}><ringGeometry args={[3.5, 3.56, 96]} /><meshBasicMaterial color={C.orange} transparent opacity={0.7} toneMapped={false} /></mesh>
    </group>
  );
}

const Lights = () => (
  <>
    <ambientLight intensity={0.55} />
    <pointLight position={[5, 4, 5]} intensity={55} color={C.orange} />
    <pointLight position={[-6, 2, -3]} intensity={40} color="#5FD4C4" />
    <pointLight position={[0, 5, 2]} intensity={25} color={C.lime} />
  </>
);

const canvasProps = { dpr: [1, 1.75], gl: { antialias: true, powerPreference: 'high-performance' }, frameloop: reduceMotion ? 'demand' : 'always' };

/** Full-bleed scene for the sign-in page. `shift` moves the cart toward the left on wide screens. */
export function LoginScene({ shift = 0.9 }) {
  return (
    <Canvas {...canvasProps} camera={{ position: [0, 1.2, 8.5], fov: 45 }}>
      <color attach="background" args={[C.ink]} />
      <fog attach="fog" args={[C.ink, 9, 24]} />
      <Lights />
      <group position={[shift, 0, 0]}>
        <HoloCart scale={1} />
        <Orbit radius={3.3} />
        <ScanFrame position={[0, 0.2, 2.6]} size={3} />
        <Floor />
      </group>
      <Sparkles count={110} scale={[22, 9, 14]} size={3} speed={0.35} color={C.lime} opacity={0.7} />
      <Rig />
    </Canvas>
  );
}

/** Compact scene for the dashboard hero (transparent background). */
export function HeroScene() {
  return (
    <Canvas {...canvasProps} camera={{ position: [0, 1, 7.2], fov: 42 }}>
      <Lights />
      <group position={[0, -0.2, 0]} scale={0.88}>
        <HoloCart />
        <Orbit radius={3.4} count={6} speed={0.25} />
        <mesh rotation={[Math.PI / 2.4, 0, 0]}><torusGeometry args={[4.3, 0.012, 8, 120]} /><meshBasicMaterial color={C.lime} transparent opacity={0.45} toneMapped={false} /></mesh>
      </group>
      <Sparkles count={50} scale={[14, 6, 8]} size={2.5} speed={0.3} color={C.lime} />
      <Rig strength={0.6} base={[0, 1, 7.2]} />
    </Canvas>
  );
}

// ---- Product preview used in the product editor ----
function ProductShape({ category, color }) {
  const g = useRef();
  useFrame((s, dt) => { if (!reduceMotion && g.current) g.current.rotation.y += dt * 0.9; });
  const mat = <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.35} roughness={0.35} metalness={0.25} />;
  const cap = <meshStandardMaterial color={C.forest} roughness={0.4} />;
  let body;
  switch (category) {
    case 'Beverages': body = (<><mesh><cylinderGeometry args={[0.55, 0.55, 1.5, 32]} />{mat}</mesh><mesh position={[0, 0.85, 0]}><cylinderGeometry args={[0.5, 0.55, 0.12, 32]} />{cap}</mesh></>); break;
    case 'Snacks': body = <mesh scale={[1, 1.25, 0.38]}><boxGeometry args={[1.3, 1.3, 1.3]} />{mat}</mesh>; break;
    case 'Dairy': body = (<><mesh><boxGeometry args={[0.9, 1.4, 0.9]} />{mat}</mesh><mesh position={[0, 0.8, 0]} rotation={[0, 0, 0]}><coneGeometry args={[0.62, 0.3, 4]} />{cap}</mesh></>); break;
    case 'Bakery': body = <mesh rotation={[0, 0, Math.PI / 2]}><capsuleGeometry args={[0.5, 1, 8, 20]} />{mat}</mesh>; break;
    case 'Personal Care': body = (<><mesh><cylinderGeometry args={[0.45, 0.5, 1.4, 24]} />{mat}</mesh><mesh position={[0, 0.85, 0]}><cylinderGeometry args={[0.15, 0.2, 0.3, 16]} />{cap}</mesh></>); break;
    case 'Household': body = (<><mesh><boxGeometry args={[1.3, 1.5, 0.8]} />{mat}</mesh><mesh position={[0, 0.8, 0]}><boxGeometry args={[0.6, 0.1, 0.3]} />{cap}</mesh></>); break;
    default: body = <mesh><boxGeometry args={[1.1, 1.3, 0.9]} />{mat}</mesh>;
  }
  return <group ref={g}>{body}</group>;
}
export function ProductPreview({ category, color = C.orange }) {
  return (
    <Canvas {...canvasProps} camera={{ position: [0, 0.6, 4.2], fov: 40 }}>
      <ambientLight intensity={0.8} />
      <pointLight position={[3, 3, 3]} intensity={40} color="#fff" />
      <pointLight position={[-3, 0, 2]} intensity={25} color={C.orange} />
      <Float speed={2} floatIntensity={0.5}><ProductShape category={category} color={color} /></Float>
      <mesh position={[0, -1.15, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.9, 0.95, 64]} /><meshBasicMaterial color={C.lime} toneMapped={false} /></mesh>
      <Sparkles count={20} scale={[4, 3, 4]} size={2} speed={0.3} color={C.lime} />
    </Canvas>
  );
}
