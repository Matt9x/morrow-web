import plan from './chongqing.json' with { type: 'json' };

const { track, cable, farPylon: far, landmarks: { Liziba: station, Pylon: near } } = plan;
export const ropeYaw = Math.atan2(near.z - far.z, far.x - near.x);

// Match the exported polyline exactly, including its vertical sag and the two parallel lanes.
export function cablePosition(t: number, lane: -1 | 1) {
  const step = t * cable.segments;
  const low = Math.floor(step) / cable.segments;
  const high = low + 1 / cable.segments;
  const height = (u: number) => near.y + (far.y - near.y)*u + cable.height - 4*cable.sag*u*(1-u);
  return {
    x: near.x + (far.x-near.x)*t + Math.sin(ropeYaw)*lane*cable.offset,
    y: height(low) + (height(high)-height(low))*(step-Math.floor(step)),
    z: near.z + (far.z-near.z)*t + Math.cos(ropeYaw)*lane*cable.offset,
  };
}

export function cabinPose(seconds: number, lane: -1 | 1) {
  return cablePosition(.5 + lane*.374*Math.sin(seconds*.322-.38),lane);
}

export function trainPose(seconds: number) {
  // A cosine eases the train to rest at either end. The leading cab never overruns the beam.
  const right = track.end - 1;
  const left = track.start + 1;
  const distance = left + (right-left)*(.5+.5*Math.cos(seconds*.53+.49));
  return {
    x: station.x + Math.cos(station.yaw)*distance,
    y: station.y + track.height,
    z: station.z - Math.sin(station.yaw)*distance,
  };
}
