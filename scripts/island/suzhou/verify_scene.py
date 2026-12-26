"""Run with the assembled suzhou.blend, not on the separate GLB pieces."""
from math import pi,cos,sin,hypot
from pathlib import Path
from mathutils import Matrix,Vector
from mathutils.bvhtree import BVHTree
import bpy
import json
import sys
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path('scripts/island').resolve()))
from suzhou.canal import cruise,center,width,RX,RZ

plan=json.loads(Path('apps/web/src/island3d/suzhou.json').read_text(encoding='utf8'))
models=bpy.context.scene.objects
print('MESHES',len(models),'VISIBLE',sum(not m.hide_render for m in models),
      'EXTERNAL IMAGES',sum(bool(img.filepath) for img in bpy.data.images))
assert len(models)==28
assert all(m.type=='MESH' and 'Color' in m.data.color_attributes and 'Finish' in m.data.uv_layers for m in models)
assert not any(img.filepath for img in bpy.data.images)
for name,p in plan['landmarks'].items():
    assert (models[name].location-Vector((p['x'],-p['z'],p['y']))).length<.001


def bvh(obj,pose):
    return BVHTree.FromPolygons([pose @ v.co for v in obj.data.vertices],[p.vertices[:] for p in obj.data.polygons])


for prefix in ['','Lite_']:
    obstacles={name:bvh(models[prefix+name],models[name].matrix_world) for name in
               ['Ground','Willows','MoonBridge','Quay','Pingjiang','Yunyan','GardenCourt']}
    hits=[]
    at_bridge=0
    for i in range(360):
        a=i*pi/180
        x,y,z,yaw,roll=cruise(plan,a)
        transform=Matrix.Translation(Vector((x,-z,y))) @ Matrix.Rotation(yaw,4,'Z') @ Matrix.Rotation(-roll,4,'Y') @ Matrix.Scale(plan['voyage']['scale'],4)
        boat=bvh(models[prefix+'Wupeng'],transform)
        for name,solid in obstacles.items():
            if solid.overlap(boat):hits.append((i,name))
        b=plan['landmarks']['MoonBridge']
        across=(x-b['x'])*cos(b['yaw'])-(z-b['z'])*sin(b['yaw'])
        along=(x-b['x'])*sin(b['yaw'])+(z-b['z'])*cos(b['yaw'])
        if abs(along)<.32 and abs(across)<1.09: at_bridge+=1
    print('KIT',prefix or 'Full','SAMPLES',360,'UNDER THE ARCH',at_bridge,'OBSTACLES',len(obstacles),'INTERSECTIONS',len(hits))
    if hits:print('HITS',hits[:15])
    assert at_bridge>10 and not hits
