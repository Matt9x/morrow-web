"""Small, self-contained Jiangnan toy buildings for the floating-island scene.

The caller supplies a geometry sink ``g`` implementing box/cyl/ball/beam/mesh.
Coordinates use Three.js convention: y is up, the entrance faces +z.
"""

from math import cos, sin

STONE = '#D9CBB2:stone'
STONE_DARK = '#AFA58F:stone'
WALL = '#F5E9CF:stone'
WALL_SHADE = '#E3D6BC:stone'
WOOD = '#69483C:wood'
WOOD_DARK = '#453A3B:wood'
ROOF = ('#343A46:tile', '#414A58:tile', '#505B68:tile')
ROOF_LIGHT = '#66717B:tile'
LANTERN = '#FF4223:lamp'
GOLD = '#F3BD52:gold'
WINDOW_GLOW = '#FFC76B:window'
GLASS = ('#80C8CF:glass', '#A4DADD:glass', '#5EAFBE:glass')
TEAL = '#55B8AE:lacquer'
TEAL_DARK = '#327E7C:lacquer'
YELLOW = '#F0BD43:gold'


def _compact(g):
    return bool(getattr(g, 'compact', False))


def _roof_y(u, v, ridge_y, eave_y, upturn):
    return eave_y + (ridge_y-eave_y)*(1-u)**1.35 + upturn*abs(v)**4*u**2


