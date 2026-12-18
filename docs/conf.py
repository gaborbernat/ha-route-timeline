"""Route Timeline documentation."""

from __future__ import annotations

from importlib.metadata import version as package_version
from pathlib import Path
from tomllib import loads
from typing import TYPE_CHECKING, Final

from docutils import nodes
from sphinx.util.osutil import relative_uri
from sphinx_design.icons import sd_icon
from sphinx_design.shared import PassthroughTextElement

if TYPE_CHECKING:
    from sphinx.application import Sphinx

project: Final[str] = "Route Timeline"
release: Final[str] = package_version("ha-route-timeline")
extensions: Final[list[str]] = [
    "sphinx_llm.txt",
    "sphinx.ext.extlinks",
    "myst_parser",
    "sphinx_inline_tabs",
    "sphinx_copybutton",
    "sphinx_design",
]
html_theme: Final[str] = "furo"
html_title: Final[str] = project
html_favicon: Final[str] = "_static/brand/icon.svg"
html_static_path: Final[list[str]] = ["_static"]
html_css_files: Final[list[str]] = ["changelog-toc.css", "brand.css", "layout.css"]
html_theme_options: Final[dict[str, str | bool | dict[str, str]]] = {
    "source_repository": "https://github.com/gaborbernat/ha-route-timeline",
    "source_branch": "main",
    "source_directory": "docs/",
    "light_logo": "brand/logo-light.svg",
    "dark_logo": "brand/logo-dark.svg",
    "sidebar_hide_name": True,
    "light_css_variables": {"color-brand-primary": "#086b64", "color-brand-content": "#086b64"},
    "dark_css_variables": {"color-brand-primary": "#65e0c2", "color-brand-content": "#65e0c2"},
}
exclude_patterns: Final[list[str]] = ["changelog.d/*"]
extlinks: Final[dict[str, tuple[str, str]]] = {
    "pr": ("https://github.com/gaborbernat/ha-route-timeline/pull/%s", "#%s"),
    "user": ("https://github.com/%s", "@%s"),
}
nitpicky: Final[bool] = True


def setup(app: Sphinx) -> None:
    app.connect("doctree-resolved", _render_markdown_nodes)
    app.connect("source-read", _include_unreleased)


def _render_markdown_nodes(app: Sphinx, tree: nodes.document, docname: str) -> None:
    if app.builder.format != "markdown":
        return
    for image in list(tree.findall(nodes.image)):
        if "only-dark" in image["classes"]:
            image.parent.remove(image)
        elif (uri := image["uri"]) in app.env.images:
            image["uri"] = relative_uri(docname, f"_images/{app.env.images[uri][1]}")
    for label in tree.findall(nodes.label):
        if isinstance(label.parent, nodes.container) and label.parent.get("type") == "tab":
            label.replace_self(nodes.paragraph("", "", nodes.strong("", "", *label.children)))
    _flatten_design(tree)


def _flatten_design(tree: nodes.document) -> None:
    # An octicon renders as nothing in Markdown and would leave the space after it at the start of a card or button.
    for icon in list(tree.findall(sd_icon)):
        parent = icon.parent
        index = parent.index(icon)
        parent.remove(icon)
        if index < len(parent) and isinstance(text := parent[index], nodes.Text):
            parent.replace(text, nodes.Text(text.lstrip()))
    for element in list(tree.findall(PassthroughTextElement)):
        element.replace_self(nodes.paragraph("", "", *element.children))
    # A dropdown title is a rubric, which the Markdown writer turns into a heading at the level of its section.
    for container in list(tree.findall(nodes.container)):
        if container.get("type") == "dropdown" and container.get("has_title"):
            container[0].replace_self(nodes.paragraph("", "", nodes.strong("", "", *container[0].children)))


def _include_unreleased(app: Sphinx, docname: str, source: list[str]) -> None:
    if docname != "changelog":
        return
    root = Path(__file__).parent.parent
    fragments = root / "docs" / "changelog.d"
    app.env.note_dependency(str(fragments))
    sections: list[str] = []
    for category in loads((root / "pyproject.toml").read_text(encoding="utf-8"))["tool"]["towncrier"]["type"]:
        entries = [
            f"- {' '.join(fragment.read_text(encoding='utf-8').split())}"
            for fragment in sorted(fragments.glob(f"*.{category['directory']}.rst"))
        ]
        if entries:
            sections.extend((
                f".. _release-unreleased-{category['name'].lower().replace(' ', '-')}:",
                "",
                category["name"],
                "~" * len(category["name"]),
                "",
                *entries,
                "",
            ))
    if sections:
        joined = "\n".join(sections)
        source[0] = source[0].replace(
            ".. towncrier release notes start",
            f".. _release-unreleased:\n\nUnreleased\n----------\n\n{joined}\n.. towncrier release notes start",
        )
