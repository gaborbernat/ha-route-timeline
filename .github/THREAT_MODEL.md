# Threat model

This model says what Route Timeline trusts, where untrusted input enters, and which guarantees hold at each boundary, so
a report can be classified as a vulnerability or a bug. [SECURITY.md](SECURITY.md) covers reporting; if the two
disagree, SECURITY.md wins and we fix this file.

## How Route Timeline works

The integration runs inside Home Assistant. It reads the recorder's position history for the trackers an administrator
configured, groups it into trips and stops, adds a car's battery and charging readings to its trips and stops, keeps the
results of the last 62 days in memory, and answers admin-only websocket commands: `route_timeline/subscribe`,
`route_timeline/day`, `route_timeline/days`, `route_timeline/summary`, which returns only distance and counts per day,
`route_timeline/bounds`, and `route_timeline/places`, which returns places visited on at least two outings in the last
90 days, computed in memory from the same days. The card's **Save as zone** calls Home Assistant's own `zone/create`.
Every night it saves finished days into an archive in Home Assistant's `.storage` folder, so they outlive the recorder's
retention; an administrator can also import a Google Timeline export or a GPX file into that archive. The dashboard card
runs in the browser of a signed-in user, calls those commands, and draws the result on a map. Base map tiles come
through Home Assistant's tile proxy. Two options, both off by default, reach further: **Google Places** names stops
outside zones through an existing `google_places/nearby` service, and **Satellite tile URL** makes the browser fetch
imagery straight from a provider. When Home Assistant's Immich integration is set up, the admin-only
`route_timeline/photos` command asks each Immich server for the photos taken in the shown days and returns thumbnail
paths signed for Home Assistant's Immich view; a card option turns this off. A per-track option, also off by default,
**Create sensors and events**, publishes that track's daily totals, current stay, last trip and trip and stay events as
Home Assistant entities, which every user, automation and exposed voice assistant can read. Administrators can also read
stays and trips through the `route_timeline.get_timeline` action and, for trackers exposed to Assist, through two
read-only Assist tools whose answers go to the configured conversation agent and to clients of Home Assistant's MCP
server.

```mermaid
flowchart LR
    admin["HA administrator,<br/>integration options<br/>(trusted)"] --> ha["Home Assistant<br/>+ Route Timeline"]
    rec[("Recorder history<br/>(trusted store)")] --> ha
    trackers[("Tracker, zone and<br/>place text")] -->|"untrusted text"| ha
    imports[("Imported Timeline<br/>or GPX file")] -->|"untrusted file"| ha
    ha <--> archive[("Archive in .storage<br/>(trusted store)")]
    ha <-->|"websocket, admin only"| card["Dashboard card<br/>in the browser"]
    ha -->|"per-track opt-in"| states["Sensor and event<br/>entities"]
    ha -->|"admin, exposed trackers"| agent["Conversation agent<br/>or MCP client<br/>(may be cloud)"]
    places[("google_places/nearby")] -->|"untrusted names"| card
    tiles[("Satellite tile provider")] -->|"untrusted images"| card
    immich[("Immich server")] -->|"untrusted photo metadata"| ha
    classDef trusted fill:#cfe4ff,stroke:#1f6feb,color:#0b1f3a;
    classDef boundary fill:#ffe3a3,stroke:#d29200,color:#3a2c00;
    class admin,rec,ha,archive trusted;
    class trackers,imports,places,tiles,immich,card,states,agent boundary;
```

## Compared with similar tools

