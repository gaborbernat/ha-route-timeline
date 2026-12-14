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

## Development

Use `tox run -e dev` to create the development environment and `tox` to run the tests, type checker and linters. Tests
use synthetic data. Keep location histories, credentials and local configurations outside this repository.
