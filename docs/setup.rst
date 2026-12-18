Set up Route Timeline
=====================

.. rst-class:: lead

Route Timeline turns the GPS history `Home Assistant <https://www.home-assistant.io/>`_ already records into a map and
a list of trips and stops. Install it, pick who to follow, add the card, and you are done. Everything after that is
optional.

.. grid:: 1
   :gutter: 3
   :class-container: feature-grid

   .. grid-item-card:: :octicon:`location` Trips and stops
      :link: use-the-card
      :link-type: ref

      See where each person or car went, how long they stayed and how far they traveled, for one day or up to 30.

   .. grid-item-card:: :octicon:`history` Years of history
      :link: keep-history
      :link-type: ref

      Keep days the recorder already deleted, and import your old Google Timeline or GPX tracks.

   .. grid-item-card:: :octicon:`zap` Automations
      :link: sensors-and-events
      :link-type: ref

      Turn a track into sensors, events, a script action and answers from Assist.

.. _before-you-start:

Before you start
----------------

You need:

- Home Assistant **2026.10.4** or later, and an administrator account. Only administrators can see location history
  in the card.
- `HACS <https://www.hacs.xyz/>`_, the Home Assistant Community Store, to download Route Timeline.
- A `person <https://www.home-assistant.io/integrations/person/>`_ or a GPS
  `device tracker <https://www.home-assistant.io/integrations/device_tracker/>`_ that reports positions, such as a
  phone running the `Home Assistant Companion app <https://companion.home-assistant.io/docs/core/location/>`_.

Optional extras, each covered below:

- an **activity sensor** for that tracker, such as the Companion app's detected activity, to name trips
  (:ref:`how activities work <activities>`);
- a **place sensor**, such as one from the `Places <https://github.com/custom-components/places>`_ integration, to name
  stops (:ref:`how place names work <place-names>`);
- the `Immich integration <https://www.home-assistant.io/integrations/immich>`_ for :ref:`photos <immich-photos>`, and
  an electric car for :ref:`battery and charging <car-battery>`.

The setup form and the card use your Home Assistant profile language.

.. _install:

Step 1: Install with HACS
-------------------------

.. button-link:: https://my.home-assistant.io/redirect/hacs_repository/?owner=gaborbernat&repository=ha-route-timeline&category=integration
   :color: primary
   :shadow:

   :octicon:`download` Open Route Timeline in HACS

.. rst-class:: steps

#. Select the button above, or search HACS for **Route Timeline**.
#. Select **Download**, then restart Home Assistant when prompted.

One download installs both the integration and the dashboard card.

.. dropdown:: Route Timeline is not listed in HACS
   :icon: question

   Add it as a `custom repository <https://www.hacs.xyz/docs/faq/custom_repositories/>`_: open **HACS → ⋮ → Custom
   repositories**, enter ``https://github.com/gaborbernat/ha-route-timeline`` and choose **Integration**.

.. _add-integration:

Step 2: Choose who to follow
----------------------------

.. button-link:: https://my.home-assistant.io/redirect/config_flow_start/?domain=route_timeline
   :color: primary
   :shadow:

   :octicon:`plus` Add Route Timeline to Home Assistant

.. rst-class:: steps

#. Select the button above, or open **Settings → Devices & services → Add integration** and search for **Route
   Timeline**.
#. Under **Tracks**, select **Add** for each person or tracker. For example, choose a phone's GPS tracker, its motion
   sensor for **Activity** and a sensor that records the nearest shop for **Place**.
#. Keep the default settings. You can change them later under **Reconfigure**.

.. tab:: Choose tracks

   .. image:: _static/setup/track-light.png
      :class: only_light
      :width: 420px
      :alt: Add a track with optional activity and place sensors

   .. image:: _static/setup/track-dark.png
      :class: only_dark
      :width: 420px
      :alt: Add a track with optional activity and place sensors

.. tab:: Default settings

   .. image:: _static/setup/settings-light.png
      :class: only_light
      :width: 420px
      :alt: Choose tracks form with the default stop and GPS settings

   .. image:: _static/setup/settings-dark.png
      :class: only_dark
      :width: 420px
      :alt: Choose tracks form with the default stop and GPS settings

Each track then appears as an entry under the integration.

.. dropdown:: Add, change or remove a track later
   :icon: pencil

   Use **Add track** on the integration page to follow another person or tracker, the track's edit button to change its
   activity or place sensor, and its menu to delete it. To follow a different tracker, add a track for it and delete
   the old one.

   The track's **Track rules (optional)** section overrides **Stay radius** and **Minimum stay** for that tracker
   alone, for example a tighter radius for a car that parks precisely, or a longer minimum for a phone that reports
   rarely. Empty fields use the integration's settings.

   **Activity without a sensor** names every trip of a tracker that reports no activity. Set a car to **Driving** and
   its trips show as drives at any speed, even in a traffic jam.

.. _add-card:

Step 3: Add the card
--------------------

.. rst-class:: steps

#. Refresh the browser.
#. `Edit a dashboard <https://www.home-assistant.io/dashboards/dashboards/>`_, choose **Add card → Route Timeline**
   and save.

