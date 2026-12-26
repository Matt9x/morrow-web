"""Run with Blender --background --factory-startup --offline-mode --python-exit-code 1 --python scripts/island/build.py."""
import sys
import json
from pathlib import Path
import bpy
from math import sin,cos,pi
from random import Random

if not bpy.app.background:
    raise RuntimeError('Use a new Blender background process, never a live document.')
sys.dont_write_bytecode=True
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here))
from kit import Kit
from terrain import land, water, lotus, tree, willow
from waterfront.scenery import arched_bridge, boat, garden
from landmarks.leifeng import pagoda
from village.buildings import house

city=sys.argv[sys.argv.index('--')+1] if '--' in sys.argv else 'hangzhou'
if city not in ('hangzhou','shanghai','chongqing','guangzhou','chengdu','suzhou'):
    raise ValueError('Unknown city')
if city=='suzhou':
    from suzhou import canal
    from suzhou.tower import tower
    from suzhou.boat import boat as wupeng
    from suzhou.houses import houses
    from suzhou.garden import garden as garden_court
    from suzhou.bridge import bridge
    plan=json.loads((here.parents[1]/'apps/web/src/island3d/suzhou.json').read_text(encoding='utf8'))
elif city=='chengdu':
    from chengdu import landscape
    from chengdu.bamboo import bamboo
    from chengdu.gaiwan import gaiwan
    from chengdu.lanes import lanes
    from chengdu.teahouse import teahouse
    from chengdu.panda import panda, eyes
    plan=json.loads((here.parents[1]/'apps/web/src/island3d/chengdu.json').read_text(encoding='utf8'))
elif city=='guangzhou':
    from guangzhou import waterfront
    from guangzhou.arcade import arcade
    from guangzhou.canton import canton
    from guangzhou.city import building, haixin, skyline
    from guangzhou.kapok import kapok, blossom
    plan=json.loads((here.parents[1]/'apps/web/src/island3d/guangzhou.json').read_text(encoding='utf8'))
elif city=='chongqing':
    from chongqing import hills, transit
    from chongqing.hongya import hongya
    from chongqing.rail import liziba, train
    from chongqing.cable import cabin, pylon
    from chongqing.streets import neighborhood
    plan=json.loads((here.parents[1]/'apps/web/src/island3d/chongqing.json').read_text(encoding='utf8'))
elif city=='shanghai':
    from shanghai import riverfront
    from shanghai.architecture import skyline, neighborhood
    from shanghai.bund import bund
    from shanghai.pearl import pearl
    from shanghai.ferry import ferry
    plan=json.loads((here.parents[1]/'apps/web/src/island3d/shanghai.json').read_text(encoding='utf8'))
out=here.parents[1]/'.cache/island-raw'
out.mkdir(parents=True,exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)


def flag(g):
    g.cyl((0,.34,0),.023,.68,'#542e37',10)
    g.ball((0,.7,0),(.056,.056,.056),'#ffb51b',9)
    g.box((.214,.514,0),(.44,.273,.067),'#ef3460',.03)
    g.beam((.115,.514,.04),(.196,.435,.04),.026,'#ffffdd')
    g.beam((.196,.435,.04),(.317,.6,.04),.026,'#ffffdd')


def willows(g):
    rng=Random(789)
    for x,z,s in [(-2.57,.46,1),(-1.87,1.74,.7),(2.37,.73,.83),(1.31,2.51,.7)]:
        willow(g,x,z,s,rng)
    for x,z,k in [(-3.63,1.04,3),(-3.5,-1.41,2),(2.85,1.9,0),(-.63,3.77,1),(.88,-2.48,2),
                  (.56,3.59,3),(3.86,-.61,0),(-2.72,2.69,3),(-2.23,-1.25,0),(-.44,-2.14,3)]:
        tree(g,x,z,.26,.94,k)


def make(name,fn,ao=.54):
    g=Kit()
    fn(g)
    return g.build(('Lite_' if Kit.compact else '')+name,ao)


