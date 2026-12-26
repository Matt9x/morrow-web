"""Validate the assembled full-detail scene, both bowl surfaces and the eye attachment."""
from pathlib import Path
import json
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

plan=json.loads(Path('apps/web/src/island3d/chengdu.json').read_text(encoding='utf8'))
models=bpy.context.scene.objects
print('MESHES',len(models),'VISIBLE',sum(not m.hide_render for m in models),
      'EXTERNAL IMAGES',sum(bool(im.filepath) for im in bpy.data.images))
assert len(models)==30
assert all(m.type=='MESH' and 'Color' in m.data.color_attributes and 'Finish' in m.data.uv_layers for m in models)
assert not any(im.filepath for im in bpy.data.images)
for name,p in plan['landmarks'].items():
    obj=models[name]
    assert (obj.location-Vector((p['x'],-p['z'],p['y']))).length<.0001
    assert abs(obj.rotation_euler.z-p['yaw'])<.0001 and abs(obj.scale.x-p['scale'])<.0001
assert models['Eyes'].parent==models['Panda']
for prefix in ('','Lite_'):
    obj=models[prefix+'Gaiwan']
    mesh=BVHTree.FromPolygons([v.co for v in obj.data.vertices],[f.vertices[:] for f in obj.data.polygons])
    for i in range(-2,3):
        for j in range(-2,3):
            pt,normal,_,_=mesh.ray_cast(Vector((i*.021,j*.021,2)),Vector((0,0,-1)))
            assert pt and abs(pt.z-plan['teaLevel'])<.001 and normal.z>.99, (prefix,pt,normal)
    print('BOWL',obj.name,'UPWARD TEA SURFACE',plan['teaLevel'],'UNOBSTRUCTED RAYS',25)
bowl=models['Gaiwan']
center=bowl.matrix_world @ Vector((0,0,plan['teaLevel']))
print('WORLD STEAM ORIGIN (Y up)',tuple(round(x,4) for x in (center.x,center.z,-center.y)))
print('LANDMARK TRANSFORMS',len(plan['landmarks']),'EYES PARENT',models['Eyes'].parent.name)
