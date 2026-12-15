# <img src="docs/_static/brand/icon.svg" width="28" alt=""> Route Timeline

[![GitHub release](https://img.shields.io/github/v/release/gaborbernat/ha-route-timeline?style=flat-square)](https://github.com/gaborbernat/ha-route-timeline/releases)
[![HACS custom repository](https://img.shields.io/badge/HACS-custom-41BDF5.svg?style=flat-square)](https://my.home-assistant.io/redirect/hacs_repository/?owner=gaborbernat&repository=ha-route-timeline&category=integration)
[![check](https://github.com/gaborbernat/ha-route-timeline/actions/workflows/check.yaml/badge.svg)](https://github.com/gaborbernat/ha-route-timeline/actions/workflows/check.yaml)
[![Documentation Status](https://readthedocs.org/projects/ha-route-timeline/badge/?version=latest)](https://ha-route-timeline.readthedocs.io/en/latest/?badge=latest)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/gaborbernat/ha-route-timeline/badge)](https://scorecard.dev/viewer/?uri=github.com/gaborbernat/ha-route-timeline)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18206/badge)](https://www.bestpractices.dev/projects/18206)

See where a trip started, how far you traveled and how long you stopped. Route Timeline turns the GPS history in
[Home Assistant](https://www.home-assistant.io/) into a map and a daily list of trips and stops. Select a trip to zoom
in or compare several trackers over up to 30 days.

<picture>
  <source media="(prefers-color-scheme: dark)"
          srcset="frontend/e2e/card.spec.ts-snapshots/timeline-wide-dark-linux.png">
  <img alt="Two synthetic tracks with a stop at a museum"
       src="frontend/e2e/card.spec.ts-snapshots/timeline-wide-light-linux.png">
</picture>

The first release is in development. One [HACS](https://www.hacs.xyz/) download will include the integration and the
dashboard card.

[Setup and privacy](docs/setup.rst) · [Documentation](https://ha-route-timeline.readthedocs.io/en/latest/) ·
[Contributing](CONTRIBUTING.md)