We drew the boundary where comparable Home Assistant projects draw theirs. The shared rule, stated by the
[Node.js threat model](https://github.com/nodejs/node/blob/main/SECURITY.md#the-nodejs-threat-model), is that a report
which first needs a trusted element compromised is out of scope; the first triage question, as
[DOMPurify](https://github.com/cure53/DOMPurify/blob/main/SECURITY.md#what-we-consider-a-vulnerability) puts it, is what
the attacker controls.

| Project                                                   | Language | Where it draws the line                                                                                                                                    |
| --------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Home Assistant](https://www.home-assistant.io/security/) | Python   | Every logged-in user is trusted and user privileges are not enforced; attacks that need host access or a malicious third-party integration do not qualify. |

## Trusted

An attacker who controls any of these already has what Route Timeline could give them:

- Every user logged in to Home Assistant, as Home Assistant itself assumes. The administrator check on the websocket
  commands is defense in depth, not a security boundary.
- The Home Assistant host, its configuration, its recorder database and the archive in its `.storage` folder.
- The integration's options: the tracked entities, colors and the two optional external services.
- HACS and the GitHub release it installs from, as long as the release chain below holds.

## Untrusted inputs

| Input                                       | Comes from                                       | What Route Timeline guarantees                                                                  |
| ------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Websocket requests                          | Any client that reaches Home Assistant           | Home Assistant authenticates the connection; dates are validated before any history is read.    |
| Tracker attributes, zone names, place names | Devices, integrations and users that name things | The card renders them as text through Lit templates; no HTML is built from them.                |
| Vehicle sensor states                       | The car's integration, such as Teslemetry        | Read only as numbers in known units; anything else is dropped, never shown as text.             |
| Immich search results                       | The Immich servers the Immich integration uses   | Only ids, times and positions are kept; thumbnails load as images through Home Assistant.       |
| Card `immich_url`                           | Dashboard configuration                          | Used as a link only when it parses as an `http` or `https` address.                             |
| Google Places results                       | Google, through the `google_places` integration  | Rendered as text; requested only while the option is on, and only for stops outside zones.      |
| Satellite tiles                             | The provider in the configured URL               | Loaded as images only; requested only while a URL is configured.                                |
| Imported Timeline or GPX files              | Whatever file an administrator uploads           | Parsed as data only and streamed; unreadable entries are skipped, never shown as an error page. |

## Threats and controls

| STRIDE                 | Threat                                                                    | Control                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Spoofing               | An unauthenticated client calls `route_timeline/day`.                     | Commands register on Home Assistant's authenticated websocket only.                                                       |
| Tampering              | A zone named `<img onerror=…>` runs script in the card.                   | Lit escapes interpolated text; the card never assigns `innerHTML`.                                                        |
| Elevation of privilege | A non-administrator creates a zone from the card.                         | The card calls core `zone/create`, which requires an administrator.                                                       |
| Information disclosure | A cached day is served without authentication.                            | The cache is read only from inside the authenticated command handlers.                                                    |
| Information disclosure | Stop coordinates leave the house while Google Places is off.              | The card creates no Places lookup unless the option is on.                                                                |
| Tampering              | A zone or place name carries instructions for the conversation agent.     | Tools collapse whitespace and control characters, cut names to 64 characters, and only read.                              |
| Information disclosure | A non-admin user lists another person's photos through the card.          | `route_timeline/photos` is admin only, like the history commands.                                                         |
| Information disclosure | A copied thumbnail link keeps working.                                    | Each signed path opens one thumbnail for one day, while the requesting login stays valid.                                 |
| Information disclosure | A non-administrator reads history through the action or an Assist tool.   | The action is an admin service; tools check the caller is an administrator.                                               |
| Information disclosure | Assist answers about a tracker the user did not expose.                   | Tools are offered only for trackers exposed to Assist.                                                                    |
| Information disclosure | A non-administrator reads a track's movements from its entities.          | Entities exist only for tracks an administrator opted in; no coordinates.                                                 |
| Information disclosure | Diagnostics attached to a public issue show where someone was.            | Diagnostics leave out coordinates, zone names, addresses and places; a tracker's state shows only home, not_home or zone. |
| Denial of service      | A request for year 1 or year 9999 makes the recorder scan without bounds. | Dates are bounded by the schema; the card reads one day per request, the action and the tools at most 31.                 |
| Information disclosure | A Home Assistant backup carries years of location history.                | Retention and size limits; purging a tracker or removing its track deletes its archive.                                   |
| Tampering              | A non-admin user calls `recorder.purge_entities` to wipe archived days.   | The archive acts on a purge call only when an admin or an automation made it.                                             |
| Denial of service      | A huge import exhausts memory or disk.                                    | Uploads cap at 100 MB; GPX is read whole up to 10 MB; JSON streams up to a million positions; size limit prunes.          |

## Release chain

Releases run on the shared [tox-dev/github-workflows](https://github.com/tox-dev/github-workflows) pipeline. A release
App, not a person, pushes the release commit and tag; the build installs its tools from a hash-checked `pylock.toml`
resolved with a seven-day upload cooldown by default, and the frontend installs from `package-lock.json` with `npm ci`.
The HACS archive carries a CycloneDX SBOM, the release attaches SBOMs for the integration and the card, build provenance
and SBOM attestations are published for the archive, and the GitHub Release is immutable. Every workflow pins
third-party actions to a commit SHA.

## Vulnerability or bug

| Report                                                                      | Verdict             | Why                                                      |
| --------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------- |
| An unauthenticated client reads trips through the websocket or a static URL | Vulnerability       | An untrusted caller crossed the authentication boundary. |
| A non-administrator user reads trips through the websocket                  | Bug                 | Home Assistant trusts every logged-in user.              |
| A device name with markup runs script in an administrator's browser         | Vulnerability       | Untrusted text escaped the text context.                 |
| An administrator sees every tracker's history                               | Not a vulnerability | Administrators can already read the recorder.            |
| A user reads stays and trips from a track's sensor or event entities        | Not a vulnerability | An administrator opted that track in to entities.        |
| A track's entities exist although its option is off                         | Bug                 | The opt-in failed; the data is still inside the house.   |
| A stop is drawn in the wrong place                                          | Bug                 | Accuracy problem, no boundary.                           |

## Severity

- **High:** location history readable without logging in to Home Assistant, or script execution from untrusted text.
- **Medium:** coordinates sent to a third party the user did not enable, or a release archive that differs from the
  tagged source.
- **Low:** a crash or an endless spinner on malformed history instead of a clean error.

## Accepted risks

- A satellite tile provider learns the area in view; the setting is off by default and documented.
- Google, through the `google_places` integration, learns the coordinates of stops outside zones while that option is
  on.
- The conversation agent or MCP client, possibly a cloud service, learns zone and place names and times when an
  administrator asks Assist about a tracker exposed to it. A name written to steer the agent still reaches it as text;
  the tools only read, so the most it can do is mislead the answer.
- Responses of the action land in script and automation traces. Only administrators can open traces, but backups include
  them.
- Every user, and any voice assistant the entities are exposed to, learns the zone and place names, stay times and daily
  distances of a track whose **Create sensors and events** option is on. The option is off by default, and the entities
  carry no coordinates. Their daily distance and driving time statistics stay after the option is turned off, until an
  administrator deletes them.
- The archive keeps location history after the recorder's retention deletes it; it is removed with the integration, by
  its retention and size limits, by `recorder.purge_entities` for that tracker, or by removing the track. None of these
  reach backups made before, which keep the archive as it was; Home Assistant's backup encryption protects them.
- Home Assistant has no event for a finished service call, so an admin's purge that the recorder later fails still
  deletes the tracker's archived days.

## Keeping this current

Revisit this model when Route Timeline gains a new websocket command, a new external service, a new place it stores
data, or a new way to render text, and whenever an advisory is published.
