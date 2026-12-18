Changelog
=========

.. rst-class:: lead

Changes in each release, newest first. HACS offers each new version as an update; the `GitHub releases
<https://github.com/gaborbernat/ha-route-timeline/releases>`_ carry the same notes and the archive.

.. towncrier release notes start

.. _release-0-2-1:

0.2.1 (2026-12-18)
------------------

.. _release-0-2-1-fixed:

Fixed
~~~~~

- Keep the map where you panned or zoomed it when new positions arrive, the card resizes, Home Assistant reconnects or
  the theme changes, until you pick another day, tracker or route, change the card's settings, or press **Fit map**.
  After a reconnect the card asks for the map tile token again within seconds when the first request fails (:pr:`62`) by
  :user:`gaborbernat`.

.. _release-0-2-0:

0.2.0 (2026-12-16)
------------------

.. _release-0-2-0-added:

Added
~~~~~

- A selected stop outside every zone can be saved as a Home Assistant zone in one step. A place visited on at least two
  outings in the last 90 days gives the zone its center and radius (:pr:`46`) by :user:`gaborbernat`.
- Add a collapsible summary of the shown range per tracker, with distance, trips, time at home, activities and the most
  visited places, and show distance per tracker instead of adding up trackers that shared a drive (:pr:`32`) by
  :user:`gaborbernat`.
- Add a ⋮ menu with heatmap and GPS point layers and move the satellite switch there. Each card remembers its own layers
  (:pr:`31`) by :user:`gaborbernat`.
- Administrators can read stays and trips from scripts with the ``route_timeline.get_timeline`` action, and ask Assist
  where a track was at a given time or how far it travelled, for tracks exposed to Assist (:pr:`36`) by
  :user:`gaborbernat`.
- Each track can create sensors for today's distance and driving time, the current stay and the last trip, plus a
  movement event entity that fires when a trip ends and a stay starts. The option is off by default. Distance and
  driving time keep long-term statistics, rebuilt for past days on first use (:pr:`33`) by :user:`gaborbernat`.
- Each track can set its own stay radius, minimum stay and an activity for trips that its sensor doesn't name. Set a car
  to **Driving** and its trips stay drives at any speed. A person's trip taken in a car, either one set to **Driving**
  or one with vehicle sensors such as a Tesla, shows as a ride in that car, split from any walk to or from the car in
  the same trip, while the car's drive names who rode along (:pr:`37`) by :user:`gaborbernat`.
- Export a selected trip, a day or the shown range as GPX or GeoJSON from the ⋮ menu, with each point's time (:pr:`43`)
  by :user:`gaborbernat`.
- Keep finished days after the recorder deletes them, so the calendar reaches back past its retention, and import
  history from Google Timeline exports and GPX files under **Configure** on the integration. An import never replaces a
  day the recorder held whole, and purging a tracker or removing its track deletes its saved days (:pr:`35`) by
  :user:`gaborbernat`.
- Pick a day from a month calendar that marks days with movement and their distance, jump to the last 7 or 30 days from
  **Range**, and swipe between days on a touch screen. Add the admin-only ``route_timeline/summary`` command that
  returns distance, trips and stays per tracker and day (:pr:`40`) by :user:`gaborbernat`.
- Repairs now flags a track whose tracker or sensor is gone, disabled or not recorded; the issues follow changes while
  Home Assistant runs. Diagnostics leave out coordinates, zone names and addresses (:pr:`38`) by :user:`gaborbernat`.
- Send the time and GPS accuracy of each route point to the card, and round route points to about a meter so a range
  loads at nearly its old size (:pr:`30`) by :user:`gaborbernat`.
- Show a live preview of the card in the card picker, suggest it for the trackers the integration records, link the card
  editor to the documentation, and span the full width of its section in a sections view (:pr:`41`) by
  :user:`gaborbernat`.
- Show photos from Home Assistant's Immich integration on the stops and trips where they were taken: a camera badge with
  the count, and a strip of thumbnails that open in Immich once the row is selected (:pr:`42`) by :user:`gaborbernat`.
- Show the battery energy, efficiency and battery levels of each car drive, and mark the stops where the car charged
  with the energy added and the charging time. Tesla trackers find their sensors on their own; other cars take them from
  the track's new **Vehicle (optional)** section (:pr:`34`) by :user:`gaborbernat`.
- Stop the calendar at the earliest day with history, offer **Import older history…** under that month, and note on a
  selected stop or trip from an archived day that it was computed with older settings (:pr:`49`) by :user:`gaborbernat`.
- Tap a trip or stop on the map to select its timeline row, see how often a selected stop's place was visited, draw
  routes with too few positions dashed, and highlight the car's route with a ride in it (:pr:`27`) by
  :user:`gaborbernat`.
- The card shows a one-line notice when the **Google Places** option is on but the Google Places integration is not set
  up (:pr:`48`) by :user:`gaborbernat`.
- The card's ⋮ menu has **Settings…**, where each viewer switches parts of the card and single trackers off for
  themselves, remembered on that device. The card editor sets what everyone starts with, in the same **List**, **Map**
  and **Export** groups (:pr:`61`) by :user:`gaborbernat`.

.. _release-0-2-0-changes:

Changes
~~~~~~~

- Details that the leaner card took off the list are one tap away again. The expanded **Summary** counts each tracker's
  stops, a selected stop says which visit it was or that it was the only one, a stop or trip from an archived day says
  it was computed with older settings, and a battery level that held shows once. A rider's trip says how far the car
  drove and what the phone reported, and offers **Show car**, which picks the car and selects its drive, and keeps the
  car's details while you pick the rider alone. A stop where the car charged after a shared drive stays in the list
  (:pr:`59`) by :user:`gaborbernat`.
