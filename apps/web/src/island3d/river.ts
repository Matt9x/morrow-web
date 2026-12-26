// Coordinates in the shared island frame, matching shanghai/riverfront.py.
// Two lanes around the same bend. The tangent points the bow along the return turn.
export function ferryPose(angle: number) {
  const x = 3.56 * Math.sin(angle);
  const z = .22 - .67 * Math.sin(.82*x) + .33 * Math.cos(angle);
  const dx = 3.56 * Math.cos(angle);
  const dz = -.67 * .82 * Math.cos(.82*x) * dx - .33 * Math.sin(angle);
  return { x, z, yaw: Math.atan2(dx, dz) };
}
