# Trust boundaries

Dashboard input and sensor values can contain arbitrary text. Render them as text. The server must enforce access before
returning any location data, including cached results.

The release archive runs inside Home Assistant. Build it from the tagged source and the locked frontend dependencies.
Pull request jobs must not have access to publishing credentials.
