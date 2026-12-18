import * as THREE from 'three';

/** One global wind. Everything that sways samples this, so the world moves as one breath. */
export const windDir = new THREE.Vector3(0.82, 0, 0.35).normalize();

export function windStrength(t: number, x = 0, z = 0): number {
  const base = 0.55 + 0.25 * Math.sin(t * 0.21 + x * 0.05);
  const gust = Math.max(0, Math.sin(t * 0.7 + x * 0.15 + z * 0.1) * Math.sin(t * 0.23 + 1.7));
  return base + gust * 0.9;
}
