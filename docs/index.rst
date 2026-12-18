Route Timeline
==============

.. rst-class:: lead

Follow a person or GPS tracker on a `Home Assistant <https://www.home-assistant.io/>`_ map. Pick a day to see where
they stopped, how long they stayed and how far they traveled.

.. button-ref:: setup
   :ref-type: doc
   :color: primary
   :shadow:

   :octicon:`rocket` Get started

.. tab:: All trips

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-wide-light-linux.png
      :class: only_light
      :alt: Two synthetic routes and a 40-minute stop at a museum

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-wide-dark-linux.png
      :class: only_dark
      :alt: Two synthetic routes and a 40-minute stop at a museum

.. tab:: Grouped by tracker

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-grouped-light-linux.png
      :class: only_light
      :alt: Separate timelines for two fictional trackers

   .. image:: ../frontend/e2e/card.spec.ts-snapshots/timeline-grouped-dark-linux.png
      :class: only_dark
      :alt: Separate timelines for two fictional trackers

Select a stop to zoom in. The route colors match the timeline and tracker buttons. One `HACS <https://www.hacs.xyz/>`_
download installs the integration and the dashboard card.

Set up
------

.. grid:: 1
   :gutter: 3
   :class-container: feature-grid

   .. grid-item-card:: :octicon:`device-mobile` Before you start
      :link: before-you-start
      :link-type: ref

      Home Assistant 2026.10.4 or later, an administrator account and a GPS tracker.

   .. grid-item-card:: :octicon:`download` Install
      :link: install
      :link-type: ref

      Download from HACS, choose who to follow and add the card.

   .. grid-item-card:: :octicon:`history` Import old history
      :link: import-history
      :link-type: ref

      Fill past days from Google Timeline or a GPX file.

Use and customize
-----------------

.. grid:: 1
   :gutter: 3
   :class-container: feature-grid

   .. grid-item-card:: :octicon:`location` Use the card
      :link: use-the-card
      :link-type: ref

      Pick days, read the summary, export a trip and save a stop as a zone.

   .. grid-item-card:: :octicon:`paintbrush` Customize the card
      :link: customize-the-card
      :link-type: ref

      Layouts for a phone or a wall display, map options and satellite imagery.

   .. grid-item-card:: :octicon:`zap` Automate
      :link: sensors-and-events
      :link-type: ref

      Sensors, events, a script action and Assist answers.

Reference
---------

.. grid:: 1
   :gutter: 3
   :class-container: feature-grid

   .. grid-item-card:: :octicon:`tools` Troubleshooting
      :link: troubleshooting
      :link-type: doc

      Why a stop is missing, a name looks odd or the card stays empty.

   .. grid-item-card:: :octicon:`sliders` Tune stop detection
      :link: tune-stop-detection
      :link-type: ref

      Stay radius, minimum stay and the GPS filters, with defaults.

   .. grid-item-card:: :octicon:`shield-lock` Location privacy
      :link: location-privacy
      :link-type: ref

      What each option shares and with whom.

Project
-------

.. grid:: 1
   :gutter: 3
   :class-container: feature-grid

   .. grid-item-card:: :octicon:`git-pull-request` Contributing
      :link: contributing
      :link-type: doc

      Run the Python and dashboard checks, and cut a release.

   .. grid-item-card:: :octicon:`list-unordered` Changelog
      :link: changelog
      :link-type: doc

      What changed in each release.

   .. grid-item-card:: :octicon:`image` Brand assets
      :link: brand
      :link-type: doc

      Icon, logos and colors.

.. toctree::
   :hidden:
   :caption: Guide

   setup
   troubleshooting

.. toctree::
   :hidden:
   :caption: Project

   changelog
   contributing
   brand
