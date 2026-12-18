Contributing
============

.. rst-class:: lead

Route Timeline is a Python integration and a TypeScript dashboard card, released together as one HACS archive. Use
invented entities, locations and coordinates in every test and screenshot, and keep local configuration and recorder
exports outside the checkout.

.. button-link:: https://github.com/gaborbernat/ha-route-timeline
    :color: primary
    :shadow:

    :octicon:`mark-github` Source on GitHub

You need `tox <https://tox.wiki/en/latest/>`_ with `tox-uv <https://github.com/tox-dev/tox-uv>`_ for Python, and
`Node.js <https://nodejs.org/en>`_ 24 for the card.

Run the checks
--------------

.. tab:: Python

    The Python package lives under ``src/route_timeline``. Tests import the installed wheel, so a missing module fails
    before release.

    .. code-block:: console

       $ tox run -e dev
       $ tox

    .. important::

       Raise ``ENGINE_VERSION`` in ``timeline.py`` in any change that computes different stops or trips from the same
       positions. Archived days carry the version and settings that computed them, and the card notes a day whose copy
       came from an older engine, so a forgotten bump leaves outdated days unmarked.

.. tab:: Dashboard

    Run the `Playwright <https://playwright.dev/>`_ browser tests after building the card. They load the same
    JavaScript module that ships in the archive.

    .. code-block:: console

       $ cd frontend
       $ npm ci
       $ npm run lint
       $ npm run type
       $ npm test
       $ npm run build
       $ npx playwright install chromium --only-shell
       $ npm run e2e

.. tab:: Docs

    Build these pages with `Sphinx <https://pypi.org/project/Sphinx/>`_. The build fails on any warning.

    .. code-block:: console

       $ tox run -e docs

Integration tests
-----------------

On Linux, run the integration against a real Home Assistant with Python 3.15 and Node.js 24:

.. code-block:: console

    $ tox run -e bundle,ha

After building the bundle, run ``tox run -e ha314`` to test on Python 3.14, the version Home Assistant ships.

.. dropdown:: What the integration tests cover
    :icon: beaker

    The tests load the integration from the staged release and use an in-memory recorder. For example, updating one
    tracker should leave the other tracker's cached history intact. The Home Assistant test package pins its own core,
    frontend and pytest versions. The first run on 3.15 builds several dependencies from source.

Release
-------

.. rst-class:: steps

1. Add a `towncrier <https://towncrier.readthedocs.io/en/stable/>`_ news fragment under ``docs/changelog.d`` for each
   change users will see. The **Prepare release** workflow previews the changelog on pull requests.
2. Dispatch **Prepare release** on the default branch, with the version bump left on ``auto`` or set to ``major``,
   ``minor`` or ``patch``. It creates a release commit and tag.
3. The tag starts **Release to HACS**, which builds one archive for the `Home Assistant Community Store
   <https://www.hacs.xyz/>`_.

To build the archive locally, run ``tox run -e bundle``; it writes ``build/route_timeline.zip``. Set ``VERSION`` to
stamp the manifest.
