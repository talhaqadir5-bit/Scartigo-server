import { Component, Suspense, lazy } from 'react';

const Scenes = {
  login: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.LoginScene }))),
  hero: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.HeroScene }))),
  product: lazy(() => import('./Scenes.jsx').then((m) => ({ default: m.ProductPreview }))),
};

class Boundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div className="scene-fallback" aria-hidden="true" /> : this.props.children; }
}

const webgl = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };

/** Lazy-loaded, WebGL-safe wrapper. Falls back to a CSS glow if WebGL is unavailable. */
export default function Scene3D({ kind, className = '', ...props }) {
  const S = Scenes[kind];
  return (
    <div className={`scene ${className}`} aria-hidden="true">
      {webgl() ? (
        <Boundary><Suspense fallback={<div className="scene-fallback" />}><S {...props} /></Suspense></Boundary>
      ) : <div className="scene-fallback" />}
    </div>
  );
}
