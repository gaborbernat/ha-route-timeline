Route Timeline
==============

Follow a person or GPS tracker on a Home Assistant map. Pick a day to see where they stopped, how long they stayed
and how far they traveled.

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

Select a stop to zoom in. The route colors match the timeline and tracker buttons.
:ref:`Tune stop detection <tune-stop-detection>` or :ref:`customize the card <customize-the-card>` for your dashboard.

.. grid:: 2
   :gutter: 3

   .. grid-item-card:: Set up Route Timeline
      :link: setup
      :link-type: doc

      Install the integration and card together, choose trackers and control data sharing.

   .. grid-item-card:: Fix common problems
      :link: troubleshooting
      :link-type: doc

      Find out why a stop is missing, a name looks odd or the card stays empty.

   .. grid-item-card:: Build and test
      :link: contributing
      :link-type: doc

      Run the Python and dashboard checks locally.

   .. grid-item-card:: Changelog
      :link: changelog
      :link-type: doc

      See what changed between releases.

.. toctree::
   :hidden:

   setup
   troubleshooting
   contributing
   changelog
   brand