def _curved_roof(g, width=1.42, depth=1.14, ridge_y=1.34, eave_y=1.00, upturn=0.10):
    """Join the tile channels to a solid soffit, with one turned crest at each end."""
    light = _compact(g)
    rows, channels = (4, 8) if light else (7, 15)
    n=channels*2
    for side in (-1,1):
        def point(i,j,low=False):
            u=i/rows
            v=j*2/n-1
            crown=.021 if j%2==0 else .004
            return (side*width*.5*u,_roof_y(u,v,ridge_y,eave_y,upturn)+(-.052 if low else crown),v*depth*.5)

        def skin(a,b,c,d,col,reverse=False):
            order=(0,1,2,3) if (side>0) != reverse else (3,2,1,0)
            g.mesh([a,b,c,d],[order],col)
        for i in range(rows):
            for j in range(n):
                color=ROOF[(j//2+i//3)%3]
                skin(point(i,j),point(i,j+1),point(i+1,j+1),point(i+1,j),color)
            for j in (0,n):
                skin(point(i,j,True),point(i,j),point(i+1,j),point(i+1,j,True),ROOF[0],j==0)
                if not light:
                    g.beam(point(i,j),point(i+1,j),.022,ROOF_LIGHT,n=6)
            for j in range(0,n,4):
                k=min(j+4,n)
                skin(point(i,j,True),point(i,k,True),point(i+1,k,True),point(i+1,j,True),WOOD_DARK,True)
        for j in range(n):
            skin(point(rows,j,True),point(rows,j+1,True),point(rows,j+1),point(rows,j),ROOF[0],True)
        for j in range(0,n,2):
            g.beam(point(rows,j,True),point(rows,j+2,True),.026,WOOD,6)
    g.beam((0,ridge_y+.02,-depth*.5),(0,ridge_y+.02,depth*.5),.045,ROOF[0])
    for sign in (-1,1):
        g.beam((0,ridge_y+.018,sign*depth*.35),(0,ridge_y+.08,sign*depth*.526),.033,ROOF_LIGHT)
        g.ball((0,ridge_y+.087,sign*depth*.526),(.034,)*3,GOLD,7)


def _under_roof(g,w,d,ridge,eave,roof_width):
    # The timber collar and the plaster triangle meet the underside at both gables.
    g.box((0,.864,0),(w,.18,d),WALL,.012)
    g.box((0,.825,0),(w+.066,.056,d+.054),WOOD,.01)
    shoulder=eave+(ridge-eave)*(1-w/roof_width)**1.35-.043
    g.box((0,(.921+shoulder)/2,0),(w,shoulder-.92,d),WALL,.013)
    for sign in (-1,1):
        z=sign*d*.502
        g.beam((-.5*w,.945,z),(.5*w,.945,z),.032,WOOD_DARK)
        g.beam((0,.945,z),(0,ridge-.054,z),.025,WOOD_DARK)
        for side in (-1,1):
            g.beam((side*w*.48,.183,z),(side*w*.48,shoulder,z),.022,WOOD)
            g.beam((side*w*.49,shoulder,z),(0,ridge-.05,z),.023,WOOD)
            if not _compact(g):
                for x in (.115,.191,.26):
                    g.beam((side*x,.949,z),(side*x,ridge-(ridge-shoulder)*x*2/w-.035,z),.01,WOOD,5)
        verts=[(-w*.5,shoulder,z),(w*.5,shoulder,z),(0,ridge-.035,z)]
        g.mesh(verts,[(0,1,2) if sign>0 else (0,2,1)],WALL_SHADE)


def _window(g, x, y, z, width, height, *, glow=WINDOW_GLOW, frame=WOOD, depth=0.035, yaw=0):
    """Inset glowing window with stout toy-like rails and a central mullion."""
    c, s = cos(yaw), sin(yaw)

    def at(dx=0, dy=0, dz=0):
        return (x + dx * c + dz * s, y + dy, z - dx * s + dz * c)

    g.box(at(), (width, height, depth), '#72564A:wood', bevel=0.012, yaw=yaw)
    g.box(at(dz=depth * 0.58), (width * 0.77, height * 0.78, 0.009), glow, bevel=0.006, yaw=yaw)
    if _compact(g): return
    rail = 0.018
    for offset in (-width / 2, width / 2):
        g.box(at(dx=offset, dz=depth * 0.74), (rail, height + rail * 2, 0.022), frame, bevel=0.004, yaw=yaw)
    for offset in (-height / 2, height / 2):
        g.box(at(dy=offset, dz=depth * 0.74), (width + rail * 2, rail, 0.022), frame, bevel=0.004, yaw=yaw)
    g.box(at(dz=depth * 0.84), (0.014, height * 0.82, 0.018), frame, bevel=0.003, yaw=yaw)
    g.box(at(dz=depth * 0.84), (width * 0.78, 0.014, 0.018), frame, bevel=0.003, yaw=yaw)


def _lantern(g, x, y, z, scale=1.0):
    g.beam((x, y + 0.12 * scale, z), (x, y + 0.07 * scale, z), 0.013 * scale, WOOD_DARK, n=6)
    g.cyl((x, y, z), 0.043 * scale, 0.12 * scale, LANTERN, n=12, top=0.035 * scale)
    g.cyl((x, y + 0.055 * scale, z), 0.050 * scale, 0.016 * scale, '#EAA44A:gold', n=12, top=0.042 * scale)
    g.cyl((x, y - 0.055 * scale, z), 0.042 * scale, 0.013 * scale, '#B43D35:lacquer', n=12, top=0.035 * scale)
    g.ball((x, y - 0.074 * scale, z), (0.012 * scale, 0.022 * scale, 0.012 * scale), GOLD, n=8)


def _house_shell(g, *, base_width=1.27, base_depth=1.08, wall_width=0.98, wall_depth=0.88,
                 wall_height=0.62, ridge_y=1.37, eave_y=1.00, roof_width=1.43, roof_depth=1.18):
    g.box((0, 0.075, 0), (base_width, 0.15, base_depth), STONE, bevel=0.055)
    g.box((0, 0.16, 0), (wall_width + 0.04, 0.045, wall_depth + 0.04), STONE_DARK, bevel=0.018)
    wall_center = 0.182 + wall_height / 2
    g.box((0, wall_center, 0), (wall_width, wall_height, wall_depth), WALL, bevel=0.018)
    _under_roof(g,wall_width,wall_depth,ridge_y,eave_y,roof_width)
    _curved_roof(g,roof_width,roof_depth,ridge_y,eave_y,upturn=.103)


def _side_and_rear_windows(g, wall_width=0.98, wall_depth=0.88, *, compact=False):
    side_zs = (-0.22, 0.22) if not compact else (-0.22,)
    for side in (-1, 1):
        for z in side_zs:
            _window(g, side * (wall_width / 2 + 0.014), 0.55, z, 0.17, 0.22,
                    frame=WOOD_DARK, depth=0.032, yaw=side * 1.57079632679)
        # A carved side rail and corner posts remain visible from a three-quarter view.
        g.beam((side * (wall_width / 2 + 0.01), 0.79, -wall_depth * 0.40),
               (side * (wall_width / 2 + 0.01), 0.79, wall_depth * 0.40), 0.018, WOOD_DARK, n=8)
    back_z = -wall_depth / 2 - 0.014
    for x in (-0.25, 0.25):
        _window(g, x, 0.55, back_z, 0.18, 0.23, frame=WOOD_DARK, depth=0.032, yaw=3.14159265359)
    g.box((0, 0.34, -wall_depth / 2 - 0.012), (0.19, 0.34, 0.025), WOOD, bevel=0.012)
    g.box((0, 0.18, -wall_depth / 2 - 0.06), (0.32, 0.045, 0.14), STONE, bevel=0.018)
    if _compact(g): return
    for x in (-0.38, 0.38):
        _lantern(g, x, 0.62, -wall_depth / 2 - 0.05, 0.62)


def _street_edge(g, *, tea=False):
    """Small stone approach, planters and clipped shrubs along the lane."""
    g.box((0, 0.17, 0.565), (0.40 if not tea else 0.46, 0.045, 0.11), STONE, bevel=0.02)
    for x in (-0.60, 0.60):
        g.cyl((x, 0.205, 0.43), 0.055, 0.075, STONE_DARK, n=10, top=0.045)
        g.ball((x, 0.27, 0.43), (0.052, 0.065, 0.052), '#72B46A:lacquer', n=8)
    for x, z in ((-0.42, 0.57), (-0.27, 0.59), (0.27, 0.59), (0.42, 0.57)):
        g.box((x, 0.178, z), (0.12, 0.025, 0.06), '#D8C7A7:stone', bevel=0.012)


def _traditional_front(g, *, tea=False):
    z = 0.47
    g.box((0, 0.425, z), (0.23, 0.47, 0.035), WOOD_DARK, bevel=0.018)
    g.box((0, 0.42, z + 0.022), (0.165, 0.38, 0.018), '#5A392F:lacquer', bevel=0.01)
    g.box((0, 0.42, z + 0.034), (0.018, 0.32, 0.012), GOLD, bevel=0.003)
    g.ball((0.057, 0.42, z + 0.046), (0.014, 0.014, 0.009), GOLD, n=8)
    _window(g, -0.30, 0.56, z, 0.22, 0.28, frame=WOOD_DARK, depth=0.065)
    _window(g, 0.30, 0.56, z, 0.22, 0.28, frame=WOOD_DARK, depth=0.065)
    _lantern(g, -0.49, 0.63, z + 0.02, 0.86)
    _lantern(g, 0.49, 0.63, z + 0.02, 0.86)
    # Carved horizontal lintel and tiny porch columns.
    g.beam((-0.50, 0.82, z + 0.01), (0.50, 0.82, z + 0.01), 0.025, WOOD_DARK, n=8)
    g.beam((-0.43, 0.875, z + 0.01), (0.43, 0.875, z + 0.01), 0.016, GOLD, n=8)
    for x in (-0.39, 0.39):
        g.cyl((x, 0.265, 0.535), 0.025, 0.20, WOOD, n=10, top=0.021)
        g.cyl((x, 0.17, 0.535), 0.042, 0.035, STONE_DARK, n=10, top=0.033)
    if tea:
        # A real projecting teal canopy distinguishes the tea room at a glance.
        g.box((0, 0.89, 0.51), (0.99, 0.075, 0.26), TEAL, bevel=0.035)
        g.box((0, 0.83, 0.60), (0.98, 0.10, 0.035), TEAL_DARK, bevel=0.012)
        for x in (-0.45, 0.45):
            g.beam((x, 0.17, 0.59), (x, 0.84, 0.59), 0.018, WOOD_DARK, n=8)
        for x in (-0.42, -0.21, 0, 0.21, 0.42):
            g.ball((x, 0.765, 0.622), (0.032, 0.035, 0.018), TEAL, n=8)
        # Guest table, stools, teapot and cups all fit inside the footprint.
        table_z = 0.45
        for x in (-0.28, 0.28):
            g.cyl((x, 0.225, table_z), 0.13, 0.045, WOOD, n=12, top=0.12)
            for dx, dz in ((-0.065, -0.055), (0.065, -0.055), (-0.065, 0.055), (0.065, 0.055)):
                g.beam((x + dx, 0.21, table_z + dz), (x + dx, 0.12, table_z + dz), 0.009, WOOD_DARK, n=6)
            g.cyl((x, 0.26, table_z), 0.036, 0.024, '#F3E6C9:stone', n=10, top=0.031)
            g.cyl((x - 0.054, 0.264, table_z), 0.013, 0.02, '#FBF0D7:window', n=8, top=0.013)
            g.ball((x + 0.048, 0.275, table_z), (0.033, 0.027, 0.03), '#F3E6C9:stone', n=8)
            g.beam((x + 0.067, 0.274, table_z), (x + 0.084, 0.274, table_z), 0.009, '#F3E6C9:stone', n=6)


def _flat_tile_canopy(g, width, depth, y, *, colors=ROOF, rows=14, cols=18):
    """Small crowned enamel tiles, useful for the station's broad platform roof."""
    buckets = [[] for _ in colors]
    verts_by_color = [[] for _ in colors]
    if _compact(g):
        rows, cols = max(6, rows // 2), max(8, cols // 2)
    for row in range(rows):
        for col in range(cols):
            x0 = -width / 2 + width * col / cols + 0.003
            x1 = -width / 2 + width * (col + 1) / cols - 0.003
            z0 = -depth / 2 + depth * row / rows + 0.003
            z1 = -depth / 2 + depth * (row + 1) / rows - 0.003
            points = [(x0, y, z0), (x0, y, z1), (x1, y, z1), (x1, y, z0),
                      ((x0 + x1) / 2, y + 0.008, (z0 + z1) / 2)]
            color_index = (row + col * 2) % len(colors)
            start = len(verts_by_color[color_index])
            verts_by_color[color_index].extend(points)
            buckets[color_index].extend(((start, start + 1, start + 4), (start + 1, start + 2, start + 4),
                                         (start + 2, start + 3, start + 4), (start + 3, start, start + 4)))
    for i, color in enumerate(colors):
        if buckets[i]:
            g.mesh(verts_by_color[i], buckets[i], color)


def _glass_walls(g, *, width=0.70, depth=0.72, bottom=0.38, top=1.15, columns=16, rows=16):
    """A faceted glass atrium with clear panel seams and the correct outward normals."""
    colors = [[], [], []]
    vertices = [[], [], []]
    for side in ('front', 'back', 'left', 'right'):
        for row in range(rows):
            for col in range(columns):
                xa = -width / 2 + width * col / columns + 0.006
                xb = -width / 2 + width * (col + 1) / columns - 0.006
                ya = bottom + (top - bottom) * row / rows + 0.006
                yb = bottom + (top - bottom) * (row + 1) / rows - 0.006
                za, zb = -depth / 2, depth / 2
                if side == 'front':
                    pane = [(xa, ya, zb + 0.004), (xb, ya, zb + 0.004), (xb, yb, zb + 0.004), (xa, yb, zb + 0.004)]
                elif side == 'back':
                    pane = [(xb, ya, za - 0.004), (xa, ya, za - 0.004), (xa, yb, za - 0.004), (xb, yb, za - 0.004)]
                elif side == 'right':
                    pane = [(width / 2 + 0.004, ya, zb - depth * col / columns), (width / 2 + 0.004, ya, zb - depth * (col + 1) / columns),
                            (width / 2 + 0.004, yb, zb - depth * (col + 1) / columns), (width / 2 + 0.004, yb, zb - depth * col / columns)]
                else:
                    pane = [(-width / 2 - 0.004, ya, za + depth * col / columns), (-width / 2 - 0.004, ya, za + depth * (col + 1) / columns),
                            (-width / 2 - 0.004, yb, za + depth * (col + 1) / columns), (-width / 2 - 0.004, yb, za + depth * col / columns)]
                color_index = (row + col + (1 if side in ('back', 'right') else 0)) % len(GLASS)
                start = len(vertices[color_index])
                vertices[color_index].extend(pane)
                colors[color_index].append((start, start + 1, start + 2, start + 3))
    for i, color in enumerate(GLASS):
        if colors[i]:
            g.mesh(vertices[i], colors[i], color)


def _museum(g):
    g.box((0, 0.08, 0), (1.39, 0.16, 1.17), STONE, bevel=0.06)
    g.box((0, 0.185, 0), (1.30, 0.055, 1.08), '#B8AA93:stone', bevel=0.018)
    # Two pale side galleries frame an open, luminous glass lantern atrium.
    for x in (-0.52, 0.52):
        g.box((x, 0.55, -0.02), (0.28, 0.64, 0.76), WALL, bevel=0.03)
        _window(g, x, 0.58, 0.385, 0.20, 0.29, frame=TEAL_DARK, depth=0.04)
        _window(g, x, 0.56, -0.405, 0.18, 0.25, frame=WOOD_DARK, depth=0.035, yaw=3.14159265359)
        g.beam((x, 0.88, -0.36), (x, 0.88, 0.36), 0.024, WOOD_DARK, n=8)

    # The center is no longer a solid dark box: slim lacquer piers, paneled
    # glass and exposed braces leave the inner court visibly open and bright.
    g.box((0, 0.26, 0), (0.80, 0.12, 0.80), STONE_DARK, bevel=0.025)
    for x in (-0.35, 0.35):
        for z in (-0.37, 0.37):
            g.box((x, 0.76, z), (0.035, 0.78, 0.035), TEAL_DARK, bevel=0.008)
    columns, rows = (4, 4) if _compact(g) else (8, 7)
    _glass_walls(g, width=0.70, depth=0.74, bottom=0.37, top=1.15, columns=columns, rows=rows)

    # Slim brass-colored mullions align to each pane; they remain finer than
    # the wide piers so the atrium reads as a display pavilion, not a box.
    for i in range(columns + 1):
        x = -0.35 + 0.70 * i / columns
        g.box((x, 0.76, 0.378), (0.008, 0.76, 0.012), '#D7F0E5:glass', bevel=0.002)
        g.box((x, 0.76, -0.378), (0.008, 0.76, 0.012), '#D7F0E5:glass', bevel=0.002)
    for i in range(rows + 1):
        y = 0.37 + 0.78 * i / rows
        g.box((0, y, 0.378), (0.68, 0.007, 0.012), '#D7F0E5:glass', bevel=0.002)
        g.box((0, y, -0.378), (0.68, 0.007, 0.012), '#D7F0E5:glass', bevel=0.002)
    # Recessed double doors, inset warm lantern panes and a carved lintel.
    g.box((0, 0.67, 0.411), (0.25, 0.40, 0.035), WOOD_DARK, bevel=0.012)
    g.box((0, 0.67, 0.433), (0.19, 0.34, 0.015), '#DDF1E9:glass', bevel=0.008)
    for x in (-0.38, 0.38):
        _lantern(g, x, 0.78, 0.435, 0.72)
    g.beam((-0.47, 1.03, 0.41), (0.47, 1.03, 0.41), 0.025, GOLD, n=8)

    # Shallow front water court, bordered by stone coping, stepping stones,
    # lotus buds and two miniature guardian lamps.
    g.box((0, 0.19, 0.425), (0.80, 0.05, 0.30), '#48B9C2:glass', bevel=0.018)
    for side in (-1, 1):
        x = side * 0.45
        g.box((x, 0.235, 0.425), (0.075, 0.11, 0.36), STONE, bevel=0.02)
        g.box((x, 0.28, 0.425), (0.09, 0.035, 0.38), STONE_DARK, bevel=0.012)
        g.cyl((side * 0.31, 0.235, 0.37), 0.055, 0.035, STONE, n=10, top=0.047)
        g.cyl((side * 0.16, 0.235, 0.49), 0.044, 0.03, STONE, n=10, top=0.038)
        g.ball((side * 0.23, 0.25, 0.41), (0.025, 0.012, 0.034), '#EAA7BD:lacquer', n=8)
        _lantern(g, side * 0.59, 0.34, 0.50, 0.58)
    # Rear doors and small light wells ensure the back elevation is composed too.
    g.box((0, 0.47, -0.445), (0.23, 0.39, 0.025), WOOD_DARK, bevel=0.012)
    _window(g, -0.20, 0.59, -0.414, 0.16, 0.21, frame=TEAL_DARK, depth=0.032, yaw=3.14159265359)
    _window(g, 0.20, 0.59, -0.414, 0.16, 0.21, frame=TEAL_DARK, depth=0.032, yaw=3.14159265359)
    g.beam((-0.47, 0.90, -0.43), (0.47, 0.90, -0.43), 0.022, WOOD_DARK, n=8)

    # Layered ceramic flying eaves and a smaller lantern cap preserve the
    # pavilion silhouette while making it distinct from a plain dark roof.
    _curved_roof(g, 1.45, 1.18, ridge_y=1.47, eave_y=1.31, upturn=0.075)
    g.box((0,1.208,0),(1.045,.221,.74),TEAL_DARK,bevel=.035)
    g.box((0,1.118,0),(1.269,.046,.84),GOLD,bevel=.016)
    g.box((0, 1.50, 0), (0.44, 0.075, 0.48), ROOF[1], bevel=0.025)
    g.box((0, 1.55, 0), (0.62, 0.045, 0.64), ROOF[0], bevel=0.025)
    for side in (-1, 1):
        g.beam((side * 0.46, 1.34, -0.44), (side * 0.68, 1.43, 0.53), 0.022, ROOF_LIGHT, n=8)
    g.cyl((0, 1.605, 0), 0.035, 0.07, GOLD, n=10, top=0.009)


def _station(g):
    g.box((0, 0.075, 0), (1.40, 0.15, 1.16), STONE, bevel=0.055)
    g.box((0, 0.17, 0), (1.20, 0.045, 0.88), STONE_DARK, bevel=0.018)
    g.box((0, 0.465, -0.03), (1.00, 0.55, 0.72), WALL, bevel=0.035)
    # Deep entrance bay and bright yellow platform doors.
    g.box((0, 0.435, 0.344), (0.29, 0.42, 0.04), WOOD_DARK, bevel=0.012)
    g.box((0, 0.43, 0.37), (0.23, 0.35, 0.018), '#7ABEC6:glass', bevel=0.01)
    for x in (-0.31, 0.31):
        _window(g, x, 0.55, 0.35, 0.25, 0.30, glow='#FFD575:window', frame=TEAL_DARK, depth=0.055)
    g.box((0, 0.24, 0.392), (0.94, 0.055, 0.035), YELLOW, bevel=0.012)
    for side in (-1, 1):
        _window(g, side * 0.515, 0.54, -0.03, 0.20, 0.26, glow='#FFD575:window',
                frame=TEAL_DARK, depth=0.032, yaw=side * 1.57079632679)
        g.beam((side * 0.508, 0.80, -0.32), (side * 0.508, 0.80, 0.31), 0.017, WOOD_DARK, n=8)
    _window(g, -0.24, 0.56, -0.407, 0.18, 0.25, frame=WOOD_DARK, depth=0.03, yaw=3.14159265359)
    _window(g, 0.24, 0.56, -0.407, 0.18, 0.25, frame=WOOD_DARK, depth=0.03, yaw=3.14159265359)
    g.box((0, 0.43, -0.405), (0.19, 0.39, 0.025), WOOD_DARK, bevel=0.012)
    g.box((0, 0.21, 0.47), (0.50, 0.04, 0.10), STONE, bevel=0.018)
    # Compact clock tower with a ceramic bezel and two visible hands.
    g.box((0, 1.15, -0.025), (0.41, 0.49, 0.38), WALL, bevel=0.025)
    g.box((0, 1.40, -0.025), (0.50, 0.055, 0.46), TEAL_DARK, bevel=0.018)
    g.ball((0, 1.18, 0.183), (0.15, 0.15, 0.025), GOLD, n=12)
    g.ball((0, 1.18, 0.208), (0.122, 0.122, 0.018), '#FFF0CE:window', n=12)
    g.beam((0, 1.18, 0.229), (0, 1.255, 0.229), 0.009, WOOD_DARK, n=6)
    g.beam((0, 1.18, 0.23), (0.058, 1.18, 0.23), 0.009, WOOD_DARK, n=6)
    g.ball((0, 1.18, 0.238), (0.014, 0.014, 0.01), LANTERN, n=8)
    # Yellow edged tiled platform roof, held high on slender posts.
    g.box((0, 0.93, 0.015), (1.45, 0.07, 1.18), ROOF[0], bevel=0.035)
    _flat_tile_canopy(g, 1.40, 1.12, 0.973, rows=10, cols=14)
    g.box((0, 0.889, 0.015), (1.43, 0.028, 1.16), YELLOW, bevel=0.012)
    support_x = (-0.59, -0.30, 0.30, 0.59) if not _compact(g) else (-0.59, 0, 0.59)
    for z in (-0.535, 0.535):
        for x in support_x:
            g.cyl((x, 0.48, z), 0.022, 0.77, TEAL_DARK, n=8, top=0.018)
            g.cyl((x, 0.865, z), 0.039, 0.035, YELLOW, n=10, top=0.032)
    for x in (-0.45, 0.45):
        g.box((x, 0.39, -0.405), (0.035, 0.32, 0.035), WOOD_DARK, bevel=0.008)
        g.box((x, 0.55, -0.405), (0.23, 0.035, 0.035), YELLOW, bevel=0.008)
    # Bench and a pair of yellow baggage blocks make the platform read as a station.
    g.box((0, 0.30, 0.54), (0.46, 0.05, 0.11), WOOD, bevel=0.018)
    for x in (-0.18, 0.18):
        g.beam((x, 0.28, 0.54), (x, 0.17, 0.54), 0.012, WOOD_DARK, n=6)
    for x in (-0.52, 0.52):
        g.box((x, 0.245, 0.48), (0.10, 0.15, 0.10), YELLOW, bevel=0.022)
    _lantern(g, -0.48, 0.75, 0.44, 0.70)
    _lantern(g, 0.48, 0.75, 0.44, 0.70)
    for side in (-1, 1):
        g.box((side * 0.48, 0.43, -0.03), (0.025, 0.22, 0.23), '#5A7778:lacquer', bevel=0.008)


def house(g, kind):
    """Build one centered, independently reusable village landmark.

    ``kind`` is one of ``home``, ``tea``, ``museum`` or ``station``. Each model
    stays within a 1.52 × 1.28 footprint, stands on y=0, faces +z, and remains
    between 1.12 and 1.65 units tall.
    """
    if kind == 'home':
        _house_shell(g)
        _traditional_front(g)
        _side_and_rear_windows(g, compact=_compact(g))
        _street_edge(g)
        for x in (-0.60, 0.60):
            g.beam((x, 0.93, 0.40), (x * 0.94, 1.03, 0.49), 0.018, WOOD_DARK, n=8)
    elif kind == 'tea':
        _house_shell(g, wall_width=1.01, wall_depth=0.86, ridge_y=1.36, eave_y=0.99)
        _traditional_front(g, tea=True)
        _side_and_rear_windows(g, wall_width=1.01, wall_depth=0.86, compact=_compact(g))
        _street_edge(g, tea=True)
        # Low side screens and glazed tea-room bays.
        for side in (-1, 1):
            _window(g, side * 0.525, 0.53, 0.0, 0.15, 0.26, frame=TEAL_DARK,
                    depth=0.032, yaw=side * 1.57079632679)
            g.box((side * 0.56, 0.30, 0.14), (0.22, 0.20, 0.04), TEAL, bevel=0.012, yaw=side * 1.57079632679)
    elif kind == 'museum':
        _museum(g)
    elif kind == 'station':
        _station(g)
    else:
        raise ValueError("kind must be 'home', 'tea', 'museum' or 'station'")