- Each person or tracker is now a separate track on the integration page, so you can add, edit or remove one without
  reopening the settings. Upgrading moves the existing tracks over and keeps a copy of the previous settings in
  ``.storage/route_timeline.v1_entry``. **Reconfigure** now holds only the stop and GPS settings (:pr:`28`) by
  :user:`gaborbernat`.
- The date button's calendar now holds the range choices: **Last 7 days**, **Last 30 days** and **Custom range**, with
  the start and end fields inside it, so the separate **Range** menu is gone. One day drops its header and stop count,
  with the distances in the **Summary** row. A stop shows its visit count only when visited twice or more, a day
  archived with older settings says so once rather than on each row, with a link to the integration's page for an
  administrator, and a card showing one tracker leaves its name off the rows (:pr:`57`) by :user:`gaborbernat`.
- Trips show one name per mode, translated in the card: ``Automotive`` and ``in_vehicle`` show as Driving, ``on_foot``
  as Walking, and ``Cycling`` and ``on_bicycle`` as Bike. ``activity_icon_map`` keys for the reported states keep
  working (:pr:`29`) by :user:`gaborbernat`.

.. _release-0-2-0-fixed:

Fixed
~~~~~

- A day read while a recorder purge was still deleting it no longer shows the purged positions until midnight (:pr:`55`)
  by :user:`gaborbernat`.
- A map tap picks the route closest to it, steps through overlapping routes in timeline order on repeated taps, ignores
  trips the timeline hides, and reveals the selected row. The heatmap counts a ride in a tracked car once and a stay
  across midnight as one stay, and the selected row keeps its marker on the correct side in right-to-left languages
  (:pr:`39`) by :user:`gaborbernat`.
- A ride in a tracked car shows once, on the person's trip, which carries the car's riders and energy use, and a trip
  linked to a car is named Driving with a car icon. A picked tracker stays picked across dates, each photo shows once
  whatever the filter, the arrows of a range move by its length, a selection scrolls its details into view, and day
  headers stay in view while a long range scrolls. A narrow card shows the farthest distance of the day, battery levels
  that did not change are left out, a failed day shows its date with **Retry**, and **Save as zone** labels its field
  and gives the radius. Keyboard focus reaches the timeline before the map, rows say whether they expand, the date
  button names its day, and the calendar closes when focus leaves it (:pr:`54`) by :user:`gaborbernat`.
- Show hours without a leading zero on a 12-hour clock, as Home Assistant does (:pr:`27`) by :user:`gaborbernat`.
- Show the name from a Places sensor instead of its full state, keep a trip in one piece when the activity changes
  mid-way, name trips that report ``Still``, and trips of trackers without an activity sensor, from their speed, join
  stops split by GPS noise, keep a stop across a tracker silence of 12 hours or more when it reappears at the same spot,
  and mark trips with long gaps between positions (:pr:`29`) by :user:`gaborbernat`.
- The Assist tools, the ``route_timeline.get_timeline`` action and the per-track sensors now link rides the same way as
  the card, whatever the card has read. Location and the last trip no longer merge a ride with the walk it was split
  from (:pr:`53`) by :user:`gaborbernat`.

.. _release-0-2-0-documentation:

Documentation
~~~~~~~~~~~~~

- Add a troubleshooting page covering empty cards, missing stops, cut-short stays, place names and Google Places
  (:pr:`26`) by :user:`gaborbernat`.

.. _release-0-2-0-packaging:

Packaging
~~~~~~~~~

- Ship the integration icon and logos with the download, so Home Assistant shows them instead of a placeholder, and
  check every change with hassfest and the HACS validation (:pr:`26`) by :user:`gaborbernat`.

.. _release-0-1-1:

0.1.1 (2026-12-15)
------------------

.. _release-0-1-1-fixed:

Fixed
~~~~~

- Keep a stay that spans a Home Assistant restart in one piece, and cache older days again once a manual recorder purge
  finishes (:pr:`22`) by :user:`gaborbernat`.
- Load the map's stylesheet with the map, re-fit the map when the timeline folds, read out each day's stop count to
  screen readers, and keep the scale ruler clear of the map buttons in short panels (:pr:`24`) by :user:`gaborbernat`.
- Read each day the same whether it loads alone or in a range, save restart spans while trackers report, delete them
  when the integration is removed, scroll a vertical panel on landscape phones instead of clipping its header, and load
  ranges day by day until Home Assistant restarts into this version (:pr:`25`) by :user:`gaborbernat`.

.. _release-0-1-1-performance:

Performance
~~~~~~~~~~~

- Load a range of days in one request that reads the recorder once, instead of one request per day (:pr:`23`) by
  :user:`gaborbernat`.

.. _release-0-1-0:

0.1.0 (2026-12-15)
------------------

.. _release-0-1-0-added:

Added
~~~~~

- View trips and stops for up to 30 days in Home Assistant. Configure trackers in the integration and add the bundled
  Route Timeline card to a dashboard (:pr:`1`) by :user:`gaborbernat`.

.. _release-0-1-0-packaging:

Packaging
~~~~~~~~~

- Each release attaches CycloneDX SBOMs for the integration and the dashboard card, with build provenance and SBOM
  attestations for the HACS archive. Route Timeline is now available under the MIT license (:pr:`12`) by
  :user:`gaborbernat`.
