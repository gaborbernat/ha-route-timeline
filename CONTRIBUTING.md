# Contributing

## Tests

Add a test for every new feature and bug fix. A change without a test needs a reason in the pull request description.

## Development

Run `tox run -e dev` to create the development environment. Run `tox` to build the Python wheel, run tests, build the
documentation and check formatting, types and package metadata.

In `frontend`, run `npm ci`, `npm run lint`, `npm run type`, `npm test` and `npm run build`. Install Chromium with
`npx playwright install chromium --only-shell` and run `npm run e2e`. Tests must cover every line and branch. Use
synthetic data in tests, examples and screenshots.

See [the pull request guidelines](.github/CONTRIBUTING.md) for changelog fragments.