The integration registers the card for you, and the picker shows a live preview. Picking a tracker the integration
records under **By entity** suggests the card for just that tracker. Until a card has shown your trackers in this
browser, people and GPS device trackers get the suggestion. In a
`sections view <https://www.home-assistant.io/dashboards/sections/>`_ the card spans the full width of its section.

.. tip::

   Leave the card's track list empty to show every configured track. Pick a subset to give each dashboard its own
   view. Filtering a card does not change who can access the configured history.

The sections below explain what the card shows and how to change it.

.. _use-the-card:

Use the card
------------

The card opens on today in the Home Assistant time zone. Select a trip or stop in the timeline, or tap it on the map,
to zoom in. Select it again or press **Fit map** to see the full route.

Pick the days
~~~~~~~~~~~~~

Use the arrows, or swipe the timeline sideways on a touch screen, to move one day at a time. A swipe that starts at
the screen edge is left to the phone's back gesture.

The date button opens a month calendar. Days with movement carry a dot and the distance of the tracker that moved
most, so a quiet day is easy to skip. You cannot select a future date, or a day before the earliest one the recorder
or the archive holds. Under the month where your history starts, the calendar shows **Import older history…**, which
opens the integration page to :ref:`import <import-history>` what came before.

The calendar's footer offers **Last 7 days**, **Last 30 days** and **Custom range**. The card can show up to 30 days.
To open on a range every time, set **Calendar days** in the card editor; for example **7** opens on the past week,
including today.

.. dropdown:: Ranges, keyboard keys and past dates in detail
   :icon: calendar

   The calendar starts the week on the first weekday set in your Home Assistant profile. In the calendar, the arrow
   keys move a day or a week, **Page Up** and **Page Down** a month, and with **Shift** a year.

   **Last 7 days** and **Last 30 days** end today. **Custom range** shows a **Start date** and an **End date** inside
   the calendar and keeps the days already shown; from one day it adds the day before, or the day after on the first
   day of history. In range mode the button shows the first and last day, and the calendar marks the days in between.
   Pick the **End date** first, then the **Start date**. For example, choose March 1 and February 27 in a leap year to
   see four days, including February 29. The arrows move to the previous or next span of the same length, stopping at
   today and at the earliest day with history. Pick a day in the calendar to go back to one day.

   Changing dates on the card leaves the **Calendar days** setting intact. A card showing today follows the Home
   Assistant clock into the next day. If you picked a past date, it stays selected.

   Days older than the `recorder <https://www.home-assistant.io/integrations/recorder/>`_ keeps come from the
   :ref:`archive <keep-history>`. A day the recorder still holds but never recorded a tracker for stays empty, so check
   the recorder's exclusion settings if a tracker is missing.

Follow trackers and trips
~~~~~~~~~~~~~~~~~~~~~~~~~

A tracker picked from the chips above the timeline stays picked when you change dates, until a day without it. Enable
**Group by Person or tracker** to give each tracker a separate timeline within each day. On wide screens the grouped
view uses shorter rows and shows the tracker name once per group.

When the range includes today, the initials on the map mark current positions. Turn on **Hide · Location** to show
recorded positions alone.

Use the map button to read the timeline on its own. The chevron beside it folds the timeline to give the map more
room. A dashed route has too few recorded positions to follow the roads.

.. dropdown:: Overlapping routes and visit counts
   :icon: info

   Where routes overlap, a tap picks the one closest to your finger, and tapping the same spot again steps to the next
   one. A tap also unfolds the timeline and opens the day it belongs to.

   A selected stop shows which visit to that place in the range it was, such as **Visit 2 of 3**, with the average
   stay and the previous visit, or that it was the only one.

Read the summary
~~~~~~~~~~~~~~~~

**Summary** above the timeline opens the totals for the shown range, per tracker: distance, trips, time at home and
away, stops, and the three named places stopped at most. Select a place to select its last visit. Set **Summary** in
the card editor's **List** section to start it open or to hide it.

.. dropdown:: Everything the summary counts
   :icon: graph

   Besides distance, trips, time at home and away and stops, the summary shows time without data when the tracker
   stopped reporting, and distance and time per activity when there is more than one. Each of the three top places
   lists its visits, total and average stay, and the last visit. A stay across midnight counts once.

   With several trackers in one list, each tracker's distance shows on its own, since a person and the car they ride
   in record the same drive; a narrow card shows only the farthest, as the calendar does. One day shows these
   distances in the **Summary** row; a range gives each day a header with its date, its stop count and distances,
   which stays in view while its rows scroll. With one tracker shown, rows leave out the tracker's name.

Map layers and export
~~~~~~~~~~~~~~~~~~~~~

The ⋮ menu holds the map layers. The browser remembers these choices for each card.

- **Heatmap** shades where the trackers spent their time in the range. Each position weighs as much as the time it
  stands for, softened so a long stay at home does not hide the rest.
- **GPS points** marks every recorded position of a trip with a circle as wide as its reported accuracy. Select a trip
  to show its points alone.
