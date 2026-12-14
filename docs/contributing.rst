Contributing
============

Use invented entities, locations and coordinates in every test and screenshot. Keep local configuration and recorder
exports outside the checkout.

.. tab:: Python

    The Python package lives under ``src/route_timeline``. Tests import the installed wheel so a missing module fails
    before release.

    .. code-block:: console

       $ tox run -e dev
       $ tox

.. tab:: Dashboard

    Run the browser tests after building the card. They load the same JavaScript module that ships in the archive.

    .. code-block:: console

       $ cd frontend
       $ npm ci
       $ npm run lint
       $ npm run type
       $ npm test
       $ npm run build
       $ npx playwright install chromium --only-shell
       $ npm run e2e

Releases
--------

Run ``tox run -e bundle`` to build ``build/route_timeline.zip`` locally. Set ``VERSION`` to stamp the manifest.

Add a news fragment for each change users will see. The prepare release workflow previews the changelog on pull
requests. Dispatch it on the default branch to create a release commit and tag. The tag workflow builds one archive for
Home Assistant Community Store (HACS).
