"""Toy-scale Xiguan arcade houses for the Guangzhou island scene."""

from math import cos, pi, sin


def arcade(g):
    """Add a four-house Xiguan shophouse row to a Kit instance."""
    compact = bool(getattr(g, "compact", False))
    paints = ("#F3D38F:stone", "#9BCBB1:stone", "#E99579:stone", "#F0E8D5:porcelain")
    pale = "#FFF0D5:porcelain"
    trim = "#D9B574:gold"
    wood = "#58463B:wood"
    dark = "#3C4542:wood"
    glass = "#65AEB5:glass"
    awnings = ("#D9684F:lamp", "#F2D6A1:tile", "#D9674F:lamp", "#91BFA7:tile")
    lit = "#FFD28B:window"
    roof = "#C66D4F:tile"

    # Continuous stone footing and a shallow, clean roof deck keep the row coherent.
    g.box((0, .055, 0), (3.575, .11, 1.02), "#D9C8A7:stone", .025)
    g.box((0, .119, 0), (3.50, .035, .96), pale, .012)
    centers = (-1.335, -.445, .445, 1.335)
    width = .86
    front = .404
    back = -.446
    ground = .137
    spring = .405
    arch_radius = .171

    def arch(cx, z, color, radius=arch_radius, thickness=.027, steps=8):
        """A front-facing raised arch band, built as correctly wound surface quads."""
        steps = 5 if compact else steps
        outer = radius + thickness
        points = []
        for r in (radius, outer):
            points.extend((cx + r*cos(pi*i/steps), spring + r*sin(pi*i/steps), z)
                          for i in range(steps + 1))
        faces = []
        for i in range(steps):
            # Viewed from +Z, this winding gives the visible face an outward normal.
            faces.append((i, steps+1+i, steps+2+i, i+1))
        g.mesh(points, faces, color)

    for index, (cx, paint) in enumerate(zip(centers, paints)):
        left, right = cx - width/2, cx + width/2
        # Main masonry mass begins above the open, recessed shop arcade.
        g.box((cx, 1.056, -.026), (width, .982, .837), paint, .012)
        # Deep ground-floor shadow wall and two individually recessed shop bays.
        g.box((cx, .354, .14), (width-.045, .48, .035), dark, .006)
        for bay in range(2):
            bx = left + .225 + bay*.41
            # Shadowed door/window sits behind the outer colonnade.
            g.box((bx, .321, .165), (.204, .316, .018), wood, .006)
            g.box((bx, .329, .178), (.166, .271, .012), glass if bay else "#D08B58:wood", .003)
            if not compact:
                g.box((bx, .329, .188), (.012, .267, .010), trim, .002)
                g.box((bx, .330, .189), (.159, .012, .010), trim, .002)
            # Low display ledge and a shaded shop canopy over each opening.
            g.box((bx, .148, .235), (.248, .036, .39), pale, .008)
            g.box((bx, .594, .355), (.37, .035, .20), awnings[index], .009)
            g.box((bx, .573, .425), (.37, .018, .045), pale, .004)

        # Two open archways per house. Columns stand in front of the recessed shop,
        # and the arch bands join their spring points without covering the openings.
        supports = (left+.045, left+.43, right-.045)
        for px in supports:
            g.cyl((px, (ground+spring)/2, .419), .038, spring-ground, pale, n=10, top=.045)
            g.cyl((px, ground+.018, .419), .052, .036, trim, n=10)
            g.cyl((px, spring-.012, .419), .047, .035, pale, n=10)
        for ax in (left+.237, left+.623):
            arch(ax, .442, pale, steps=9)
        g.box((cx, .585, .39), (width, .044, .105), pale, .009)
        g.box((cx, .155, .371), (width, .055, .19), "#D0B98F:stone", .012)

        # Story bands and projecting belt cornice.
        for yy, thick, depth, color in ((.625,.045,.99,trim), (1.205,.041,.985,pale),
                                         (1.465,.066,1.00,pale)):
            g.box((cx, yy, 0), (width+.04, thick, depth), color, .008)

        # Louvered upper windows with substantial frames and small projecting sills.
        for floor_y in (.825, 1.055):
            for bay in range(2):
                wx = left + .225 + bay*.41
                g.box((wx, floor_y, front-.012), (.242,.184,.032), wood, .006)
                g.box((wx, floor_y, front+.007), (.208,.151,.014), lit, .003)
                if not compact:
                    g.box((wx, floor_y, front+.017), (.016,.154,.012), trim, .002)
                    for slat in range(4):
                        sy = floor_y-.051+slat*.034
                        g.box((wx, sy, front+.022), (.197,.009,.012), "#9F8B69:wood", .002)
                g.box((wx, floor_y-.104, front+.018), (.275,.025,.080), pale, .005)
                # Matching rear windows make the back legible from orbiting views.
                g.box((wx, floor_y, back-.008), (.205,.151,.016), "#8DAEA2:glass", .003)

        # Slim balcony rails, posts and end returns, deliberately kept below the panes.
        rail_y = .706
        g.beam((left+.065,rail_y,front+.077),(right-.065,rail_y,front+.077),.012,trim,6)
        for px in (left+.065, right-.065):
            g.beam((px,.632,front+.077),(px,rail_y,front+.077),.013,pale,6)
        if not compact:
            for j in range(1,8):
                px = left+.065+j*(width-.13)/8
                g.beam((px,.635,front+.077),(px,rail_y-.008,front+.077),.007,pale,5)

        # South Seas parapet: stepped shoulders, inset panel, and a curved gable.
        g.box((cx,1.532,.385),(width+.015,.109,.136),paints[index],.012)
        g.box((cx,1.584,.387),(width-.12,.052,.138),pale,.009)
        g.box((cx,1.612,.389),(.36,.033,.147),trim,.007)
        g.box((cx,1.63,.390),(.29,.038,.148),paint,.006)
        g.box((cx,1.332,.416),(.34,.125,.049),paints[index],.009)
        for s in (-1,1):
            g.box((cx+s*.132,1.332,.451),(.025,.111,.028),trim,.007)
        # Scalloped parapet crown, tessellated as a low, tidy arch.
        n = 8 if compact else 12
        crown = [(cx+.23*cos(pi*i/n),1.635+.105*sin(pi*i/n),.461) for i in range(n+1)]
        crown += [(cx+.23*cos(pi*i/n),1.602+.105*sin(pi*i/n),.461) for i in range(n+1)]
        faces = [(i,i+1,n+2+i,n+1+i) for i in range(n)]
        g.mesh(crown, faces, pale)
        g.mesh(crown, [tuple(reversed(f)) for f in faces], paint)
        # Roof tiles form a shallow terracotta cap visible from above and behind.
        g.box((cx,1.557,-.072),(width-.035,.045,.763),roof,.009)
        if not compact:
            for k in range(1,8):
                x = left+k*width/8
                g.beam((x,1.585,-.448),(x,1.585,.31),.012,"#E59869:tile",5)
        # Side pilasters and corner finials finish both ends of each house.
        for px in (left+.025,right-.025):
            g.box((px,1.03,0),(.040,.69,.94),pale,.006)
            g.ball((px,1.588,.39),(.031,.044,.031),trim,7)

    # Shared top cornice and restrained lanterns punctuate the continuous arcade.
    g.box((0,1.434,0),(3.55,.046,1.00),"#E6D2AD:stone",.009)
    for cx in centers:
        for side in (-1,1):
            z = side*.459
            g.beam((cx,1.19,z),(cx,1.35,z),.012,trim,6)
            g.ball((cx,1.365,z),(.022,.028,.022),"#E6B95F:gold",7)
