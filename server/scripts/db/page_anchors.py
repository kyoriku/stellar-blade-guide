"""Page anchors from the seed files, and the link check both --check modes run.

Level pages: the ids twin levelSectionId and levelCardId (client/src/utils/pageAnchors.ts). Type
pages: a level group and a section twin typeLevelId and typeSectionId there, and the cards come
from search.py's _build_slug_map, the server's twin of buildSlugMap; a page lists the entries of
one type, which seed_db.py's CollectibleType rows pair with its category and slug. Walkthroughs: the
sections come from search.py's _section_anchor, the twin of sectionAnchor, beside the objectives
ids WalkthroughDetailPage renders. wikilinks twins parseDescription's split and match.
tests/test_page_anchors.py reads those client lines, and tests/test_slugify.py pins search.py's
twins. A link to a page that doesn't exist opens the 404 page, and one from another page whose
anchor names nothing opens the page at its top.
"""

import ast
import difflib
import glob
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from app.core.navigation import NAV_LEVEL_SLUGS, URL_TYPE
from app.core.page_paths import served_as_written
from app.services.search import _build_slug_map, _section_anchor

# JavaScript's \s, which the client's slugs split on. Python's own \s differs: it also takes
# U+001C to U+001F and U+0085, and leaves out U+FEFF.
JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_SPACES = re.compile(f"[{JS_SPACE}]+")
_PLACE_DROPS = re.compile("[()'\u2019]")

# The first segment of every page path the check knows, and the three whose pages are type pages.
SITE_SECTIONS = ("levels", "collectibles", "upgrades", "cosmetics", "walkthroughs")
TYPE_SECTIONS = ("collectibles", "upgrades", "cosmetics")
SEED_DB = Path(__file__).with_name("seed_db.py")


def slugify_place(name: str) -> str:
    """slugifyPlace in client/src/utils/slugify.ts: lowercase, each run of spaces a hyphen,
    parentheses and apostrophes dropped."""
    return _PLACE_DROPS.sub("", _SPACES.sub("-", name.lower()))


def level_section_id(location_name: str) -> str:
    """levelSectionId in client/src/utils/pageAnchors.ts: a level page's section."""
    return slugify_place(location_name)


def level_card_id(collectible_id) -> str:
    """levelCardId in client/src/utils/pageAnchors.ts: a level page's card."""
    return f"collectible-{collectible_id}"


def level_slug(level_name: str) -> str:
    """A level's page slug, as client/src/constants/navigation.ts spells it."""
    return _SPACES.sub("-", level_name.lower())


# parseDescription's split and match (client/src/utils/parseDescription.tsx). JavaScript's .
# stops at any line break; Python's stops only at \n.
_LINE = r"[^\n\r\u2028\u2029]"
_LINK_SPAN = re.compile(rf"\[\[{_LINE}*?\]\]")
_LINK = re.compile(rf"\[\[({_LINE}+?)\|({_LINE}+?)\]\]")
_CARD_ID = re.compile(r"collectible-(\d+)")


def wikilinks(text) -> list[tuple[str, str]]:
    """Each [[target|label]] the client renders as a link in `text`, as (the link, its target)."""
    if not isinstance(text, str):
        return []
    return [(span, match.group(1)) for span in _LINK_SPAN.findall(text)
            if (match := _LINK.fullmatch(span))]


def collectible_texts(entry) -> list[str]:
    """What a card runs through parseDescription: a text description, given as a string (which
    the seeder stores as one) or as {"type": "text", "content": ...}. A list's items show as
    plain text."""
    description = entry.get("description")
    if isinstance(description, str):
        return [description]
    if isinstance(description, dict) and description.get("type") == "text":
        content = description.get("content")
        return [content] if isinstance(content, str) else []
    return []


def walkthrough_texts(walkthrough) -> list[str]:
    """What a walkthrough page runs through parseDescription: each section's text, tip and
    warning, and each reward."""
    texts = []
    content, rewards = walkthrough.get("content"), walkthrough.get("rewards")
    for section in content if isinstance(content, list) else []:
        if isinstance(section, dict):
            texts += [section[key] for key in ("text", "tip", "warning")
                      if isinstance(section.get(key), str)]
    if isinstance(rewards, list):
        texts += [reward for reward in rewards if isinstance(reward, str)]
    return texts


@dataclass
class LevelPage:
    sections: set[str] = field(default_factory=set)
    cards: set[str] = field(default_factory=set)


def level_pages(entries) -> dict[str, LevelPage]:
    """The anchors each level page renders, by slug: a section for each location an entry names
    and a card for each entry, for each level with a page (the pseudo-levels have none)."""
    pages = {slug: LevelPage() for slug in NAV_LEVEL_SLUGS}
    for entry in entries:
        page = pages.get(level_slug(str(entry.get("level", ""))))
        if page is not None and isinstance(entry.get("location"), str) and "id" in entry:
            page.sections.add(level_section_id(entry["location"]))
            page.cards.add(level_card_id(entry["id"]))
    return pages


