"""Re-open the actual assembled Blender file and sample contact with the static landmarks."""
import bpy, json, sys
from pathlib import Path
from math import cos, sin, pi
from mathutils import Vector
from mathutils.bvhtree import BVHTree
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path('scripts/island').resolve()))
from chongqing import transit
plan=json.loads(Path('apps/web/src/island3d/chongqing.json').read_text(encoding='utf8'))
objects={obj.name:obj for obj in bpy.context.scene.objects}
print('MESHES',len(objects),'VISIBLE',sum(not m.hide_render for m in objects.values()),
      'EXTERNAL IMAGES',sum(bool(img.filepath) for img in bpy.data.images))
assert all(obj.type=='MESH' and 'Color' in obj.data.color_attributes and 'Finish' in obj.data.uv_layers for obj in objects.values())
assert not any(img.filepath for img in bpy.data.images)
def bvh(obj,p=None):
    mat=obj.matrix_world.copy()
    if p is not None:
        mat.translation=Vector((p[0],-p[2],p[1]))
    return BVHTree.FromPolygons([mat @ v.co for v in obj.data.vertices],[p.vertices[:] for p in obj.data.polygons])

obstacles={name:bvh(obj) for name,obj in objects.items()
           if not obj.hide_render and name.split('.')[0] not in ('Cabin','Train','Cables','Viaduct')}
checks=0
def detect(name,position,index):
    global checks
    obj=bvh(objects[name],position)
    contacts=[]
    for key,fixed in obstacles.items():
        pairs=obj.overlap(fixed)
        if pairs: contacts.append((key,len(pairs)))
    checks+=1
    if contacts: print('Intersection',name,index,contacts)
    return len(contacts)
errors=0
for i in range(81):
    t=i/80
    rail=plan['track']
    distance=rail['start']+1+t*(rail['end']-rail['start']-2)
    errors+=detect('Train',transit.rail_point(plan,distance),i)
    for lane in [-1,1]:
        errors+=detect('Cabin',transit.on_rope(plan,.126+.748*t,lane),i)
print('SAMPLES',checks,'STATIC OBSTACLES',len(obstacles),'INTERSECTION EVENTS',errors)
assert errors==0
