# @morrow/web-core

Pure browser-safe planning rules and JSON/Markdown interchange for the Morrow web application. The canonical itinerary remains `core` (`@morrow/domain` TripSnapshot); this package stores only web planning constraints and supporting facts alongside it.

All money values use integer fen (CNY minor units). Missing hard facts produce a DRAFT. The sample trips are synthetic and are not suitable as real-world route or opening data.