- **Satellite** appears once the card has a :ref:`satellite tile URL <satellite-imagery>`.

Below the layers, **Export** downloads what the timeline shows as `GPX <https://www.topografix.com/gpx.asp>`_ or
`GeoJSON <https://geojson.org/>`_: the day, the whole range, or a selected trip alone. The file is built in the
browser; nothing leaves Home Assistant.

.. dropdown:: What the exported file contains
   :icon: file

   Each trip keeps the time of every recorded position. Each stop becomes a waypoint with the name the timeline shows,
   its tracker as the description, and its arrival time; a stay across midnight stays one waypoint.

Your own view of a shared card
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

**Settings…** at the bottom of the ⋮ menu opens the card's settings for you alone. Switch off the parts you don't
use, or hide a tracker. The browser keeps your choices for each card on this device. **Reset to dashboard defaults**
drops them.

.. dropdown:: What each viewer can switch off
   :icon: gear

   The settings are grouped by where they show: under **List**, the **Summary**, visit info, car and riders, energy
   and battery, Immich photos and **Save as zone**; under **Map**, zones, the current location, the heatmap and GPS
   points; and **Export**.

   Under **Trackers**, hide one of the trackers the card shows: its chip, rows, routes and position leave the card,
   and the **Summary** and the calendar leave out its distances. A rider's trip still names the car it took, since
   the integration links them whatever the card shows. With every tracker hidden, the card says so and offers
   **Settings…** to bring one back.

   After **Reset to dashboard defaults**, a box set back to what the dashboard says follows the dashboard again.
   Changing the card's title or track list starts the choices over. You can hide only what the dashboard shows, never
   add to it, and hiding changes nothing for administrators-only actions such as saving a zone.

   In the card editor, the **List** and **Map** sections and **Export** set which of these parts every viewer starts
   with. Each starts as before, so existing cards look the same, and the track list sets which trackers the card can
   show.

Save a stop as a zone
~~~~~~~~~~~~~~~~~~~~~

A selected stop outside every `zone <https://www.home-assistant.io/integrations/zone/>`_ offers **Save as zone**. The
**Zone name** field starts with the name the row shows, a note gives the zone's radius, and **Save** creates a Home
Assistant zone there. Another note warns when a zone already has that name. Only administrators can create zones.

Days read after the save show the zone name for stops inside it. Rename or resize it later under **Settings → Areas,
labels & zones → Zones**.

.. dropdown:: Where the zone goes and how big it is
   :icon: location

   When the stop belongs to a place visited on at least two outings in the last 90 days, the zone sits at that place's
   center with a radius that covers every visit, at least the stay radius and at most 1000 m. Stops inside a zone
   don't count, a place that overlaps a zone is left out so it can't take that zone's stays, and people who arrive
   together make one outing. The first tap after a restart waits a few seconds while older days are read.

   Otherwise the zone uses the stop's own position and Home Assistant's default 100 m radius.

Rides in a tracked car
~~~~~~~~~~~~~~~~~~~~~~

When a person rides in a car that has its own tracker, the trip names the car, and selecting it also highlights the
car's route. A car is a tracker with vehicle sensors, or one whose **Activity without a sensor** is **Driving**.

A trip linked to a car shows as **Driving** with a car icon, whatever the phone reported, and so does a car's drive
with riders or energy use. With every tracker shown, a shared drive appears once, on the person's trip. **Show car**
picks the car's chip and selects its drive. Pick the car's chip to see its drives and stops; selecting a drive there
names who rode along.

.. dropdown:: How a ride is matched to a car
   :icon: git-compare

   A trip counts as a ride when, during the car's drives, three in four of the person's positions lie within 300 m of
   where the car was within 90 seconds. The first and last positions of the trip may lag the car by up to five
   minutes, since phones often notice a departure or arrival late. So another car, a bus or a cyclist a few minutes
   behind on the same road does not count, and a trip the phone names a run or a bike ride never does.

   A phone that reported at most once between the trip's own first and last positions must also end its trip within
   five minutes of the car's arrival, and with no such report must also start within five minutes of its departure.
   When two cars fit equally well, the trip links to neither.

   A phone often keeps one trip for a walk to the car and the drive. When the trip starts or ends more than five
   minutes from the car's own departure or arrival, the ride covers only the drive, widened by the time the car takes
   between two reports up to five minutes, and the rest of the trip becomes a separate trip. The activity sensor's
   readings over that part and its speed name it as they would any trip, since the phone's label for the whole trip
   often describes the ride, unless the tracker has an **Activity without a sensor**. The car's drives within one trip
   count together, so a phone that missed a stop still links.

.. dropdown:: What a shared drive shows
   :icon: people

   Selecting a shared drive names who else rode along and shows the car's energy use. The car's own drive and the
   stop where it parked afterwards stay out of the list and off the map. When the car logged a short stop that the
   phone did not, the person's trip carries both drives, and their energy use adds up. A stop where the car charged
   stays in the list. The person's trip also says how far the car drove and what the phone itself reported.

.. _immich-photos:

Photos from Immich
~~~~~~~~~~~~~~~~~~

If Home Assistant's `Immich integration <https://www.home-assistant.io/integrations/immich>`_ is set up, a camera badge
with a count marks the stops and trips where photos were taken. Select the row to see up to 20 thumbnails; tap one to
open it in `Immich <https://immich.app/>`_. Turn off **Immich photos** to hide them on one card.

Each Immich entry signs in with one user's API key and adds that user's own photos, so add an entry per person whose
photos you want. Photos a partner shares into the timeline come from that partner's entry, not from yours.

.. dropdown:: Which row a photo lands on
   :icon: image

   Each photo appears once, on the same row whichever tracker you pick. A geotagged photo goes to a stop within 1 km
   of it, or a trip whose route passes within 1 km, and a photo without a location to any stop or trip at that time.
   A person's row comes before a car's, then the row nearest to where the photo was taken, then the tracker listed
   first in the card. A photo that goes to a car's drive shows on the person's trip while that drive stays out of the
   list.

   Archived photos and the video half of a live photo stay out. Links open the Immich server address the entry uses.
   Set **Immich address for links** in the card editor to open another address, such as the one you use away from
   home.

.. _car-battery:

Car battery and charging
~~~~~~~~~~~~~~~~~~~~~~~~

Track an electric car to see what each drive cost. A lightning badge marks the stops where the car charged. Select a
drive to see the energy it used, its efficiency in Wh/km or Wh/mi, and the battery level before and after. Select a
charging stop to see the energy added, the charging time and the battery levels.

Tesla trackers from `Teslemetry <https://www.home-assistant.io/integrations/teslemetry/>`_,
`Tesla Fleet <https://www.home-assistant.io/integrations/tesla_fleet/>`_ and
`Tessie <https://www.home-assistant.io/integrations/tessie/>`_ find their battery, odometer and charging sensors on the
tracker's own device. Teslemetry creates its **Energy remaining** and **Odometer** sensors disabled, and Tesla Fleet
has no energy sensor and a disabled odometer: enable them on the car's device page to get a drive's energy and
efficiency.

.. dropdown:: Another car brand
   :icon: plug

   Open the track in **Settings → Devices & services → Route Timeline**, expand **Vehicle (optional)** and pick the
   sensors for energy remaining, battery level, odometer, charging state and energy added while charging. The
   charging state can be a binary sensor that turns on while charging, or a sensor reporting ``charging``,
   ``starting`` or ``charge_in_progress``. A sensor you pick there replaces the one found on a Tesla.

.. dropdown:: Why a drive shows no energy
   :icon: question

   A drive shows its energy only when the energy sensor reports during the drive or within a minute of parking. A
   sensor that only updates every half hour leaves short drives without a figure instead of showing zero. The
   efficiency uses the odometer on drives of 16 km (10 mi) or more, and the tracked distance on shorter ones, because
   a Tesla reports its odometer only about once a mile.

.. _customize-the-card:

Customize the card
------------------

Edit the dashboard and open the card's visual editor. Each card has its own settings, so you can show two days on a
phone and a month on a wall display. Start from one of these, then adjust in the editor:

.. tab:: Phone dashboard

   Start with the timeline folded and list only stops. The map still shows the route.

   .. code-block:: yaml

      type: custom:route-timeline-card
      collapsed: timeline
      hide_moving: true

.. tab:: Wall display

   A weekend view with the timeline in its own column beside a tall map.

   .. code-block:: yaml

      type: custom:route-timeline-card
      days: 2
      layout: horizontal
      map_height_px: 480
      timeline_width: 355

.. tab:: One person's week

   Open on the past seven days for one tracker, in its own color.

   .. code-block:: yaml

      type: custom:route-timeline-card
      days: 7
      entities:
        - entity: person.sam
          name: Sam
          color: "#007f83"

Every option, by editor section:

.. tab:: Appearance

   **Auto** puts the timeline over the map on wide screens. **Horizontal** gives it a separate column.
   **Vertical** stacks the map above the timeline. Narrow cards always stack.

   For a weekend view, set **Calendar days** to **2**, choose **Horizontal** and give the map **480 px** of
   height and the timeline **355 px** of width. A `panel view <https://www.home-assistant.io/dashboards/panel/>`_
   fills the available height. **Unit** follows Home Assistant unless you pick kilometers or miles.

   .. image:: _static/setup/appearance-light.png
      :class: only_light
      :width: 370px
      :alt: Appearance settings for a Weekend card with a horizontal layout

   .. image:: _static/setup/appearance-dark.png
      :class: only_dark
      :width: 370px
      :alt: Appearance settings for a Weekend card with a horizontal layout