def level_link_problem(target: str, pages: dict[str, LevelPage],
                       cards: dict[int, tuple[str, str]]) -> str | None:
    """Why a link's target lands on nothing, or None when it lands or isn't a level link.
    `cards` holds each entry's id with its title and level name. Compared as written: the
    anchor is everything after the first #, as the router reads it."""
    path, _, anchor = target.partition("#")
    if path.startswith("/") and path.lstrip("/").startswith("levels/"):
        return f"{path} starts with a slash, which leads off the site (write {path.lstrip('/')})"
    if not path.startswith("levels/"):
        return None
    slug = path.removeprefix("levels/")
    page = pages.get(slug)
    if page is None:
        close = difflib.get_close_matches(slug, sorted(pages), n=1, cutoff=0.6)
        return f"no level page {path}" + (f" (closest: levels/{close[0]})" if close else "")
    if not anchor or anchor in page.sections or anchor in page.cards:
        return None
    card = _CARD_ID.fullmatch(anchor)
    if card:
        number = int(card.group(1))
        held = cards.get(number)
        if held is None:
            return f"no card #{anchor} on {path}: no entry has id {number}"
        title, level = held
        home = level_slug(level)
        if home == slug:
            return f"no card #{anchor} on {path} (closest: #{level_card_id(number)})"
        where = f"levels/{home}" if home in pages else f"{level}, which has no page"
        return f"no card #{anchor} on {path}: {title} [{number}] is on {where}"
    close = difflib.get_close_matches(anchor, sorted(page.sections), n=1, cutoff=0.75)
    if close:
        return f"no section or card #{anchor} on {path} (closest: #{close[0]})"
    if not page.sections:
        return f"no section or card #{anchor} on {path}, which the seed files give no entries"
    sections = ", ".join(sorted(page.sections))
    return f"no section or card #{anchor} on {path}; its sections are {sections}"


def type_rows(source: Path = SEED_DB) -> dict[str, str]:
    """Each type page's path and its type's name, as {"collectibles/documents": "Document"}, from
    seed_db.py's CollectibleType rows, read without running the file. They're the one place that
    pairs a type's name, which seed entries use, with the category and slug its page's path uses."""
    rows = {}
    for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "CollectibleType":
            row = {kw.arg: kw.value.value for kw in node.keywords
                   if isinstance(kw.value, ast.Constant)}
            if isinstance(row.get("name"), str) and isinstance(row.get("slug"), str):
                rows[f"{row.get('category_group') or 'collectibles'}/{row['slug']}"] = row["name"]
    return rows


@dataclass
class TypePage:
    groups: set[str] = field(default_factory=set)
    sections: set[str] = field(default_factory=set)
    cards: set[str] = field(default_factory=set)

    def ids(self) -> set[str]:
        return self.groups | self.sections | self.cards


def entry_types(entry) -> list[str]:
    """An entry's type names: `types`, or the single `type` the seeder also takes."""
    names = entry.get("types") or entry.get("type")
    names = names if isinstance(names, list) else [names]
    return [name for name in names if isinstance(name, str)]


def type_pages(entries, rows: dict[str, str]) -> dict[str, TypePage]:
    """The anchors each type page renders in its default view, by path: a group for each level,
    the pseudo-levels included, a section for each level's location, and a card for each entry,
    its title numbered over the whole page when several share it. Only a type with an entry has
    a page, since the API 404s one with none. Cards are keyed by position, so each entry counts
    once whatever its id. Which card a numbered id names follows the page's order, which the
    seed files don't hold, but the set of ids doesn't depend on it."""
    pages = {}
    for path, name in rows.items():
        held = [entry for entry in entries if name in entry_types(entry)
                and all(isinstance(entry.get(key), str) for key in ("level", "location", "title"))]
        if held:
            numbered = _build_slug_map([(i, entry["title"]) for i, entry in enumerate(held)])
            pages[path] = TypePage(
                groups={slugify_place(entry["level"]) for entry in held},
                sections={slugify_place(f"{entry['level']}-{entry['location']}") for entry in held},
                cards=set(numbered.values()),
            )
    return pages


