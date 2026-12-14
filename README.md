# Route Timeline

Route Timeline groups location updates from [Home Assistant](https://www.home-assistant.io/) into trips and stops. It
reads coordinates, activity and place names from the recorder. A second dashboard can reuse a day that another dashboard
has already opened.

## Integration

Copy `custom_components/route_timeline` into the `custom_components` directory under your Home Assistant configuration.
Configure at least one tracker in `configuration.yaml`. Each tracker needs latitude and longitude attributes. Both
sensors are optional.

```yaml
route_timeline:
  tracks:
    person.demo:
      activity: sensor.demo_motion
      places: sensor.demo_place
    device_tracker.demo_van: {}
```

Check the configuration and restart Home Assistant to load the integration. The websocket commands require administrator
access. Every administrator can read all configured tracks. Keep sensitive entities out of this list.

| Setting            | Default | Meaning                                                                 |
| ------------------ | ------- | ----------------------------------------------------------------------- |
| `radius_m`         | 75      | Maximum distance from the moving centre of a stop                       |
| `minimum_minutes`  | 10      | Shortest stay                                                           |
| `activity_minutes` | `{}`    | Override the minimum for a resumed activity, e.g. `{Bike: 12}`          |
| `accuracy_m`       | 100     | Reject fixes with larger reported uncertainty. Zero disables the check. |
| `speed_kmh`        | 300     | Ignore isolated jumps above this speed. Zero disables the check.        |

These settings go alongside `tracks`. The integration uses local calendar dates in the Home Assistant time zone. It
reads six hours on either side of midnight to classify stops and clips the result to the requested day. Sparse GPS
reports make arrival and departure estimates uncertain. A gap in reporting can look like a long stay.

## History and privacy

The integration keeps up to 62 computed days in memory. A state change invalidates affected dates. Restarting clears the
cache. After a manual recorder purge, clear the cache by restarting before relying on that deletion. The integration
does not send coordinates to a geocoder.

Subscribe to `route_timeline/subscribe` before requesting `route_timeline/day` with a `date` such as `2025-03-01`. Each
event names a date to reload. The response maps entity IDs to segments. Times are Unix seconds, distances are metres and
coordinates use longitude first.

## Dashboard card

Run `npm ci` and `npm run build` in `frontend`. Copy the contents of `dist`, including the `assets` directory, to
`www/route-timeline` under the Home Assistant configuration directory. Add
`/local/route-timeline/route-timeline-card.js` as a JavaScript module in the dashboard resources. The worker loads
relative to that file.

```yaml
type: custom:route-timeline-card
days: 3
reverse_timeline_order: true
show_zones: true
entities:
  - entity: person.demo
    name: Sam
    color: '#147d83'
  - entity: device_tracker.demo_van
    name: Van
    color: '#ad4c25'
```

Omit `entities` to show every configured track. This list filters the display only. Select a day to see up to 30
calendar days ending on that date. Select a row to fit the map to a trip or stop. A missing map leaves the timeline
available.

![Two synthetic tracks on a local test map](frontend/e2e/card.spec.ts-snapshots/timeline-wide-linux.png)

The map uses the Home Assistant map tile proxy. To add satellite imagery, supply `satellite_tile_url` with `{z}`, `{x}`
and `{y}` placeholders and set `satellite_attribution` as required by the provider. When enabled, the provider receives
tile requests for the visible area.

Zone names take priority. For other stops the card uses the place sensor. If you set `google_places: true`, the card
first sends the centre of each displayed unzoned stop to the optional `google_places/nearby` integration for lookup.
That service can send coordinates to Google and incur charges. Leave the option off to keep place naming local.

## Development

Use `tox run -e dev` to create the development environment and `tox` to run the tests, type checker and linters. Tests
use synthetic data. Keep location histories, credentials and local configurations outside this repository.

In `frontend`, run `npm run lint`, `npm test` and `npm run build`. Install Chromium with
`npx playwright install chromium --only-shell` and run `npm run e2e` against the built files. Browser tests serve a
generated street grid and intercept all tile requests.
