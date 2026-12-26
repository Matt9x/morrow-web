"""Geometry in metres, Y up, +Z faces the viewer. Build only in a disposable background scene."""
from math import cos, sin, pi, sqrt
from functools import lru_cache
import bpy
import bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

TAU = 2*pi

# One UV set doubles as the finish swatch. Blender's V is flipped by glTF export.
# U = roughness, V in the GLB = paint family, shared with finishes.ts.
FINISH = {
    'porcelain': (.39, .0), 'stone': (.74, .1), 'leaf': (.48, .2),
    'wood': (.57, .3), 'tile': (.36, .4), 'lacquer': (.28, .5),
    'gold': (.24, .6), 'glass': (.19, .7), 'lamp': (.31, .8), 'window': (.25, .9),
}


@lru_cache(None)
def rgb(hex_color):
    def linear(channel):
        c = channel/255
        return c/12.92 if c <= .04045 else ((c+.055)/1.055)**2.4
    return tuple(linear(i) for i in bytes.fromhex(hex_color.lstrip('#')))


@lru_cache(None)
def cube(w,h,d,bevel):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm,size=1)
    for v in bm.verts:
        v.co.x *= w
        v.co.y *= h
        v.co.z *= d
    if bevel > 0:
        bmesh.ops.bevel(bm,geom=list(bm.edges),offset=min(bevel,min(w,h,d)*.46),
                        segments=2 if bevel>.055 else 1,affect='EDGES')
    bm.verts.index_update()
    data = [tuple(v.co) for v in bm.verts], [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()
    return data


class Kit:
    compact=False
    lawn_y=.207
    def __init__(self):
        self.verts, self.faces, self.smoothing, self.colors, self.finishes = [], [], [], [], []

    def mesh(self, verts, faces, color, smooth=False):
        start=len(self.verts)
        self.verts.extend([(x,-z,y) for x,y,z in verts])
        pigment,_,tag = color.partition(':')
        self.colors.extend([rgb(pigment)]*len(verts))
        self.finishes.extend([FINISH[tag or 'porcelain']]*len(verts))
        for face in faces:
            self.faces.append(tuple(start+i for i in face))
            self.smoothing.append(smooth)

    def box(self, p, size, color, bevel=0, yaw=0):
        v, f = cube(*size, 0 if self.compact or bevel < .008 else bevel)
        c,s=cos(yaw),sin(yaw)
        self.mesh([(p[0]+c*x+s*z,p[1]+y,p[2]+c*z-s*x) for x,y,z in v], f, color)

    def cyl(self,p,radius,height,color,n=16,top=None,yaw=0):
        if self.compact: n=min(n,5 if radius<.12 else 8)
        x,y,z=p
        top=radius if top is None else top
        rings=[[(x+sin(TAU*i/n+yaw)*r,y+dy,z+cos(TAU*i/n+yaw)*r) for i in range(n)]
               for r,dy in [(radius,-height/2),(max(.001,top),height/2)]]
        sides=[(i,(i+1)%n,n+(i+1)%n,n+i) for i in range(n)]
        self.mesh(rings[0]+rings[1], sides, color, smooth=n>=12)
        self.mesh(rings[0]+rings[1],[tuple(reversed(range(n))),tuple(range(n,2*n))], color)

    def beam(self,a,b,radius,color,n=8):
        if self.compact:
            if radius<.013: return
            n=5
        if radius < .013: n=min(n,4)
        if self.compact and radius<.02: n=4
        u=Vector(b)-Vector(a)
        if u.length<1e-6: return
        u.normalize()
        v=u.orthogonal().normalized()
        w=u.cross(v)
        verts=[Vector(p)+radius*(v*cos(TAU*i/n)+w*sin(TAU*i/n)) for p in (a,b) for i in range(n)]
        faces=[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        if radius>=.022:  # Slender rods terminate inside the adjacent posts.
            faces += [tuple(reversed(range(n))),tuple(range(n,2*n))]
        self.mesh(verts,faces,color)

    def ball(self,p,radii,color,n=10):
        if self.compact:
            if max(radii)<.039: return
            n=5 if max(radii)<.2 else (6 if max(radii)<.4 else 8)
        m=max(3,n//2)
        x,y,z=p
        a,b,c=radii
        v=[(x,y-b,z)]
        for j in range(1,m):
            t=pi*j/m
            v.extend((x+a*sin(t)*sin(TAU*i/n),y-b*cos(t),z+c*sin(t)*cos(TAU*i/n)) for i in range(n))
        v.append((x,y+b,z))
        f=[]
        for i in range(n):
            s=1+i
            q=1+(i+1)%n
            f.append((0,q,s))
            for k in range(m-2):
                f.append((s,q,q+n,s+n))
                s+=n
                q+=n
            f.append((s,q,len(v)-1))
        self.mesh(v,f,color,True)

    def build(self,name,ao=.45):
        mesh=bpy.data.meshes.new(name)
        mesh.from_pydata(self.verts,[],self.faces)
        mesh.polygons.foreach_set('use_smooth', self.smoothing)
        mesh.update()
        mesh.validate()
        # Bake small contact shadows into vertex colours. No texture fetches or SSAO passes at runtime.
        colors=mesh.color_attributes.new(name='Color',type='BYTE_COLOR',domain='POINT')
        mesh.color_attributes.active_color=colors
        # No extra texture or material slot is needed for windows and lanterns.
        uv = mesh.uv_layers.new(name='Finish')
        uv.data.foreach_set('uv',[component for loop in mesh.loops
                            for u,v in [self.finishes[loop.vertex_index]] for component in (u, 1-v)])
        dirs=[Vector((cos(k*2.39996)*sqrt(1-z*z),sin(k*2.39996)*sqrt(1-z*z),z))
              for k in range(32) for z in [1-2*(k+.5)/32]]
        if ao:
            bvh=BVHTree.FromPolygons(self.verts,self.faces)
        for i,vert in enumerate(mesh.vertices):
            shade=1
            if ao:
                normal=vert.normal
                start=vert.co+normal*.009
                total=light=0
                for ray in dirs:
                    weight=ray.dot(normal)
                    if weight<.05: continue
                    total+=weight
                    d=bvh.ray_cast(start,ray,.84)[3]
                    if d is not None: light+=weight*(1-d/.84)
                shade=max(.24, 1-ao*1.18*light/max(.1,total))
            r,g,b=self.colors[i]
            # Cooler ambient bounce in recesses; keep lit paper panes bright.
            # The lawn has very long spanning polygons. Use the runtime footprint pass
            # to avoid stretching isolated occluded vertices into dark stripes.
            if self.finishes[i][1]==.2 and abs(vert.co.z-self.lawn_y)<.0001:
                shade=.974
            if self.finishes[i][1] >= .8:
                shade = .68 + .32*shade
            colors.data[i].color=(r*shade,g*(.055+.945*shade),b*(.18+.82*shade),1)
        obj=bpy.data.objects.new(name,mesh)
        bpy.context.collection.objects.link(obj)
        mesh.calc_loop_triangles()
        print(f'KIT {name} {len(mesh.loop_triangles)} triangles')
        return obj
