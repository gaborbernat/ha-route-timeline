Troubleshooting
===============

Route Timeline only reads what Home Assistant already recorded. Most problems trace back to how often a tracker
reports, what the recorder keeps, or which text a sensor publishes.

Check Repairs first
-------------------

Route Timeline raises an issue under **Settings → System → Repairs** when a track cannot work:

- the tracker of a track, or a sensor it reads (activity, place, or a car's energy, battery, odometer, charging or
  charge added), no longer exists, is disabled, or the recorder excludes it;
- the card asked for a day older than the recorder keeps, which the archive does not hold and which is not before the
  oldest recorded history, such as the first days of a month grid.

Track issues follow the entities while Home Assistant runs: an issue appears a few seconds after an entity goes away or
gets disabled, and clears once you restore, enable or replace it. The retention issue names the oldest day the card
asked for and stays until the recorder keeps that many days, the archive holds that day, or the history no longer
reaches it. An issue you ignore stays ignored when the integration
reloads; disabling or deleting the integration clears every issue. A Tesla tracker's car sensors are checked too,
including the ones its integration ships disabled.

How the data updates
--------------------

The integration listens for new positions and recalculates the affected days. An open card refreshes on its own, so
there is nothing to poll. Positions come from the recorder, so the timeline can only be as detailed as the history it
keeps.

The card stays empty or says it cannot subscribe
------------------------------------------------

Location history is visible to administrators only. A user without administrator rights sees *Cannot subscribe*.
Sign in as an administrator, or give the user administrator rights under **Settings → People**.

If an administrator sees the message too, open **Settings → Devices & services** and check that Route Timeline is
loaded. Then refresh the browser so it loads the card from the installed version.

Older days are empty
--------------------

The recorder deletes history after **Days to keep**, 10 days by default. Route Timeline archives each finished day at
03:17, before the recorder deletes it, and catches up on nights Home Assistant was off when it starts again. Days the
recorder deleted before you installed this version or added the tracker stay empty.
:ref:`Import <import-history>` a Google Timeline export or a GPX file to fill them. Also make sure the tracker and its
sensors are not excluded from the `recorder <https://www.home-assistant.io/integrations/recorder/>`_.

A stop is missing or a walk shows no stops
------------------------------------------

A stop needs enough positions inside the stay radius for the minimum stay. A phone that reports every few minutes can
pass through a short stop without a single position inside it. Two hours of walking with five positions draws a
straight line between them.

- On an iPhone, set the companion app's location permission to **Always** with **Precise Location** on, and keep
  **Background App Refresh** on. iOS still decides when to send updates, so expect fewer positions than on Android.
- On Android, turn on **High accuracy mode** in the companion app's background location sensor. To save battery, limit
  it with **High accuracy mode only when connected to BT devices**, such as your car, or **High accuracy mode only when
  entering zone**; see the companion app's `location docs <https://companion.home-assistant.io/docs/core/location>`_.
- Lower the **Minimum stay** when short stops matter more than an occasional false stop. See
  :ref:`Tune stop detection <tune-stop-detection>`.

A long stay is cut short or a day starts late
---------------------------------------------

When a tracker sends nothing for 12 hours, the track ends at its last position and starts again with the next one, and
the time between them shows as missing. A phone with location turned off or a car that sleeps for a day produces this
gap. The stay stays whole when the next position is within the stop radius of the last one and the activity sensor
reported no movement during the silence. Raise **Stay radius** if a parked tracker drifts further than that between
reports.

A stop shows the wrong part of the place name
---------------------------------------------

The stop label comes from the place sensor you configured for the track. When the state lists several fields, such as
``not_home, Ralphs, supermarket, 20060, Ventura Boulevard``, the card keeps the first name and skips the tracker state
and lowercase map categories. If it picks the wrong field, set **Display Options** in the
`Places <https://github.com/custom-components/places>`_ integration to the fields you want, for example ``name`` or
``name, street``, and the next recorded state uses them. Zones always
take precedence, so a stop inside a zone shows the zone name.

Google Places names don't appear
--------------------------------

The **Google Places** card option calls the ``google_places/nearby`` service from the
`Google Places integration <https://github.com/gaborbernat/ha-google-places>`_. Install and configure that integration
first, with an API key that has the Places API enabled. Without it the card keeps the zone or place sensor name and shows a
one-line notice under the header until the integration loads. Only stops outside zones are looked
up.

The card keeps names only while the page is open; the Google Places integration caches each answer for 30 days.

A trip shows the wrong activity
-------------------------------

The activity comes from the activity sensor you configured; the activity it reported longest during the trip names the
trip. When it reported nothing useful, such as ``Still``, or the tracker has no activity sensor, the speed names the
trip: ``Driving`` above 15 km/h on average or 25 km/h over a minute, ``Walking`` up to 7 km/h, and no activity in
between. A ``Walking`` trip that fast also shows as ``Driving``. See :doc:`setup` for the full rules.

Known limitations
-----------------

- Each card shows up to 30 days at a time.
- Stops and trips are recalculated from recorded positions. Changing a setting changes every day the recorder still
  holds; archived and imported days keep the settings they were saved with.
- Days before the tracker existed, or before the recorder kept it, stay empty unless you import them.
- The card is meant for administrators, because it shows where people have been.

Report a problem
----------------

Open an `issue <https://github.com/gaborbernat/ha-route-timeline/issues>`_ with the Home Assistant version, the
Route Timeline version and a description of the day that looks wrong. Attach the diagnostics from the integration's
**⋮ → Download diagnostics**: they hold the settings, the tracks, the recorder retention, today's totals, the vehicle
sensors each tracker uses, the archive's last nightly run, purge cutoffs, month count and file sizes, and for each
tracker and sensor its attribute names, GPS accuracy, source and update times. They leave out coordinates, zone names,
addresses and today's places, and show a tracker's state only as ``home``, ``not_home`` or ``zone``, so you can attach
them to a public issue.
