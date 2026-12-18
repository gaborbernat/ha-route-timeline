Troubleshooting
===============

.. rst-class:: lead

Route Timeline only reads what Home Assistant already recorded. Most problems come from how often a tracker reports,
what the recorder keeps, or which text a sensor publishes.

First checks
------------

.. rst-class:: steps

#. Open **Settings → System →** `Repairs <https://www.home-assistant.io/integrations/repairs/>`_ and fix any Route
   Timeline issue.
#. Check you are signed in as an administrator. Only administrators see location history; see
   :ref:`cannot-subscribe`.
#. Refresh the browser so it loads the card from the installed version.

Route Timeline raises a repair issue when a track cannot work: its tracker, or a sensor it reads, no longer exists, is
disabled, or the recorder excludes it.

.. dropdown:: When repair issues appear and clear
   :icon: info

   The sensors checked are activity, place, and a car's energy, battery, odometer, charging and charge added. A Tesla
   tracker's car sensors are checked too, including the ones its integration ships disabled.

   Issues follow the entities while Home Assistant runs: an issue appears a few seconds after an entity goes away or
   gets disabled, and clears once you restore, enable or replace it. An issue you ignore stays ignored when the
   integration reloads; disabling or deleting the integration clears every issue.

The integration listens for new positions and recalculates the affected days, and an open card refreshes on its own.
Positions come from the recorder, so the timeline can only be as detailed as the history it keeps.

.. _cannot-subscribe:

The card stays empty or says it cannot subscribe
------------------------------------------------

A user without administrator rights sees *Cannot subscribe*. Give the user administrator rights under **Settings →
People**. If an administrator sees the message too, open **Settings → Devices & services** and check that Route
Timeline is loaded.

Older days are empty
--------------------

The `recorder <https://www.home-assistant.io/integrations/recorder/>`_ deletes history after **Days to keep**, 10 days
by default. Route Timeline :ref:`archives <keep-history>` each finished day at 03:17, before the recorder deletes it,
and catches up on nights Home Assistant was off when it starts again.

Days the recorder deleted before you installed this version or added the tracker stay empty.
:ref:`Import <import-history>` a Google Timeline export or a GPX file to fill them. Also make sure the tracker and its
sensors are not excluded from the recorder.

A stop is missing or a walk shows no stops
------------------------------------------

A stop needs enough positions inside the stay radius for the minimum stay. A phone that reports every few minutes can
pass through a short stop without a single position inside it. Two hours of walking with five positions draws a
straight line between them.

Make the phone report more often:

.. tab:: iPhone

   Set the Companion app's location permission to **Always** with **Precise Location** on, and keep **Background App
   Refresh** on. iOS still decides when to send updates, so expect fewer positions than on Android.

.. tab:: Android

   Turn on **High accuracy mode** in the Companion app's background location sensor. To save battery, limit it with
   **High accuracy mode only when connected to BT devices**, such as your car, or **High accuracy mode only when
   entering zone**.

The Companion app's `location docs <https://companion.home-assistant.io/docs/core/location>`_ cover both platforms.

If short stops matter more than an occasional false stop, lower the **Minimum stay**. See
:ref:`Tune stop detection <tune-stop-detection>`.

A long stay is cut short or a day starts late
---------------------------------------------

When a tracker sends nothing for 12 hours, the track ends at its last position and starts again with the next one,
and the time between them shows as missing. A phone with location turned off, or a car that sleeps for a day, causes
this gap.

The stay stays whole when the next position is within the stop radius of the last one and the activity sensor
reported no movement during the silence. Raise **Stay radius** if a parked tracker drifts further than that between
reports.

A stop shows the wrong part of the place name
---------------------------------------------

The stop label comes from the track's place sensor. When the state lists several fields, such as ``not_home, Ralphs,
supermarket, 20060, Ventura Boulevard``, the card keeps the first name and skips the tracker state and lowercase map
categories. Zones take precedence, so a stop inside a zone shows the zone name.

If the card picks the wrong field, set **Display Options** in the
`Places <https://github.com/custom-components/places>`_ integration to the fields you want, for example ``name`` or
``name, street``. The next recorded state uses them. See :ref:`place-names` for the full rules.

Google Places names don't appear
--------------------------------

The **Send unzoned stops to Google Places** card option calls the ``google_places/nearby`` WebSocket command of the
`Google Places integration <https://github.com/gaborbernat/ha-google-places>`_. Install and configure that integration
first, with an API key that has the
`Places API <https://developers.google.com/maps/documentation/places/web-service/overview>`_ enabled.

Without it the card keeps the zone or place sensor name and shows a one-line notice under the header until the
integration loads. Only stops outside zones are looked up. The card keeps names only while the page is open; the Google
Places integration caches each answer for 30 days.

A trip shows the wrong activity
-------------------------------

The activity the sensor reported longest during the trip names it. When it reported nothing useful, such as
``Still``, or the tracker has no activity sensor, the speed names the trip: ``Driving`` above 15 km/h on average or 25
km/h over a minute, ``Walking`` up to 7 km/h, and no activity in between. A ``Walking`` trip that fast also shows as
``Driving``. See :ref:`activities` for the full rules.

Known limitations
-----------------

- Each card shows up to 30 days at a time.
- Stops and trips are recalculated from recorded positions. Changing a setting changes every day the recorder still
  holds; archived and imported days keep the settings they were saved with.
- Days before the tracker existed, or before the recorder kept it, stay empty unless you import them.
- The card is meant for administrators, because it shows where people have been.

Report a problem
----------------

.. button-link:: https://github.com/gaborbernat/ha-route-timeline/issues
   :color: primary
   :shadow:

   :octicon:`issue-opened` Open an issue

Include the Home Assistant version, the Route Timeline version and a description of the day that looks wrong. Attach
the diagnostics from the integration's **⋮ → Download diagnostics**. They leave out coordinates, zone names and
addresses, so you can attach them to a public issue.

.. dropdown:: What the diagnostics contain
   :icon: file

   They hold the settings, the tracks, the recorder retention, today's totals, the vehicle sensors each tracker uses,
   the archive's last nightly run, purge cutoffs, month count and file sizes, and for each tracker and sensor its
   attribute names, GPS accuracy, source and update times.

   They leave out coordinates, zone names, addresses and today's places, and show a tracker's state only as ``home``,
   ``not_home`` or ``zone``.