.. tab:: Map

   Try a **6 px** line with **Direction** enabled to follow a route across intersections. **Default zoom** limits
   how far the map zooms in when it fits a route. **Auto fit** refits the map as new positions arrive, until you pan or
   zoom it yourself; your view then stays, also across a reconnect or a theme change, until you pick another day,
   tracker or route, change the card's settings, or press **Fit map**. Turn off **Auto fit** to never follow new
   positions.
   Enable both **Zones** and **Fit zones** to include distant zones in the overview.

   **Theme mode** follows Home Assistant by default. Choose **Dark** for light street labels on a dark base map.
   This setting leaves route colors and satellite images unchanged.

   .. image:: _static/setup/map-light.png
      :class: only_light
      :width: 370px
      :alt: Map settings with direction arrows, a distance scale, automatic fitting and visible zones

   .. image:: _static/setup/map-dark.png
      :class: only_dark
      :width: 370px
      :alt: Map settings with direction arrows, a distance scale, automatic fitting and visible zones

.. tab:: Phone

   Use **Collapse** to start with the timeline folded, or **Hide · Trip** to list only stops. The map still shows
   the route. The date heading includes the distance traveled while one tracker is shown; with several trackers the
   summary holds their distances.

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-phone-light-linux.png
      :class: only_light
      :width: 320px
      :alt: Stacked phone view of two fictional tracks with the timeline open

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-phone-dark-linux.png
      :class: only_dark
      :width: 320px
      :alt: Stacked phone view of two fictional tracks with the timeline open

.. tab:: Advanced options

   Set ``default_fit`` to ``current_location`` to center the map on today's trackers. The default, ``path``, fits
   the full route.

   The code editor also accepts an icon for each activity state, using any
   `Material Design Icons <https://pictogrammers.com/library/mdi/>`_ name. This example changes the icon for
   ``Sailing`` and hides the other segments when you select a trip or stop. Set ``timeline_use_entity_color``
   to ``false`` to use the dashboard's primary color for every timeline icon.

   .. code-block:: yaml

      type: custom:route-timeline-card
      days: 2
      reverse_timeline_order: true
      hide_unselected_on_map: true
      activity_icon_map:
        Sailing: mdi:sail-boat
      entities:
        - entity: person.demo
          name: Sam
          color: "#007f83"

The map is drawn with `MapLibre GL JS <https://maplibre.org/>`_ on the base map Home Assistant serves.

.. _satellite-imagery:

Satellite imagery
~~~~~~~~~~~~~~~~~

Set **Satellite tile URL** and **Satellite attribution** in the card editor to add a **Satellite** layer to the ⋮
menu. Use a URL template with ``{z}``, ``{x}`` and ``{y}``, and the attribution the provider asks for. For example,
`Esri World Imagery <https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9>`_:

.. code-block:: yaml

   satellite_tile_url: https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}
   satellite_attribution: Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community

The browser fetches these tiles straight from the provider, so check its terms of use and read
:ref:`location-privacy`.

.. _activities:

How trips get their activity
----------------------------

The activity sensor can report the `Companion app
<https://companion.home-assistant.io/docs/core/sensors/#activity-sensors>`_ states directly, in any case. Each trip
shows one activity: the one the sensor reported for longest between two stops. Time the sensor spent on ``Still``
counts too, so a short walk to the car does not name the drive.

- ``Driving``, ``Automotive`` (iOS) and ``in_vehicle`` (Android) show as **Driving**.
- ``Walking`` and ``on_foot`` show as **Walking**, ``Running`` as **Running**, and ``Cycling``, ``on_bicycle`` and
  ``Bike`` as **Bike**. The card shows these four in your language.
- Other states, such as ``Train`` or ``Sailing``, keep their name. Tracker names keep the text reported by their
  source too.

.. dropdown:: When the speed decides instead
   :icon: dashboard

   - ``Still``, ``Stationary``, ``tilting`` and ``Unknown`` name no activity. When they cover most of a trip, or the
     tracker has no activity sensor, the speed names it: **Driving** above 15 km/h on average or when a minute of it
     spanning at least three positions passes 25 km/h, **Walking** up to 7 km/h, and no activity in between.
   - A **Walking** trip shows as **Driving** when it is that fast by the same measure.
   - A **Driving** trip slower than 6 km/h shows as **Walking** if the sensor also reported walking, and with no
     activity otherwise.

``activity_icon_map`` keys may use either the mode name or any state the sensor reports for it, so ``Automotive:
mdi:car-sports`` still changes the icon of **Driving** trips.

.. _place-names:

How stops get their name
------------------------

`Zones <https://www.home-assistant.io/integrations/zone/>`_ take precedence over recorded place names. Outside a zone,
the stop takes its name from the track's place sensor.

A place sensor from the `Places <https://github.com/custom-components/places>`_ integration joins several fields into
one state, such as ``not_home, Ralphs, supermarket, 20060, Ventura Boulevard``. The card shows the name, ``Ralphs``,
skipping the tracker state and lowercase map categories followed by other fields. An address without a name shows as
house number and street, such as ``20060 Ventura Boulevard``.

Turn on **Send unzoned stops to Google Places** in the card editor to name the remaining stops with the
`Google Places integration <https://github.com/gaborbernat/ha-google-places>`_. The card says so when that integration
is not set up. See :ref:`location-privacy` before you turn it on.

.. _keep-history:

Keep history longer
-------------------

