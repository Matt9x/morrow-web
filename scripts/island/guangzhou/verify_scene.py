"""Reopen guangzhou.blend in Blender and measure physical clearance at track poses."""
from pathlib import Path
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
import json
import bpy
import sys

sys.dont_write_bytecode=True
sys.path.insert(0,str(Path('scripts/island').resolve()))
from guangzhou.waterfront import position
plan=json.loads(Path('apps/web/src/island3d/guangzhou.json').read_text(encoding='utf8'))
track=plan['track']
objects={o.name:o for o in bpy.context.scene.objects}
print('MESHES',len(objects),'VISIBLE',sum(not o.hide_render for o in objects.values()),
      'EXTERNAL IMAGES',sum(bool(im.filepath) for im in bpy.data.images))
assert all(o.type=='MESH' and 'Color' in o.data.color_attributes and 'Finish' in o.data.uv_layers for o in objects.values())
assert not any(im.filepath for im in bpy.data.images)


def bvh(obj,transform):
    return BVHTree.FromPolygons([transform @ v.co for v in obj.data.vertices],[p.vertices[:] for p in obj.data.polygons])


static={name:bvh(obj,obj.matrix_world) for name,obj in objects.items()
        if not obj.hide_render and name.split('.')[0] not in ('Ground','Tram','Blossom')}
events=[]
for i in range(161):
    t=(2*i/160-1)*(track['limit']-1/track['radius'])
    x,z=position(track,t)
    pose=Matrix.Translation(Vector((x,-z,track['height']))) @ Matrix.Rotation(t,4,'Z')
    tram=bvh(objects['Tram'],pose)
    for name,fixed in static.items():
        if tram.overlap(fixed):
            events.append((i,name))
print('TRAM SAMPLES',161,'STATIC OBSTACLES',len(static),'INTERSECTION EVENTS',len(events))
assert not events, events[:10]
