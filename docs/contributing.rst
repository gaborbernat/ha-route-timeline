Contributing
============

Use invented entities, locations and coordinates in every test and screenshot. Keep local configuration and recorder
exports outside the checkout.

.. tab:: Python

    The Python package lives under ``src/route_timeline``. Tests import the installed wheel so a missing module fails
    before release.

    Raise ``ENGINE_VERSION`` in ``timeline.py`` in any change that computes different stops or trips from the same
    positions. Archived days carry the version and settings that computed them, and the card notes a day whose copy came
    from an older engine, so a forgotten bump leaves outdated days unmarked.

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

Integration tests
-----------------

On Linux, run ``tox run -e bundle,ha`` with Python 3.15 and Node.js 24. Use ``tox run -e ha314`` after building the
bundle to test on Python 3.14, the version Home Assistant ships. The first run on 3.15 builds several dependencies from
source.

The tests load the integration from the staged release and use an in-memory recorder. For example, updating one tracker
should leave the other tracker's cached history intact. The Home Assistant test package pins its own core, frontend and
pytest versions.