The recorder deletes positions after **Days to keep**, 10 days unless you changed it. Route Timeline saves each day
before that happens, so you can still pick last year's dates in the calendar. There is nothing to set up.

Open **Settings → Devices & services → Route Timeline → Configure → Archive limits** to change how much is kept. The
defaults keep five years and at most 200 MB of files. When the archive passes either limit, the oldest months go first.

.. dropdown:: When days are saved and which copy the card shows
   :icon: clock

   Every night at 03:17, before the recorder's purge, Route Timeline saves the stops and trips of yesterday, of the day
   the recorder deletes next, and of any older day whose positions changed since. After nights Home Assistant was off,
   it saves the days those nights missed once it starts again. While the recorder holds a whole day, the card computes
   it from the recorder. Once the recorder starts deleting a day, the card shows the saved copy.

   Each day is saved with the stop detection settings and the track's activity, place and vehicle sensors in effect at
   the time. Changing any of them later recalculates days the recorder still holds; a saved copy from older settings
   shows only where the recorder has nothing left, and such a day carries one line saying it was computed with older
   settings, under its header or, for one day, under the **Summary** row, and each of its stops and trips says so once
   selected. For an administrator the line links to the integration's page, where **Configure** changes them. Saved
   stops match the zones you have now, so a renamed, moved or new zone shows up in old days too.

.. dropdown:: Where the archive lives and how to delete it
   :icon: database

   The archive lives in Home Assistant's ``.storage`` folder, one file per month named
   ``route_timeline.archive.YYYY-MM``, so `Home Assistant backups <https://www.home-assistant.io/common-tasks/general/#backups>`_
   include it. Purging a tracker with ``recorder.purge_entities`` deletes its saved days up to the same date, removing
   a track deletes all of its saved days, even while the integration is disabled, and deleting the integration deletes
   the archive. None of these reach backups made before; turn on backup encryption in Home Assistant to protect the
   history they carry.

.. _import-history:

Import Google Timeline history
------------------------------

Bring older history over from Google Maps or from a GPS logger.

.. rst-class:: steps

#. Open **Settings → Devices & services → Route Timeline → Configure → Import history**.
#. Pick the person or tracker the history belongs to.
#. Upload one file.

.. tab:: Google Timeline on the phone

   Upload **Timeline.json**.

   - On Android, open the phone's **Settings → Location → Location services → Timeline → Export Timeline data**.
   - On an iPhone, open Google Maps, tap your profile picture, then **Settings → Personal content → Export Timeline
     data**.

   `Google's Timeline help <https://support.google.com/maps/answer/14169818>`_ has the current steps if the menus
   differ.

.. tab:: Google Takeout

   Upload **Records.json** or a monthly file from **Semantic Location History**, from an older
   `Google Takeout <https://takeout.google.com/>`_ export of Location History.

.. tab:: GPX

   Upload a ``.gpx`` track with timestamps, from a GPS logger, a bike computer or a fitness app.

The import runs the same stop detection as recorded history and saves the result into the archive. Imported days only
show where the recorder has nothing for that tracker. Importing the same dates again replaces the earlier import for
that tracker. The result counts the days imported and the entries skipped.

.. dropdown:: Which days an import replaces
   :icon: sync

   An archived day saved under other stop settings, other sensors or an older version notes that it was computed with
   older settings. An import never replaces a day the archive saved while the recorder held that whole day, so it
   cannot hide recorded positions; it does replace a day the recorder held only in part, such as the day you installed
   Home Assistant or a day it was down for the morning. For the same reason, the nightly save replaces an imported day
   only when the recorder held the whole day. Positions older than **Archive limits** keeps are left out.

.. dropdown:: Size limits and skipped entries
   :icon: alert

   An entry is skipped when it cannot be read, or, in a Google Timeline export, when the import already holds a
   million positions, about 270 MB of memory. Records.json mixes the positions of every device signed in to the
   account; the import keeps the device with the most positions and counts the others it left out. A visit longer
   than 31 days is cut at 31 days.

   Home Assistant accepts uploads of up to 100 MB; split a larger history by year, or use the monthly Semantic Location
   History files instead. A GPX file is read whole, which takes about twenty times its size in memory, so it is
   bounded by its size rather than by positions: a GPX file larger than 10 MB is refused with **File is larger than
   10 MB**; split a longer track.

   Google's visits carry no positions of their own, so the import places them at the visit's center, and Home and Work
   labels become the stop's place name.

.. _tune-stop-detection:

Tune stop detection
-------------------

Open **Settings → Devices & services → Route Timeline → Reconfigure**. Pick a day you remember and change one setting
at a time. Each example below starts from the defaults. These settings apply to every card.

.. list-table::
   :header-rows: 1
   :widths: 30 20 50
   :class: settings-table

   * - Setting
     - Default
     - Change it when
   * - :ref:`Stay radius <stay-radius>`
     - 75 m
     - a visit splits into several stops, or neighboring shops merge
   * - :ref:`Minimum stay <minimum-stay>`
     - 10 min
     - short stops are missing
   * - :ref:`Minimum stay by activity <minimum-stay-activity>`
     - none
     - a rest on a walk or ride splits the trip
   * - :ref:`Maximum GPS uncertainty <gps-uncertainty>`
     - 100 m
     - indoor positions wander onto nearby streets
   * - :ref:`Maximum speed <maximum-speed>`
     - 300 km/h
     - a single point jumps far away and back