for Kit.compact in (False,True):
    if city=='suzhou':
        make('Ground',lambda g:canal.land(g,plan),.47)
        make('River',lambda g:canal.water(g,plan),0)
        make('Willows',lambda g:canal.vegetation(g,plan),.44)
        make('Yunyan',tower,.47)
        make('GardenCourt',garden_court)
        make('Pingjiang',houses)
        make('MoonBridge',bridge,.46)
        make('Wupeng',wupeng,.38)
        make('Quay',canal.quay)
        make('Pennant',flag)
        for name in ('TeaShop','Grove','SilkHall','Residence'):
            make(name,lambda g:canal.local_plot(g,name))
    elif city=='chengdu':
        make('Ground',lambda g:landscape.land(g,plan),.46)
        make('River',landscape.water,0)
        make('Garden',landscape.scenery,.47)
        make('Bamboo',lambda g:bamboo(g,plan),.32)
        make('Teahouse',teahouse)
        make('Lanes',lanes)
        make('Gaiwan',gaiwan,.42)
        make('Panda',lambda g:panda(g,plan),.36)
        make('Eyes',eyes,.19)
        make('JinBridge',landscape.bridge)
        make('Pennant',flag)
        for name in ('Park','Inn','Hall','House'):
            make(name,lambda g:landscape.local_plot(g,name))
    elif city=='guangzhou':
        make('Ground',lambda g:waterfront.land(g,plan),.46)
        make('River',waterfront.water,0)
        make('Trees',waterfront.greenery,.43)
        make('Skyline',skyline)
        make('Canton',canton,.39)
        make('Arcade',arcade,.49)
        make('Haixin',haixin,.42)
        make('Kapok',kapok,.38)
        make('Blossom',blossom,0)
        make('Tram',lambda g:waterfront.streetcar(g,plan['track']),.41)
        make('TramStop',waterfront.stop)
        make('Pennant',flag)
        for name in ('Banyan','Museum','DimSum','Xiguan'):
            make(name,lambda g:building(g,name))
    elif city=='chongqing':
        make('Ground',lambda g:hills.land(g,plan),.49)
        make('River',hills.water,0)
        make('Ridge',hills.ridge,.32)
        make('Skyline',hills.garden,.49)
        make('Hongya',hongya,.48)
        make('Liziba',liziba)
        make('Train',train,.42)
        make('Viaduct',lambda g:transit.viaduct(g,plan))
        make('Cabin',cabin,.4)
        make('Pylon',pylon)
        make('Cables',lambda g:transit.cables(g,plan),0)
        make('Qiansimen',transit.crossing)
        make('Pennant',flag)
        for name in ('TeaHouse','Lodge','Monument','Garden'):
            make(name,lambda g:neighborhood(g,name))
    elif city=='shanghai':
        make('Ground',riverfront.land,.46)
        make('Trees',riverfront.greenery)
        make('River',riverfront.water,0)
        make('Ferry',ferry)
        make('Pier',riverfront.pier)
        make('Pearl',pearl)
        make('Bund',bund)
        make('Skyline',skyline)
        make('Pennant',flag)
        for name in ('Shikumen','Station','Cafe','Gallery','Park'):
            make(name,lambda g:neighborhood(g,name))
    else:
        make('Ground',land,.58)
        make('Willows',willows)
        make('Lake',water,0)
        make('Lotus',lotus,.25)
        make('Junk',boat)
        make('Leifeng',pagoda)
        make('Causeway',arched_bridge)
        make('Pavilion',garden)
        make('Pennant',flag)
        for name in ['home','tea','museum','station']:
            make(name,lambda g:house(g,name))
Kit.compact=False

# A single vertex colour channel keeps each kit component to one draw call.
bpy.ops.export_scene.gltf(filepath=str(out/f'{city}.glb'), export_format='GLB',
    export_texcoords=True,export_materials='NONE',export_vertex_color='ACTIVE',export_active_vertex_color_when_no_material=True,
    export_yup=True,export_normals=True,export_animations=False,export_cameras=False,export_lights=False)
print('ARCHIVE', (out/f'{city}.glb').stat().st_size, 'bytes')

# Arrange the source file in the same coordinates as the initial browser view.
# Export above intentionally keeps all origins local to make duplication cheap.
material=bpy.data.materials.new('Painted porcelain')
if material.node_tree is None: material.use_nodes=True
shader=next(node for node in material.node_tree.nodes if node.type=='BSDF_PRINCIPLED')
tint=material.node_tree.nodes.new('ShaderNodeVertexColor')
tint.layer_name='Color'
material.node_tree.links.new(tint.outputs['Color'],shader.inputs['Base Color'])
uv=material.node_tree.nodes.new('ShaderNodeUVMap')
uv.uv_map='Finish'
parts=material.node_tree.nodes.new('ShaderNodeSeparateXYZ')
material.node_tree.links.new(uv.outputs['UV'],parts.inputs[0])
material.node_tree.links.new(parts.outputs['X'],shader.inputs['Roughness'])
metal=material.node_tree.nodes.new('ShaderNodeMath')
metal.operation='COMPARE'
metal.inputs[1].default_value=.4
metal.inputs[2].default_value=.025
material.node_tree.links.new(parts.outputs['Y'],metal.inputs[0])
material.node_tree.links.new(metal.outputs[0],shader.inputs['Metallic'])
lamp=material.node_tree.nodes.new('ShaderNodeMath')
lamp.operation='LESS_THAN'
lamp.inputs[1].default_value=.24
material.node_tree.links.new(parts.outputs['Y'],lamp.inputs[0])
material.node_tree.links.new(tint.outputs['Color'],shader.inputs['Emission Color'])
material.node_tree.links.new(lamp.outputs[0],shader.inputs['Emission Strength'])
for node,x,y in [(uv,-980,280),(parts,-760,280),(metal,-510,220),(tint,-490,550),(lamp,-510,-10)]:
    node.location=(x,y)
for obj in bpy.context.scene.objects:
    obj.data.materials.append(material)
    if obj.name.startswith('Lite_'):
        obj.hide_set(True)
        obj.hide_render=True