def walkthrough_pages(walkthroughs) -> dict[str, set[str]]:
    """The anchors each walkthrough page renders, by path: each section's id and, when it has
    objectives, #objectives and #objective-<i>. Only a walkthrough whose mission_type the
    navigation knows has a page, at walkthroughs/<its URL segment>/<slug>; url_type would pass
    any other through, to a path the site doesn't serve."""
    pages = {}
    for walkthrough in walkthroughs:
        if not isinstance(walkthrough, dict):
            continue
        mission_type, slug = walkthrough.get("mission_type"), walkthrough.get("slug")
        known_type = isinstance(mission_type, str) and mission_type in URL_TYPE
        if not known_type or not isinstance(slug, str):
            continue
        content = walkthrough.get("content")
        ids = {anchor for section in content if isinstance(section, dict)
               and (anchor := _section_anchor(section))} if isinstance(content, list) else set()
        objectives = walkthrough.get("objectives")
        if isinstance(objectives, list) and objectives:
            ids |= {"objectives", *(f"objective-{i}" for i in range(len(objectives)))}
        pages[f"walkthroughs/{URL_TYPE[mission_type]}/{slug}"] = ids
    return pages


def walkthrough_address_problem(walkthrough: dict) -> str | None:
    """Why no page shows a walkthrough, or None. Its mission_type must be one of the
    navigation's walkthrough categories (seo.json's walkthroughTypes), which lists it on the
    index and category pages and gives its address; and its slug one segment of that address
    the site opens as written (app/core/page_paths.py)."""
    mission_type, slug = walkthrough.get("mission_type"), walkthrough.get("slug")
    if not isinstance(mission_type, str) or not mission_type:
        return "has no mission_type"
    if mission_type not in URL_TYPE:
        close = difflib.get_close_matches(mission_type, sorted(URL_TYPE), n=1, cutoff=0.6)
        return (f"has the mission_type {json.dumps(mission_type)}, which is no walkthrough "
                f"category in the navigation" + (f" (closest: {close[0]})" if close else ""))
    if not isinstance(slug, str) or not slug:
        return "has no slug"
    if "/" in slug:
        return f"has the slug {json.dumps(slug)}, which holds a slash; a slug is one segment of the address"
    address = f"/walkthroughs/{URL_TYPE[mission_type]}/{slug}"
    why = served_as_written(address)
    return f"has the address {json.dumps(address)}, which {why}" if why else None


@dataclass
class Site:
    """The pages the check knows and the anchors each renders, built from the seed files."""
    levels: dict[str, LevelPage]
    cards: dict[int, tuple[str, str]]
    types: dict[str, TypePage]
    type_rows: dict[str, str]
    walkthroughs: dict[str, set[str]]


def known_pages(entries, walkthroughs) -> Site:
    rows = type_rows()
    return Site(
        levels=level_pages(entries),
        cards={entry["id"]: (str(entry.get("title", "?")), str(entry.get("level", "?")))
               for entry in entries if isinstance(entry.get("id"), int)},
        types=type_pages(entries, rows),
        type_rows=rows,
        walkthroughs=walkthrough_pages(walkthroughs),
    )


def type_link_problem(path: str, anchor: str, known: Site) -> str | None:
    page = known.types.get(path)
    if page is None:
        slug = path.partition("/")[2]
        close = [other for other in known.types if other.partition("/")[2] == slug]
        if not close and path in known.type_rows:
            name = known.type_rows[path]
            return f"no type page {path}: no entry in the seed files has the type {name}"
        close = close or difflib.get_close_matches(path, sorted(known.types), n=1, cutoff=0.6)
        return f"no type page {path}" + (f" (closest: {close[0]})" if close else "")
    if not anchor or anchor in page.ids():
        return None
    close = difflib.get_close_matches(anchor, sorted(page.ids()), n=1, cutoff=0.75)
    hint = f" (closest: #{close[0]})" if close else ""
    return f"no level, section, or card #{anchor} on {path}{hint}"


def walkthrough_link_problem(path: str, anchor: str, pages: dict[str, set[str]]) -> str | None:
    ids = pages.get(path)
    if ids is None:
        slug = path.rpartition("/")[2]
        close = ([other for other in pages if other.rpartition("/")[2] == slug]
                 or difflib.get_close_matches(path, sorted(pages), n=1, cutoff=0.6))
        return f"no walkthrough page {path}" + (f" (closest: {close[0]})" if close else "")
    if not anchor or anchor in ids:
        return None
    close = difflib.get_close_matches(anchor, sorted(ids), n=1, cutoff=0.75)
    return f"no section #{anchor} on {path}" + (f" (closest: #{close[0]})" if close else "")


def link_problem(target: str, known: Site) -> str | None:
    """Why a link's target lands on nothing, or None when it lands or isn't a page the check
    knows: a section's index, a walkthrough category's list, or another page such as privacy.
    Compared as written: the anchor is everything after the first #, as the router reads it."""
    path, _, anchor = target.partition("#")
    if path.startswith("/"):
        rest = path.lstrip("/")
        hint = f" (write {rest})" if rest else ""
        return f"{path} starts with a slash, which leads off the site{hint}"
    if not path:
        return (f"#{anchor} names no page, so the link opens the home page "
                "(write the page's path before the #)")
    section, _, rest = path.partition("/")
    if section in SITE_SECTIONS and ("?" in path or path.endswith("/")):
        return f"{path} is no page's address (write {path.partition('?')[0].rstrip('/')})"
    if section == "levels":
        return level_link_problem(target, known.levels, known.cards)
    if section in TYPE_SECTIONS:
        return type_link_problem(path, anchor, known) if rest else None
    if section == "walkthroughs":
        return walkthrough_link_problem(path, anchor, known.walkthroughs) if "/" in rest else None
    close = difflib.get_close_matches(section.lower(), SITE_SECTIONS, n=1, cutoff=0.8)
    return f"no page {path} (closest: {close[0]}{path[len(section):].lower()})" if close else None


