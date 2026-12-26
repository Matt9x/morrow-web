# Third-party sources and notices

The new web surface is original Morrow code under MIT. Dependencies retain their own licenses; the exact dependency graph is pinned in pnpm-lock.yaml. This file is a source inventory, not a claim of completed publication review.

- shadcn/ui source components: https://ui.shadcn.com/ (MIT). Retain upstream component/package notices.

  Copyright (c) 2023 shadcn. The MIT permission and warranty text distributed in LICENSE applies to these components as well; this upstream attribution is retained alongside it. Original text: https://github.com/shadcn-ui/ui/blob/main/LICENSE.md
- React, Vite, Tailwind CSS, Fastify, Zod, AI SDK, Lucide, Vitest and Playwright retain their package licenses. Both web builds emit third-party-licenses.txt beside index.html with the bundled dependencies' notices.
- Morrow contributors authored the itinerary illustration in apps/web/src/assets/itinerary-route.svg and the browser recording in docs/alpha/conflict-repair.mp4 for this project. The recording depicts the published synthetic task, not map-provider imagery. These project assets are included under MIT. Original domain/protocol source is included with this work.
- UI research: BoardUI, Bencho, HeroUI, beUI and Watermelon UI public previews. No Pro template or competitor APK assets are included.
- Agnes and AMap are external hosted services governed by their own terms; their API access/data are not licensed by this project's MIT license.

Before release, enumerate installed production package licenses and verify distribution of any copied asset. Unknown ownership or license keeps that item out of the public package.

## Six miniature city scenes

- The geometry in `scripts/island/` was built locally for Morrow in Blender. Its generated GLB uses the EXT_meshopt_compression extension. No downloaded model library or external texture is required.
- The runtime bundles three 0.182.0, @react-three/fiber 9.8.2 and gsap 3.14.2. See the package notices in the built third-party-licenses.txt and [GSAP terms](https://gsap.com/standard-license/).
- The meshoptimizer 0.22.0 encoder is a build tool. The Three.js distribution includes a meshoptimizer decoder. A copy of the [upstream notice](scripts/island/meshoptimizer-LICENSE.md) accompanies the generator.

## Local artwork and fonts

- Five images under apps/web/src/editions/art were generated for Morrow using ImageGen. They do not document actual locations.
- The assets include six editable Blender scenes, GLB exports and rendered previews. The favicon is a local SVG. See [model sources](scripts/island/README.md).
- IBM Plex Mono Latin files are from Fontsource, copyright IBM Corp. See [SIL OFL 1.1](apps/web/src/assets/fonts/IBM-Plex-Mono-OFL.txt). Anton, Bodoni Moda and Fredoka retain their [notices and licenses](apps/web/src/editions/fonts/SOURCES.md).
