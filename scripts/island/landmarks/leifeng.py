"""Toy-scaled five-storey Wuyue pagoda for the island landmark kit."""

from math import cos, pi, sin


def pagoda(g):
    """Build a centered, eight-sided Leifeng Pagoda with its foot at y=0."""
    sides = 8
    step = 2 * pi / sides
    corner_offset = -pi / 8
    compact = bool(getattr(g, "compact", False))
    arc_divisions = 2 if compact else 3
    rail_sides = 5
    # Bright vermilion, matte gold and honey light, with porcelain and lacquer
    # breaks so the five lantern storeys read as separate architecture.
    stone = "#D9C18D:stone"
    stone_light = "#F0DDAE:stone"
    stone_shadow = "#A98A62:stone"
    vermilion = "#D43B2C:tile"
    vermilion_light = "#F04B2C:tile"
    roof_red = "#C52E25:tile"
    roof_orange = "#E94428:tile"
    roof_coral = "#F56538:tile"
    roof_shadow = "#762A26:wood"
    lacquer = "#922C2B:lacquer"
    wood = "#7B3029:wood"
    wood_light = "#BE4834:wood"
    gold = "#D99C3C:gold"
    gold_light = "#F3CB72:gold"
    window_glow = "#FFC76B:window"
    lamp_glow = "#FF4A20:lamp"
    dark_inset = "#332540:lacquer"

    def point(radius, y, angle):
        return (sin(angle) * radius, y, cos(angle) * radius)

    def roof(y, outer_radius, rise, crown=False):
        # A turned-up hip at every corner, with a shallow saddle between hips.
        divisions = 2 if compact else 6
        count = 8*divisions
        def section(radius, height, lift):
            ring = []
            for k in range(count):
                fraction = (k % divisions) / divisions
                a = corner_offset + k * 2*pi / count
                arris = abs(fraction * 2 - 1)
                flare = arris**3
                r = outer_radius * radius * cos(pi/8) / cos((fraction-.5)*step)
                ring.append(point(r, y + height*rise + outer_radius*lift*flare, a))
            return ring

        rows = [section(*s) for s in [
            (1,0,.143),(.943,.025,.103),(.83,.155,.059),(.66,.46,.018),
            (.46,.74,.006),(.16,.975,.001),(.01,1,0)]]
        def stripe(a,b,col,smooth=False):
            g.mesh(a+b,[(i,(i+1)%count,count+(i+1)%count,count+i) for i in range(count)],col,smooth)
        if compact:
            stripe(rows[0],rows[2],roof_orange,True)
            stripe(rows[2],rows[4],vermilion_light,True)
            stripe(rows[4],rows[6],roof_red,True)
        else:
            for i, shade in enumerate([roof_red,roof_orange,vermilion_light,roof_orange,roof_red,roof_red]):
                stripe(rows[i],rows[i+1],shade,True)
        bottom=[(a,b-.044,c) for a,b,c in rows[0]]
        gilt=[(a,b-.017,c) for a,b,c in rows[0]]
        stripe(bottom,gilt,lacquer)
        stripe(gilt,rows[0],gold_light)
        stripe(section(.67,-.15,0),bottom,roof_shadow)
        for i in range(0,count,divisions):
            pts=[rows[j][i] for j in (0,1,2,3,4)]
            if compact: pts=[pts[0],pts[4]]
            for a,b in zip(pts,pts[1:]):
                g.beam(a,b,.019,roof_coral,n=5)
            a=corner_offset+i*2*pi/count
            tip=point(outer_radius*1.009,pts[0][1]+.046,a)
            g.beam(pts[0],tip,.018,gold_light,5)
            g.ball(tip,(.025,.038,.025),gold_light,7)
            if not compact:
                # Paired tile ribs sit just above the visible strip of each pitched plane.
                for j in (2,4):
                    k=i+j
                    g.beam(rows[0][k],rows[2][k],.008,roof_coral,4)
                    g.beam(rows[2][k],rows[3][k],.008,vermilion,4)
            # The brighter lower pairs of lanterns remain legible at typical canvas size.
            if (i//divisions)%2==0 or (not compact and outer_radius>.78):
                rad=outer_radius*.936
                drop=.092 if outer_radius>.62 else .063
                height=y-drop
                g.beam(point(rad,y+.034,a),point(rad,height,a),.013,gold,5)
                g.ball(point(rad,height,a),(.049,.063,.049),lamp_glow,8)
                if not compact:
                    g.cyl(point(rad,height-.058,a),.032,.021,gold,n=6)
                    g.cyl(point(rad,height-.086,a),.01,.04,vermilion_light,n=5)
        # An unbroken octagonal drum supports the next storey all around.
        if not crown:
            g.cyl((0,y+rise*.53,0),outer_radius*.715,rise*.995,wood,n=8,top=outer_radius*.65,yaw=corner_offset)

    # Three broad stone courses with thin vermilion and gold arrises.
    g.cyl((0.0, 0.090, 0.0), 0.948, 0.180, stone_shadow, n=8, top=0.930)
    g.cyl((0.0, 0.196, 0.0), 0.900, 0.052, vermilion, n=8, top=0.878)
    g.cyl((0.0, 0.250, 0.0), 0.865, 0.056, stone_light, n=8, top=0.838)
    g.cyl((0.0, 0.311, 0.0), 0.827, 0.066, lacquer, n=8, top=0.797)
    g.cyl((0.0, 0.378, 0.0), 0.790, 0.066, gold, n=8, top=0.765)
    g.cyl((0.0, 0.426, 0.0), 0.755, 0.040, stone_light, n=8, top=0.744)

    # Six stone treads reach from the soil to the entry. End stones carry a brass cap.
    for i in range(6):
        z=1.144-i*.079
        h=.078+i*.083
        g.box((0,h*.5,z),(.43,h,.121),stone_light,.012)
        for side in [-1,1]:
            g.box((side*.232,h*.5+.046,z),(.052,h+.092,.109),stone,.008)
            if i in [0,5]:
                g.cyl((side*.232,h+.111,z),.041,.104,wood,n=6)
                g.ball((side*.232,h+.18,z),(.047,)*3,gold,8)
    for side in [-1,1]:
        g.beam((side*.232,.256,1.144),(side*.232,.671,.749),.019,gold,n=6)

    # (balcony base, wall height, wall radius, swept eave radius, roof rise)
    # Each landing meets the peak of the roof below it with a slim shadow gap.
    floors = (
        (0.420, 0.260, 0.735, 0.975, 0.200),
        (1.050, 0.220, 0.620, 0.825, 0.170),
        (1.610, 0.190, 0.510, 0.695, 0.150),
        (2.120, 0.170, 0.410, 0.575, 0.130),
        (2.590, 0.140, 0.320, 0.465, 0.110),
    )

    for floor_index, (base_y, wall_height, radius, eave_radius, roof_rise) in enumerate(floors):
        eave_y = base_y + 0.150 + wall_height
        wall_base = base_y + 0.150
        apothem = radius * cos(pi / sides)
        window_y = wall_base + wall_height * 0.55

        # Raised octagonal landing and an open balustrade around each storey.
        landing_radius = radius + 0.085
        g.cyl((0.0, base_y + 0.040, 0.0), landing_radius, 0.070, stone,
              n=sides, top=landing_radius * 0.985, yaw=corner_offset)
        rail_radius = radius + 0.060
        rail_low = base_y + 0.074
        rail_high = base_y + 0.143
        rail_points = [point(rail_radius, rail_low, corner_offset + i * step) for i in range(sides)]
        high_points = [point(rail_radius, rail_high, corner_offset + i * step) for i in range(sides)]
        for index in range(sides):
            if floor_index==0 and index==0: continue
            next_index = (index + 1) % sides
            g.beam(rail_points[index], rail_points[next_index], 0.010, wood_light, n=rail_sides)
            g.beam(high_points[index], high_points[next_index], 0.012, gold, n=rail_sides)
            g.beam(rail_points[index], high_points[index], 0.012, vermilion, n=rail_sides)
            # Hollow balusters leave a deliberate open rhythm between posts.
            for division in range(1, arc_divisions):
                fraction = division / arc_divisions
                x = rail_points[index][0] * (1 - fraction) + rail_points[next_index][0] * fraction
                z = rail_points[index][2] * (1 - fraction) + rail_points[next_index][2] * fraction
                g.beam((x, rail_low, z), (x, rail_high, z), 0.0055, gold_light, n=6)

        g.cyl((0,base_y+.108,0),radius*.91,.092,lacquer,n=sides,yaw=corner_offset)
        # Cream lantern walls taper slightly at their upper rim.
        g.cyl((0.0, wall_base + wall_height * 0.50, 0.0), radius, wall_height, stone_light,
              n=sides, top=radius * 0.985, yaw=corner_offset)
        g.cyl((0.0, wall_base + 0.020, 0.0), radius + 0.022, 0.036, lacquer,
              n=sides, top=radius + 0.014, yaw=corner_offset)
        g.cyl((0.0, eave_y - 0.020, 0.0), radius + 0.034, 0.040, vermilion,
              n=sides, top=radius + 0.023, yaw=corner_offset)

        # Coral corner columns with gold collars provide a readable timber frame.
        post_radius = radius * 0.982
        for index in range(sides):
            angle = corner_offset + index * step
            x, _, z = point(post_radius, wall_base, angle)
            if compact:
                g.box((x,wall_base+wall_height*.5,z),(.05,wall_height,.05),wood_light,yaw=angle)
                continue
            g.cyl((x, wall_base + wall_height * 0.50, z),
                  0.026 if floor_index < 2 else 0.020, wall_height + 0.016, wood_light,
                  n=6, top=0.024 if floor_index < 2 else 0.018)
            g.cyl((x, wall_base + 0.018, z), 0.030 if floor_index < 2 else 0.023, 0.018,
                  gold, n=6, top=0.027 if floor_index < 2 else 0.020)

        # Eight outward-facing bays: dark lacquer reveal, wide amber glass,
        # and a sill so the glowing bands remain legible from afar.
        side_width = 2 * radius * sin(pi / sides)
        for index in range(sides):
            angle = index * step
            if floor_index == 0 and index == 0:
                continue
            center_radius = apothem + 0.017
            center = point(center_radius, window_y, angle)
            window_height = wall_height * 0.72
            window_width = side_width * 0.48
            g.box(center, (window_width, window_height, 0.030), dark_inset, bevel=0, yaw=angle)
            g.box(point(center_radius + 0.019, window_y, angle),
                  (window_width * 0.70, window_height * 0.74, 0.014),
                  window_glow, bevel=0, yaw=angle)
            if compact: continue
            g.box(point(center_radius + 0.027, window_y - window_height * 0.48, angle),
                  (window_width * 1.16, 0.014, 0.034), gold_light, bevel=0, yaw=angle)
            # A single fine mullion divides the lamp-lit panes.
            g.box(point(center_radius + 0.029, window_y, angle),
                  (0.010, window_height * 0.66, 0.010), gold, bevel=0, yaw=angle)

        if floor_index == 0:
            # A recessed, symmetrical entry; the short arch is assembled from
            # simple beams so it remains inexpensive and reads from all angles.
            front = apothem + 0.023
            door_y = wall_base + 0.075
            door_height = 0.285
            g.box((0.0, door_y, front), (0.265, door_height, 0.045), lacquer, bevel=0.004)
            g.box((0.0, door_y - 0.006, front + 0.026), (0.188, door_height * 0.86, 0.018),
                  dark_inset, bevel=0)
            g.box((-0.050, door_y, front + 0.038), (0.012, door_height * 0.78, 0.010),
                  gold, bevel=0)
            g.box((0.050, door_y, front + 0.038), (0.012, door_height * 0.78, 0.010),
                  gold, bevel=0)
            arch_top = door_y + door_height * 0.45
            arch_radius = 0.094
            arch_points = [(arch_radius * cos(pi * i / 8),
                            arch_top + 0.035 * sin(pi * i / 8), front + 0.046) for i in range(9)]
            for index in range(8):
                g.beam(arch_points[index], arch_points[index + 1], 0.006, gold_light, n=6)
            g.ball((0.072, door_y, front + 0.049), (0.012, 0.012, 0.012), gold_light, n=8)

        # Layered bracket blocks and diagonal corbels cast alternating red/wood shadow.
        for index in range(sides):
            angle = corner_offset + index * step
            if compact: continue
            bracket_center = point(radius * 0.92, eave_y - 0.050, angle)
            g.box(bracket_center, (0.110, 0.040, 0.074), wood, bevel=0, yaw=angle)
            inner = point(radius * 0.90, eave_y - 0.060, angle)
            outer = point(eave_radius * 0.90, eave_y + 0.022, angle)
            g.beam(inner, outer, 0.016 if floor_index < 2 else 0.011, lacquer, n=6)
            g.box(point(radius * 0.92, eave_y - 0.018, angle),
                  (0.084, 0.018, 0.052), gold, bevel=0, yaw=angle)

        # Every tier remains open and distinct; its roof curves upward from the eave.
        roof(eave_y + 0.010, eave_radius, roof_rise, floor_index == 4)

    # Nine-ring gold cap.
    final_peak = floors[-1][0] + 0.150 + floors[-1][1] + floors[-1][4]
    g.cyl((0.0, final_peak + 0.020, 0.0), 0.066, 0.040, gold, n=8, top=0.054)
    g.cyl((0.0, final_peak + 0.052, 0.0), 0.047, 0.022, gold_light, n=8, top=0.034)
    for j in range(5 if compact else 9):
        k=j*2 if compact else j
        g.cyl((0,final_peak+.08+.016*k,0),.064-k*.005,.018,gold_light if j%2 else gold,n=10,top=.046-k*.004)
    g.cyl((0,final_peak+.24,0),.044,.133,gold,n=10,top=.003)
    g.ball((0,final_peak+.212,0),(.052,.047,.052),gold_light,10)