class SeedFileError(Exception):
    """A seed file the check can't read."""


def _read(path: str, seed_dir: Path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except ValueError as e:
        raise SeedFileError(f"{Path(path).relative_to(seed_dir)}: not valid JSON ({e})") from e


def collectible_files(seed_dir: Path) -> list[tuple[str, list]]:
    """Each collectibles file, globbed as seed_collectibles.py globs them: its path under
    seed_dir and its entries."""
    paths = sorted(glob.glob(str(seed_dir / "collectibles" / "*" / "*.json")))
    return [(str(Path(p).relative_to(seed_dir)), _read(p, seed_dir)) for p in paths]


def walkthrough_files(seed_dir: Path) -> list[tuple[str, dict]]:
    """Each walkthrough file, globbed as seed_walkthroughs.py globs them: its path under
    seed_dir and its walkthrough."""
    paths = sorted(glob.glob(str(seed_dir / "walkthroughs" / "**" / "*.json"), recursive=True))
    return [(str(Path(p).relative_to(seed_dir)), _read(p, seed_dir)) for p in paths]


def link_problems(seed_dir: Path) -> list[tuple[str, str, str, str]]:
    """Each link in the seed files that lands on nothing, collectible descriptions first, as
    (who, file, link, why): the entry's title and [id] or the walkthrough's title, the file
    under seed_dir, the link as written, and the reason. A collectibles edit can break a
    walkthrough's link and the reverse, so both --check modes read every file."""
    collectibles = collectible_files(seed_dir)
    walkthroughs = walkthrough_files(seed_dir)
    entries = [entry for _, file_entries in collectibles if isinstance(file_entries, list)
               for entry in file_entries if isinstance(entry, dict)]
    known = known_pages(entries, [walkthrough for _, walkthrough in walkthroughs])
    sources = [(f"{entry.get('title', '?')} [{entry.get('id', '?')}]", file,
                collectible_texts(entry))
               for file, file_entries in collectibles if isinstance(file_entries, list)
               for entry in file_entries if isinstance(entry, dict)]
    sources += [(str(walkthrough.get("title", "?")), file, walkthrough_texts(walkthrough))
                for file, walkthrough in walkthroughs if isinstance(walkthrough, dict)]
    problems = []
    for who, file, texts in sources:
        for text in texts:
            for link, target in wikilinks(text):
                why = link_problem(target, known)
                if why:
                    problems.append((who, file, link, why))
    return problems


RULE = "\n".join([
    "  Anchors (the seed-data README has the rules):",
    "  - a level page's section is its location's name in lowercase, with hyphens for spaces "
    "and no parentheses or apostrophes (Gwen Hair Salon: #gwen-hair-salon); a card is "
    "#collectible-<id>.",
    "  - a type page's level and section are #<level> and #<level>-<location> "
    "(#xion-gwen-hair-salon); a card is its title in lowercase, with accents taken off Latin "
    "letters (\u00e9 becomes e), straight apostrophes and hollow stars (\u2606) dropped, "
    "filled stars (\u2605) as their count, Greek kept, and a hyphen for each run of anything "
    "else "
    "(#aarons-journal, #attention-citizens-1), numbered -1, -2 when the page shows the title "
    "more than once (#supply-box-2).",
    "  - a walkthrough's section is its title the same way, except that accented letters, "
    "Greek letters and stars become hyphens too (#fish-slice); #section-<order> when it has "
    "none; or #objectives and #objective-<n>.",
])


def _how_many(problems) -> str:
    return "1 link lands" if len(problems) == 1 else f"{len(problems)} links land"


def check_links(seed_dir: Path) -> bool:
    """--check: each link that lands on nothing, then how many, last. True when none does."""
    try:
        problems = link_problems(seed_dir)
    except SeedFileError as e:
        print(f"\033[31m✗ {e}: the links can't be checked.\033[0m")
        return False
    for who, file, link, why in problems:
        print(f"\033[31m✗ {who} ({file}): {link}: {why}\033[0m")
    if problems:
        print(RULE)
        print(f"\033[31m✗ {_how_many(problems)} on nothing (listed above). Fix the links, "
              f"commit, then seed prod.\033[0m")
    return not problems