def position(name,x,y,z,angle=0,k=1,duplicate=False):
    obj=bpy.data.objects[name]
    if duplicate:
        obj=obj.copy()
        bpy.context.collection.objects.link(obj)
    obj.location=(x,-z,y)
    obj.rotation_euler.z=angle
    obj.scale=k if isinstance(k,tuple) else (k,k,k)

if city=='suzhou':
    for name,p in plan['landmarks'].items():
        position(name,p['x'],p['y'],p['z'],p['yaw'],p.get('scale',1))
    x,y,z,yaw,roll=canal.cruise(plan,plan['voyage']['phase'])
    position('Wupeng',x,y,z,yaw,plan['voyage']['scale'])
    bpy.data.objects['Wupeng'].rotation_euler.y=-roll
    for i,name in enumerate(['Pennant','TeaShop','Grove','SilkHall','Residence']):
        position(name,-4+i*2,.2,-7)
        bpy.data.objects[name].hide_set(True)
        bpy.data.objects[name].hide_render=True
elif city=='chengdu':
    for name,p in plan['landmarks'].items():
        position(name,p['x'],p['y'],p['z'],p['yaw'],p['scale'])
    p=plan['eyes']
    obj=bpy.data.objects['Eyes']
    obj.parent=bpy.data.objects['Panda']
    obj.location=(0,-p['z'],p['y'])
    obj.rotation_euler.x=p['pitch']
    for i,name in enumerate(['Pennant','Park','Inn','Hall','House']):
        position(name,-4+i*2,.2,-7)
        bpy.data.objects[name].hide_set(True)
        bpy.data.objects[name].hide_render=True
elif city=='guangzhou':
    for name,p in plan['landmarks'].items():
        position(name,p['x'],p['y'],p['z'],p['yaw'])
    for i,p in enumerate(plan['trees']):
        position('Kapok',p['x'],.368,p['z'],p['yaw'],p['size'],i>0)
        position('Blossom',p['x']+.2,.9,p['z']+.331,i*.7,1.05,i>0)
    for p in plan['plots']:
        if 'model' in p:
            position(p['model'],p['x'],.31,p['z'],p['yaw'])
    track=plan['track']
    t=.068
    x,z=waterfront.position(track,t)
    position('Tram',x,track['height'],z,t)
    for name in ('Museum','Pennant'):
        bpy.data.objects[name].hide_set(True)
        bpy.data.objects[name].hide_render=True
elif city=='chongqing':
    angle=transit.rope_yaw(plan)
    for name,p in plan['landmarks'].items():
        position(name,p['x'],p['y'],p['z'],p.get('yaw',angle))
    far=plan['farPylon']
    position('Pylon',far['x'],far['y'],far['z'],angle,duplicate=True)
    position('Train',*transit.rail_point(plan,1.21),plan['landmarks']['Liziba']['yaw'])
    for lane in [-1,1]:
        position('Cabin',*transit.on_rope(plan,.5-.14*lane,lane),angle,duplicate=lane==1)
    for p in plan['plots']:
        if 'model' in p:
            position(p['model'],p['x'],p['y'],p['z'],p['yaw'])
    bpy.data.objects['Pennant'].hide_set(True)
    bpy.data.objects['Pennant'].hide_render=True
elif city=='shanghai':
    for name,p in plan['landmarks'].items():
        position(name,p['x'],.31,p['z'],p['yaw'])
    for i,name in [(0,'Shikumen'),(1,'Gallery'),(2,'Cafe'),(3,'Park'),(4,'Station')]:
        x,z,yaw=plan['plots'][i]
        position(name,x,.31,z,yaw)
    position('Ferry',0,.218,.22,2.06)
    bpy.data.objects['Pennant'].hide_set(True)
    bpy.data.objects['Pennant'].hide_render=True
else:
    position('Leifeng',1.95,.57,-2.44,-.33,(1.04,1.17,1.04))
    position('Causeway',0,.225,1.65)
    position('home',-2.98,.225,1.52,.44,1.06)
    position('home',-.16,.225,3.64,-.2,.64,True)
    position('Pavilion',2.52,.225,1.99,-.48)
    position('tea',.25,.225,-2.59,.32,.78)
    position('Junk',.3,.149,.48,.51,(1.18,1.12,1.54))
    for i,(x,z) in enumerate([(-1.91,-.19),(-1.43,.77),(-.67,-1.5),(.97,-1.46),(1.89,-.3),(.16,1.06),(-.48,1.86)]):
        position('Lotus',x,.227,z,i*2.3,.7 if i%2 else 1,i>0)
    for i,name in enumerate(['museum','station','Pennant']):
        position(name,-2+i*2.2,.2,-7)
        bpy.data.objects[name].hide_set(True)
        bpy.data.objects[name].hide_render=True
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            area.spaces.active.shading.color_type='VERTEX'
            area.spaces.active.region_3d.view_distance=13
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(here/f'{city}.blend'), compress=True)
