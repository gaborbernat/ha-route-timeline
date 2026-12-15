Changelog
=========

.. towncrier release notes start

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
