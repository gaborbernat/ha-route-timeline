# Security policy

Route Timeline is a Home Assistant integration and dashboard card that turns recorded GPS history into trips and stops.
This policy says how to report a security problem and how we decide whether a report is one.

## Reporting a vulnerability

**Do not open a public issue for a security problem.** Use
[GitHub's private vulnerability reporting](https://github.com/gaborbernat/ha-route-timeline/security/advisories/new). If
that does not work for you, email [gaborjbernat@gmail.com](mailto:gaborjbernat@gmail.com).

Include what the attacker controls and what they gain, the steps or a proof of concept, and the Home Assistant, Route
Timeline and browser versions you tested. Use synthetic data: never attach a real location history, a token or a
password. Write the report yourself; unreviewed tool or model output takes longer to triage.

## What to expect

Volunteers maintain Route Timeline, with no on-call rotation. We aim to acknowledge a report within **5 working days**
and assess it within **15 working days**. Fixes are developed in a private fork attached to the draft advisory, ship in
a new release, and the advisory, with a CVE requested through GitHub, goes out with that release. The default embargo is
**90 days** from the report; we agree any change with the reporter. We credit reporters in the advisory under the name
they choose, or not at all. There is no bug bounty.

## Supported versions

Only the latest release receives fixes. Confirm the problem reproduces on it before reporting.

## Vulnerability or bug

A report is a vulnerability when an attacker who controls only an input that the [threat model](THREAT_MODEL.md) lists
as untrusted breaks a guarantee Route Timeline makes. A report that first needs control of something the threat model
trusts, such as a Home Assistant user account, the Home Assistant host or the integration's configuration, is a bug: we
fix it in the open and publish no advisory. Classify by who supplies the dangerous input, not by how bad the outcome
sounds.

**In scope**

- A client that has not logged in to Home Assistant reading location history through the `route_timeline/*` websocket
  commands or the files the integration serves.
- Text from a tracker's attributes, a zone name, a place name or a Google Places result running as script or markup in
  the dashboard card.
- Coordinates of a stop sent to Google Places while the **Google Places** option is off, or coordinates sent to any
  other third party.
- A release archive whose contents differ from what the tagged source and the release workflow produce.

**Out of scope**

- What a logged-in Home Assistant user can see, including a non-administrator getting past the card's administrator
  check: Home Assistant [trusts every logged-in user](https://www.home-assistant.io/security/). We still fix that check
  as a bug.
- A satellite tile provider learning the area in view: the card documents this and the option is off by default.
- Vulnerabilities in Home Assistant itself, HACS, the Google Places integration or the browser.

If you cannot tell which side a finding falls on, report it privately and we will decide.
