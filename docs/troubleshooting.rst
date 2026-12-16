Troubleshooting
===============

Route Timeline only reads what Home Assistant already recorded. Most problems trace back to how often a tracker
reports, what the recorder keeps, or which text a sensor publishes.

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

The recorder deletes history after **Days to keep**, 10 days by default. Days older than that show nothing. Raise
``purge_keep_days`` in the `recorder settings <https://www.home-assistant.io/integrations/recorder/>`_ to keep more,
and make sure the tracker and its sensors are not excluded from the recorder.

A stop is missing or a walk shows no stops
------------------------------------------

A stop needs enough positions inside the stay radius for the minimum stay. A phone that reports every few minutes can
pass through a short stop without a single position inside it. Two hours of walking with five positions draws a
straight line between them.

- On an iPhone, set the companion app's location permission to **Always** with **Precise Location** on, and keep
  **Background App Refresh** on. iOS still decides when to send updates, so expect fewer positions than on Android.
- On Android, turn on **High accuracy mode** in the companion app's location sensors, optionally only near home or
  on a chosen Wi-Fi network to save battery.
- Lower the **Minimum stay** when short stops matter more than an occasional false stop. See
  :ref:`Tune stop detection <tune-stop-detection>`.

A long stay is cut short or a day starts late
---------------------------------------------

When a tracker sends nothing for 12 hours, the track ends at its last position and starts again with the next one. A
phone that sits at home with location turned off, or a car that sleeps for a day, produces this gap. The time between
the two positions shows as missing instead of as a stay.

A stop shows odd text such as ``not_home, Ralphs, supermarket``
-------------------------------------------------------------------

The stop label is the state of the place sensor you configured for the track. Some place integrations build that state
from several fields. In the `Places <https://github.com/custom-components/places>`_ integration, set **Display Options**
to the fields you want, for example ``name`` or ``name, street``, and the next recorded state uses them. Zones always
take precedence, so a stop inside a zone shows the zone name.

Google Places names don't appear
--------------------------------

The **Google Places** card option calls the ``google_places/nearby`` service from the
`Google Places integration <https://github.com/gaborbernat/ha-google-places>`_. Install and configure that integration
first, with an API key that has the Places API enabled. Without it the card keeps the zone or place sensor name. Only
stops outside zones are looked up.

A trip shows the wrong activity
-------------------------------

The activity comes from the activity sensor you configured. A trip faster than 15 km/h while the sensor reports a slow
state, such as ``Walking`` or ``Still``, shows as ``Driving``. A tracker without an activity sensor, such as a car,
shows a generic trip.

Known limitations
-----------------

- Each card shows up to 30 days at a time.
- Stops and trips are recalculated from recorded positions. Changing a setting changes every day the recorder still
  holds.
- Home Assistant must have recorded the positions. Days before the tracker existed, or before the recorder kept it, stay
  empty.
- The card is meant for administrators, because it shows where people have been.

Report a problem
----------------

Open an `issue <https://github.com/gaborbernat/ha-route-timeline/issues>`_ with the Home Assistant version, the
Route Timeline version and a description of the day that looks wrong. Remove coordinates and addresses you don't want
to share.
