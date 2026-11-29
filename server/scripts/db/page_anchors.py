"""Level page anchors from the seed files, and the level link check both --check modes run.

The ids twin levelSectionId and levelCardId (client/src/utils/pageAnchors.ts), and wikilinks
twins parseDescription's split and match; tests/test_page_anchors.py reads those client lines. A
level link to a level with no page opens the 404 page, and one from another page whose anchor
names nothing opens the page at its top.
"""

import difflib
import glob
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from app.core.navigation import NAV_LEVEL_SLUGS

# JavaScript's \s, which the client's slugs split on. Python's own \s differs: it also takes
# U+001C to U+001F and U+0085, and leaves out U+FEFF.
JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_SPACES = re.compile(f"[{JS_SPACE}]+")
_PLACE_DROPS = re.compile("[()'\u2019]")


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
    for section in walkthrough.get("content") or []:
        if isinstance(section, dict):
            texts += [section[key] for key in ("text", "tip", "warning")
                      if isinstance(section.get(key), str)]
    texts += [reward for reward in walkthrough.get("rewards") or [] if isinstance(reward, str)]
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
        if page is not None and "location" in entry and "id" in entry:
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


def level_link_problems(seed_dir: Path) -> list[tuple[str, str, str, str]]:
    """Each level link in the seed files that lands on nothing, collectible descriptions first,
    as (who, file, link, why): the entry's title and [id] or the walkthrough's title, the file
    under seed_dir, the link as written, and the reason. A collectibles edit can break a
    walkthrough's link, so both --check modes read every file."""
    collectibles = collectible_files(seed_dir)
    entries = [entry for _, file_entries in collectibles if isinstance(file_entries, list)
               for entry in file_entries if isinstance(entry, dict)]
    pages = level_pages(entries)
    cards = {entry["id"]: (str(entry.get("title", "?")), str(entry.get("level", "?")))
             for entry in entries if isinstance(entry.get("id"), int)}
    sources = [(f"{entry.get('title', '?')} [{entry.get('id', '?')}]", file,
                collectible_texts(entry))
               for file, file_entries in collectibles if isinstance(file_entries, list)
               for entry in file_entries if isinstance(entry, dict)]
    sources += [(str(walkthrough.get("title", "?")), file, walkthrough_texts(walkthrough))
                for file, walkthrough in walkthrough_files(seed_dir)
                if isinstance(walkthrough, dict)]
    problems = []
    for who, file, texts in sources:
        for text in texts:
            for link, target in wikilinks(text):
                why = level_link_problem(target, pages, cards)
                if why:
                    problems.append((who, file, link, why))
    return problems


RULE = ("  A level page's section is its location's name in lowercase, with hyphens for spaces and "
        "no parentheses or apostrophes (Gwen Hair Salon: #gwen-hair-salon); a card is "
        "#collectible-<id>.")


def _how_many(problems) -> str:
    return "1 level link lands" if len(problems) == 1 else f"{len(problems)} level links land"


def check_level_links(seed_dir: Path) -> bool:
    """--check: each level link that lands on nothing, then how many, last. True when none does."""
    try:
        problems = level_link_problems(seed_dir)
    except SeedFileError as e:
        print(f"\033[31m✗ {e}: the level links can't be checked.\033[0m")
        return False
    for who, file, link, why in problems:
        print(f"\033[31m✗ {who} ({file}): {link}: {why}\033[0m")
    if problems:
        print(RULE)
        print(f"\033[31m✗ {_how_many(problems)} on nothing (listed above). Fix the links, "
              f"commit, then seed prod.\033[0m")
    return not problems
