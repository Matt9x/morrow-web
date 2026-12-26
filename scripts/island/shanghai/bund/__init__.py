"""Toy-scale Bund landmark group for the Shanghai island scene."""

from math import cos, pi, sin


def bund(g):
    """Add a compact, three-building Bund ensemble to a Kit instance."""
    compact = bool(getattr(g, "compact", False))
    cream = "#EAD9B8:stone"
    pale = "#F8EBD1:porcelain"
    shade = "#B99B77:stone"
    trim = "#C69B53:gold"
    dark = "#3A3438:wood"
    roof = "#55565A:tile"
    green = "#3B8A62:tile"
    glass = "#94C7D1:glass"
    lit = "#FFD18A:window"
    rose = "#E7B5A6:lamp"

    # A shallow stepped plinth ties the three façades together.
    g.box((0, .045, 0), (3.34, .09, .91), "#C7B28D:stone", .035)
    g.box((0, .105, 0), (3.20, .045, .84), pale, .018)
    for x in (-1.52, 1.52):
        g.box((x, .145, 0), (.10, .075, .86), cream, .012)
    # Front approach steps occupy the permitted foreground depth.
    for i in range(3):
        z = .455 - i * .095
        y = .055 + i * .047
        g.box((0, y, z), (.66, y * 2, .105), pale, .012)
        if not compact:
            g.box((0, y * 2 + .015, z), (.63, .014, .088), trim, .004)

    def facade(x, width, base, height, depth, bays, *, front=True, back=True,
               side_tint=cream, window_height=.20):
        """Cream masonry block with paired front/rear lit bays and pilasters."""
        g.box((x, base + height / 2, 0), (width, height, depth), side_tint, .012)
        # Cornice courses make the floor line read clearly at miniature scale.
        for yy, thick, overhang, col in (
            (base + .035, .045, .045, shade),
            (base + height * .50, .035, .032, trim),
            (base + height - .025, .060, .075, pale),
        ):
            g.box((x, yy, 0), (width + overhang, thick, depth + .055), col, .008)
        for side in (-1, 1):
            px = x + side * (width / 2 - .045)
            g.box((px, base + height / 2, 0), (.065, height - .075, depth + .018), pale, .008)
            if not compact:
                for yy in (base + .09, base + height - .10):
                    g.box((px, yy, depth / 2 + .012), (.075, .025, .025), trim, .004)
                    g.box((px, yy, -depth / 2 - .012), (.075, .025, .025), trim, .004)
        count = bays
        span = width * .70
        for i in range(count):
            wx = x - span / 2 + span * (i + .5) / count
            for side, enabled in ((1, front), (-1, back)):
                if not enabled:
                    continue
                z = side * (depth / 2 + .012)
                w = min(.14, span / count * .57)
                h = min(window_height, height * .34)
                wy = base + height * .57
                g.box((wx, wy, z), (w + .045, h + .045, .026), dark, .004)
                g.box((wx, wy, z + side * .016), (w, h, .012), lit, 0)
                if not compact:
                    g.box((wx, wy, z + side * .025), (.012, h * .86, .008), trim, 0)
                    g.box((wx, wy, z + side * .025), (w * .84, .012, .008), trim, 0)
                    g.box((wx, wy - h * .57, z + side * .020), (w + .052, .018, .026), pale, .003)
        return base + height

    def roofline(x, width, y, depth, color=roof):
        # Layered flat mansard/eave silhouette, with small corner finials.
        g.box((x, y, 0), (width + .14, .052, depth + .14), color, .018)
        g.box((x, y + .036, 0), (width + .10, .018, depth + .10), trim, .005)
        if not compact:
            for px in (x - width / 2, x + width / 2):
                for pz in (-depth / 2, depth / 2):
                    g.ball((px, y + .075, pz), (.027, .034, .027), trim, 7)

    # HSBC: broad neoclassical block and a recognizable, warm stone dome.
    hx, hw, hd = -1.02, 1.04, .70
    htop = facade(hx, hw, .14, .66, hd, 5, window_height=.19)
    roofline(hx, hw, htop + .015, hd)
    # Pediment and columned portico on both the promenade and river façades.
    for side in (-1, 1):
        z = side * (hd / 2 + .055)
        g.beam((hx - .37, htop + .05, z), (hx, htop + .28, z), .026, pale, 6)
        g.beam((hx, htop + .28, z), (hx + .37, htop + .05, z), .026, pale, 6)
        g.box((hx, htop + .055, z), (.80, .035, .055), trim, .006)
        for i in range(5):
            px = hx - .32 + i * .16
            g.cyl((px, .39, z), .027, .43, pale, n=8, top=.031)
            g.cyl((px, .18, z), .043, .055, trim, n=8)
    dome_y = htop + .065
    g.cyl((hx, dome_y, 0), .34, .075, pale, n=16, top=.32)
    g.ball((hx, dome_y + .17, 0), (.295, .20, .285), "#D8C5A4:stone", 12)
    g.cyl((hx, dome_y + .335, 0), .115, .10, cream, n=12, top=.09)
    g.ball((hx, dome_y + .41, 0), (.09, .105, .09), pale, 9)
    g.cyl((hx, dome_y + .49, 0), .017, .12, trim, n=8, top=.004)
    if not compact:
        for angle in range(0, 360, 45):
            a = angle * pi / 180
            g.beam((hx + .285 * sin(a), dome_y + .035, .275 * cos(a)),
                   (hx + .17 * sin(a), dome_y + .22, .16 * cos(a)), .009, pale, 5)

    # Customs House: tall, centered clock tower, the dominant vertical anchor.
    cx, cw, cd = .03, 1.03, .74
    ctop = facade(cx, cw, .14, .84, cd, 5, window_height=.22, side_tint="#EBDDCA:stone")
    roofline(cx, cw, ctop + .008, cd, "#5A5653:tile")
    # Upper attic lantern and shoulders step inward into the clock stage.
    g.box((cx, 1.095, 0), (.72, .19, .58), pale, .015)
    for side in (-1, 1):
        z = side * .305
        for px in (cx - .29, cx + .29):
            g.box((px, 1.095, z), (.045, .19, .035), trim, .006)
        g.box((cx, 1.198, z), (.82, .035, .075), cream, .008)
        g.box((cx, 1.235, z), (.68, .018, .06), trim, .005)

    # Clock faces are flat, layered rings with hands; duplicate on river side.
    def clock_face(z, side):
        center_y = 1.37
        n = 24 if not compact else 12
        outer, inner = .177, .145
        points = []
        for radius in (outer, inner):
            for i in range(n):
                a = 2 * pi * i / n
                points.append((cx + radius * sin(a), center_y + radius * cos(a), z))
        faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        g.mesh(points, [tuple(reversed(f)) for f in faces] if side==1 else faces, trim)
        disk = [(cx, center_y, z + side * .008)] + [
            (cx + .142 * sin(2 * pi * i / n),
             center_y + .142 * cos(2 * pi * i / n), z + side * .008)
            for i in range(n)]
        g.mesh(disk, [(0, i + 1, (i + 1) % n + 1)[::-side] for i in range(n)], '#ffe3a8:window')
        for i in range(12 if not compact else 4):
            a = 2 * pi * i / (12 if not compact else 4)
            r = .119
            px, py = cx + r * sin(a), center_y + r * cos(a)
            g.ball((px, py, z + side * .013), (.008, .008, .006), trim, 5)
        g.beam((cx, center_y, z + side * .017),
               (cx + .010, center_y + .085, z + side * .017), .015, dark, 6)
        g.beam((cx, center_y, z + side * .017),
               (cx - .064, center_y - .026, z + side * .017), .018, dark, 6)
        g.ball((cx, center_y, z + side * .023), (.016, .016, .008), trim, 7)
    g.box((cx, 1.365, 0), (.76, .36, .58), pale, .018)
    for side in (-1, 1):
        z = side * .306
        g.box((cx, 1.178, z), (.86, .035, .07), trim, .006)
        for px in (cx - .30, cx + .30):
            g.box((px, 1.365, z), (.038, .34, .025), trim, .004)
    clock_face(.335, 1)
    clock_face(-.335, -1)
    # Bell roof and narrow gilded finial cap the tower.
    g.box((cx, 1.555, 0), (.91, .045, .69), "#4E514F:tile", .01)
    g.box((cx, 1.601, 0), (.745, .053, .556), trim, .017)
    g.box((cx, 1.651, 0), (.621, .063, .467), pale, .018)
    g.box((cx, 1.690, 0), (.507, .037, .366), "#539396:tile", .012)
    g.cyl((cx, 1.722, 0), .129, .068, trim, n=12, top=.081)

    # Peace Hotel: slightly narrower wing with green copper mansard and spire.
    px, pw, pd = 1.11, .78, .66
    ptop = facade(px, pw, .14, .77, pd, 4, window_height=.19, side_tint="#E8D6B9:stone")
    roofline(px, pw, ptop + .012, pd, "#4D6256:tile")
    g.box((px, 1.045, 0), (.58, .12, .47), pale, .012)
    g.cyl((px, 1.13, 0), .32, .075, trim, n=12, top=.29)
    g.cyl((px, 1.335, 0), .394, .365, green, n=4, top=.058, yaw=pi/4)
    for a in [-1,1]:
        for b in [-1,1]:
            g.beam((px+.28*a,1.151,b*.28),(px+.041*a,1.518,b*.041),.014,'#84bf98:tile')
    g.cyl((px, 1.51, 0), .04, .09, trim, n=8, top=.005)
    g.ball((px, 1.56, 0), (.022, .024, .022), trim, 7)

    # Discreet rose-colored lamps articulate the quay-facing corners.
    for x in (-1.58, 1.58):
        g.cyl((x, .24, .38), .018, .17, trim, n=6)
        g.ball((x, .34, .38), (.045, .052, .045), rose, 8)