.. _stay-radius:

Stay radius
~~~~~~~~~~~

If a visit to a large park splits into several stops, try **120 m**. A position 90 m from the current center falls
outside the default **75 m** radius but inside the larger one. Reduce the radius if the card combines visits to
neighboring shops.

.. image:: _static/setup/radius-light.png
   :class: only_light
   :width: 398px
   :alt: Stay radius set to 120 meters

.. image:: _static/setup/radius-dark.png
   :class: only_dark
   :width: 398px
   :alt: Stay radius set to 120 meters

.. _minimum-stay:

Minimum stay
~~~~~~~~~~~~

If a nine-minute coffee break is missing, lower the minimum from **10 min** to **8 min**. A stop from
09:00 to 09:09 now qualifies. A six-minute wait at a crossing still counts as part of the trip.

.. image:: _static/setup/minimum-light.png
   :class: only_light
   :width: 398px
   :alt: Minimum stay set to eight minutes

.. image:: _static/setup/minimum-dark.png
   :class: only_dark
   :width: 398px
   :alt: Minimum stay set to eight minutes

.. _minimum-stay-activity:

Minimum stay by activity
~~~~~~~~~~~~~~~~~~~~~~~~

To keep a 12-minute rest on a walk in the same trip, select **Add** under **Minimum stay by activity**.
Enter the exact activity sensor state, for example ``Walking``, and set **15 min**. Other activities keep the
**10 min** minimum.

.. image:: _static/setup/activity-light.png
   :class: only_light
   :width: 420px
   :alt: Activity rule with Walking and a 15-minute minimum stay

.. image:: _static/setup/activity-dark.png
   :class: only_dark
   :width: 420px
   :alt: Activity rule with Walking and a 15-minute minimum stay

The sensor must report ``Walking`` before the pause and again when movement resumes or within the next five minutes.
For example, if the first position outside the stop arrives at 10:20, a switch back to ``Walking`` at 10:23 counts.
A switch at 10:26 is too late. Without a later position, the general minimum applies.

.. _gps-uncertainty:

Maximum GPS uncertainty
~~~~~~~~~~~~~~~~~~~~~~~

If a phone reports positions on nearby streets while indoors, try **50 m**. The filter drops a reading with
80 m of reported uncertainty that the default **100 m** would accept. This value describes the accuracy reported by
the device. It doesn't measure the distance from the previous position.

.. image:: _static/setup/accuracy-light.png
   :class: only_light
   :width: 398px
   :alt: Maximum GPS uncertainty set to 50 meters

.. image:: _static/setup/accuracy-dark.png
   :class: only_dark
   :width: 398px
   :alt: Maximum GPS uncertainty set to 50 meters

.. _maximum-speed:

Maximum speed
~~~~~~~~~~~~~

If a route jumps 1 km away in 15 seconds and returns 15 seconds later, the outward leg implies 240 km/h.
Lower the limit from **300 km/h** to **180 km/h** to remove that isolated point. The filter checks that the next
position is reachable from the previous one. It can keep a fast train journey that continues in the same direction.

.. image:: _static/setup/speed-light.png
   :class: only_light
   :width: 398px
   :alt: Maximum speed set to 180 kilometers per hour

.. image:: _static/setup/speed-dark.png
   :class: only_dark
   :width: 398px
   :alt: Maximum speed set to 180 kilometers per hour

Gaps in the route
~~~~~~~~~~~~~~~~~

Set either GPS filter to **0** to disable it. Sparse updates can shift arrival and departure times.

A trip with 15 minutes or more between two positions, for example while the phone saved power, shows a dotted badge
and a dashed line on the map. Stops during that time may be missing.

.. dropdown:: Long silences, joined stops and manual purges
   :icon: unlink

   A gap of 12 hours or more starts a new track, and the map leaves that interval blank. A tracker that goes quiet for
   longer, such as a parked car or a phone left at home, keeps one stop for the whole time if it reports again from
   within the stop radius and its activity sensor reported no movement in between.

   GPS noise can split one stop into two with a short hop between them. Route Timeline joins them once, never
   chaining joins, when:

   - the hop lasts under a minute and the two stops are within three stop radii, or
   - the hop is shorter than the minimum stop time, the stops are within one stop radius, and the hop is a single
     stray position.

   A hop that the activity sensor reports for at least that activity's minimum time, such as a short bike ride, is
   never joined.

   After a manual recorder purge, the integration reads the affected period from the recorder on every request until
   you reload the integration. This prevents it from caching partial results while the recorder deletes batches.

.. _sensors-and-events:

Sensors and events
------------------

Route Timeline can turn a track into entities for automations and dashboards. Open the track on the integration page,
select its edit button, and turn on **Create sensors and events**. It is off for every track until you turn it on.

The track then gets a device with:

