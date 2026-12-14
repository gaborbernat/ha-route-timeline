Set up Route Timeline
=====================

The first release is in development. These steps apply once a
`release <https://github.com/gaborbernat/ha-route-timeline/releases>`_ includes ``route_timeline.zip``.

Install once
------------

Use Home Assistant 2026.10.4 or later. You need an administrator account to view location history in the card.

#. Open `Route Timeline in HACS`_.
   If it isn't listed, open **HACS → ⋮ → Custom repositories**, enter
   ``https://github.com/gaborbernat/ha-route-timeline`` and choose **Integration**.
#. Download the release and restart Home Assistant when prompted.
#. `Add Route Timeline <https://my.home-assistant.io/redirect/config_flow_start/?domain=route_timeline>`_
   in **Settings → Devices & services**. Pick a person or a GPS device tracker. Add an activity or place sensor
   for that tracker if you record one.
#. Refresh the browser. Edit a dashboard, choose **Add card → Route Timeline** and save. The integration registers
   the card automatically.

The setup form and card use your Home Assistant profile language. Tracker names, places and activity values keep the
text reported by their source.

Choose a date range
-------------------

**Calendar days** counts back from the selected date in the Home Assistant time zone. For example, choose March 1
and set the range to 2 to see February 28 and March 1 in a non-leap year. The card can display up to 30 days.
`Recorder <https://www.home-assistant.io/integrations/recorder/>`_ must retain the data you want to see.
Check its retention and exclusion settings if older days are empty.

Leave the card's track list empty to show every configured track. Pick a subset to give each dashboard its own view.
Filtering a card does not change who can access the configured history.

Tune stop detection
-------------------

In **Settings → Devices & services → Route Timeline**, choose **Reconfigure**. The default minimum stay is 10 minutes
within a radius of 75 meters. If a walk includes frequent pauses, add an activity rule with the exact sensor state
and a longer minimum. Route Timeline checks whether the activity resumes within five minutes after a stop.

By default, the integration skips fixes with more than 100 meters of reported uncertainty and removes isolated jumps
above 300 km/h. Set either limit to zero to disable that filter. Sparse updates can shift arrival and departure times.
A gap of 12 hours or more starts a new track. The map leaves that interval blank.
After a manual recorder purge, the integration reads the affected period from the recorder on every request until
you reload the integration. This prevents it from caching partial results while the recorder deletes batches.

Location privacy
----------------

Home Assistant processes recorded positions locally and serves the base map through its map tile proxy.
Zones take precedence over recorded place names. Two optional settings can share location information.

- **Google Places** sends coordinates of stops outside zones to an existing ``google_places/nearby`` service.
  Leave it off to use only zones and recorded names.
- **Satellite tile URL** lets the browser request imagery directly from a provider. The provider can infer the
  area in view from the requested tiles. Use a URL template with ``{z}``, ``{x}`` and ``{y}`` and include attribution.

.. _Route Timeline in HACS: https://my.home-assistant.io/redirect/hacs_repository/
   ?owner=gaborbernat&repository=ha-route-timeline&category=integration