- **Distance today** and **Driving time today**, which reset at local midnight and keep long-term
  `statistics <https://developers.home-assistant.io/docs/core/entity/sensor/#long-term-statistics>`_. Driving time
  counts the trips the timeline labels as driving.
- **Stay started**, the time the current stay began, with its zone and place. It is empty while the track moves.
- **Last trip**, the time the last finished trip ended, with its start, distance and activity.
- **Movement**, an `event entity <https://www.home-assistant.io/integrations/event/>`_ that fires ``trip_ended`` and
  then ``stay_started`` when a new stop is detected.

A stop is detected once the tracker has stayed put for the minimum stay, so the event arrives that long after
arrival, and its ``start`` attribute holds the arrival time. Events that happened while Home Assistant was stopped
are not replayed. For example, this `automation <https://www.home-assistant.io/docs/automation/>`_ logs every arrival
at the office:

.. code-block:: yaml

   triggers:
     - trigger: state
       entity_id: event.person_sam_movement
   conditions:
     - condition: template
       value_template: >-
         {{ trigger.to_state.attributes.event_type == 'stay_started'
            and trigger.to_state.attributes.zone == 'Office' }}
   actions:
     - action: logbook.log
       data:
         name: Sam
         message: >-
           arrived at the office at {{ trigger.to_state.attributes.start }}

.. dropdown:: How the daily statistics fill in and reset
   :icon: graph

   The first time you turn the option on, Route Timeline rebuilds each day's total for the days the recorder still
   holds, so the history graph starts filled. The rebuilt days add nothing to the statistics card's change and sum
   views, which count from the moment you turned the option on.

   Turning the option off removes the entities but keeps their statistics, and the days while it is off stay empty.
   If it stays off longer than the recorder keeps its five-minute statistics, Home Assistant restarts the sum at zero
   when you turn it on again, and the change view shows one drop that hour. Delete the statistics under **Developer
   tools → Statistics** to remove them for good.

.. warning::

   Unlike the card, these entities are not limited to administrators. Every user can see them, and you can expose
   them to voice assistants. Turning the option off removes the device and its entities.

Scripts and Assist
------------------

Administrators can call **Route Timeline: Get timeline** (``route_timeline.get_timeline``) from a
`script <https://www.home-assistant.io/integrations/script/>`_ to read stays and trips without the card. It takes a
``start`` date, an optional ``end`` date up to 30 days later, and an optional list of tracks, and returns each day's
stays (zone, place, center, start, end) and trips (distance, activity, start, end). Paths are left out to keep the
response small. For example, to send yesterday's mileage:

.. code-block:: yaml

   sequence:
     - action: route_timeline.get_timeline
       data:
         start: "{{ (now() - timedelta(days=1)).date() }}"
         entity_id: person.sam
       response_variable: timeline
     - action: notify.mobile_app_sam
       data:
         message: >-
           {{ timeline.days[0].tracks['person.sam'] | selectattr('type', 'eq', 'trip')
              | map(attribute='distance_km') | sum | round(1) }} km yesterday

The action checks the user who started the script. Automations run without a user and may call it, but a script that a
non-administrator starts, for example from a dashboard button, fails with *Unauthorized*. The response is kept in the
script's trace, which only administrators can open but which backups include.

`Assist <https://www.home-assistant.io/voice_control/>`_ gets two tools, **location at** and **summary**, for tracks
whose person or tracker is exposed to Assist under **Settings → Voice assistants → Expose**, and for clients of the
`MCP server <https://www.home-assistant.io/integrations/mcp_server/>`_ integration. Ask “Where was Sam at 15:00
yesterday?” or “How far did Sam drive last week?” The summary gives distance and driving time per day and the ten
places with the most time, not every stay. The tools answer only when the person asking is a signed-in administrator,
so a voice satellite without a user gets a refusal. Answers hold zone and place names, not coordinates, and a cloud
conversation agent receives them.

.. _location-privacy:

Location privacy
----------------

Home Assistant processes recorded positions locally and serves the base map through its map tile proxy. Zones take
precedence over recorded place names. These options share location information:

.. list-table::
   :header-rows: 1
   :widths: 30 70
   :class: settings-table

   * - Option
     - What leaves Home Assistant or reaches other users
   * - **Send unzoned stops to Google Places**
     - Coordinates of stops outside zones go to the ``google_places/nearby`` service of the
       `Google Places integration <https://github.com/gaborbernat/ha-google-places>`_. Leave it off to use only zones
       and recorded names.
   * - **Satellite tile URL**
     - The browser requests imagery directly from the provider, which can infer the area in view from the requested
       tiles. Use a URL template with ``{z}``, ``{x}`` and ``{y}`` and include attribution.
   * - **Create sensors and events**
     - The track's daily totals, current stay, zone and place names reach every Home Assistant user. Coordinates stay
       out of these entities.
   * - **Expose** to Assist
     - Administrators can ask about the tracker's stays and trips. The conversation agent, which may run in the cloud,
       receives zone and place names and times.

Something not working? See :doc:`troubleshooting`.
