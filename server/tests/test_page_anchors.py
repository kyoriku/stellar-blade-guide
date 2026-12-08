"""The page anchors both seeders' --check compute from the seed files, and its check of every
wikilink into a level page, a type page, or a walkthrough (scripts/db/page_anchors.py). The ids twin
the client's builders, so the tables here match client/src/utils/slugify.test.ts and
pageAnchors.test.ts row for row, and the client lines they mirror are read from the files; the
type card and walkthrough section ids reuse search.py's twins, which test_slugify.py pins. Fixture
trees stand in for the seed data."""

import ast
import json
import re
import sys
import unicodedata
from pathlib import Path

import pytest

from app.core.navigation import NAV_LEVEL_SLUGS
from scripts.db import page_anchors, seed_collectibles, seed_walkthroughs
from scripts.db.page_anchors import (
    check_links, collectible_texts, entry_types, known_pages, level_card_id, level_link_problem,
    level_pages, level_section_id, level_slug, link_problem, slugify_place, type_pages, type_rows,
    walkthrough_address_problem, walkthrough_pages, walkthrough_texts, wikilinks,
)

CLIENT = Path(__file__).resolve().parents[2] / "client" / "src"
SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
APOSTROPHE = chr(0x2019)
EN_DASH = chr(0x2013)
STARS = chr(0x2605) * 2
BETA = chr(0x3B2)


# ── The ids, and the client lines they mirror ────────────────────────────────

# Row for row with slugifyPlace in client/src/utils/slugify.test.ts.
@pytest.mark.parametrize("name, slug", [
    ("Cargo Lift 121", "cargo-lift-121"),
    ("Eidos 7 (Revisited)", "eidos-7-revisited"),
    ("Lyle's General Store", "lyles-general-store"),
    ("Sisters" + APOSTROPHE + " Junk", "sisters-junk"),
    ("Xion-Lyle's General Store", "xion-lyles-general-store"),
    ("All-A" + EN_DASH + "Z", "all-a" + EN_DASH + "z"),
    ("Scrap  Plains\tWest", "scrap-plains-west"),
    ("Burning" + chr(0xA0) + "Xion", "burning-xion"),
    ("The" + chr(0xFEFF) + "Ark", "the-ark"),
    ("A" + chr(0x1C) + "B", "a" + chr(0x1C) + "b"),
    ("A" + chr(0x85) + "B", "a" + chr(0x85) + "b"),
])
def test_slugify_place(name, slug):
    assert slugify_place(name) == slug


def test_spaces_are_what_javascript_counts_as_one():
    # \s in a JavaScript pattern: WhiteSpace (tab, VT, FF, space, the byte order mark and every
    # Zs character) and LineTerminator (LF, CR, LS, PS). Python's own \s differs at six points.
    javascript = {0x9, 0xB, 0xC, 0x20, 0xFEFF, 0xA, 0xD, 0x2028, 0x2029}
    javascript |= {cp for cp in range(sys.maxunicode + 1) if unicodedata.category(chr(cp)) == "Zs"}
    space = re.compile(f"[{page_anchors.JS_SPACE}]")
    assert {cp for cp in range(sys.maxunicode + 1) if space.fullmatch(chr(cp))} == javascript


# Row for row with the level page ids in client/src/utils/pageAnchors.test.ts.
@pytest.mark.parametrize("name, section", [
    ("Gwen Hair Salon", "gwen-hair-salon"),
    ("Lyle's General Store", "lyles-general-store"),
    ("Sisters" + APOSTROPHE + " Junk", "sisters-junk"),
    ("Cargo Lift 121", "cargo-lift-121"),
])
def test_level_section_id(name, section):
    assert level_section_id(name) == section


def test_level_card_id():
    assert level_card_id(914) == "collectible-914"


def test_the_client_builds_the_same_ids():
    # A missing file or a changed line fails here; nothing is skipped.
    slugify = (CLIENT / "utils" / "slugify.ts").read_text(encoding="utf-8").splitlines()
    assert "  return name.toLowerCase().replace(/\\s+/g, '-').replace(/[()'\\u2019]/g, '')" in slugify
    anchors = (CLIENT / "utils" / "pageAnchors.ts").read_text(encoding="utf-8").splitlines()
    assert "export const levelSectionId = (locationName: string): string => slugifyPlace(locationName)" in anchors
    assert "export const levelCardId = (id: number): string => `collectible-${id}`" in anchors
    assert "export const typeLevelId = (levelName: string): string => slugifyPlace(levelName)" in anchors
    assert "export const typeSectionId = (levelName: string, locationName: string): string =>" in anchors
    assert "  slugifyPlace(`${levelName}-${locationName}`)" in anchors
    assert "  return buildSlugMap(levels.flatMap(level => level.locations.flatMap(loc => loc.collectibles)))" in anchors


def _page_lines(name):
    return {line.strip() for line in (CLIENT / "pages" / name).read_text(encoding="utf-8").splitlines()}


def test_the_type_and_walkthrough_pages_render_those_ids():
    # A type page numbers its cards over the whole page, before any filter; a walkthrough page
    # renders the objectives ids only when it has objectives.
    type_page = _page_lines("CollectibleTypeDetailPage.tsx")
    assert "const slugMap = useMemo(() => typeCardIds(levelData), [levelData]);" in type_page
    assert '<div key={level.level_id} id={typeLevelId(level.level_name)} className="space-y-8 scroll-anchor">' in type_page
    assert "const sectionId = typeSectionId(level.level_name, location.location_name);" in type_page
    walkthrough_page = _page_lines("WalkthroughDetailPage.tsx")
    assert "{walkthrough.objectives && walkthrough.objectives.length > 0 && (" in walkthrough_page
    assert ('<div id="objectives" className="mb-8 p-4 bg-secondary rounded-lg border border-gray-800 '
            'scroll-anchor">') in walkthrough_page
    assert "id={`objective-${idx}`}" in walkthrough_page
    assert "id={sectionAnchor(content)}" in walkthrough_page


def test_the_client_renders_links_by_the_same_rule():
    lines = (CLIENT / "utils" / "parseDescription.tsx").read_text(encoding="utf-8").splitlines()
    assert "  const parts = text.split(/(\\[\\[.*?\\]\\])/g);" in lines
    assert "    const match = part.match(/^\\[\\[(.+?)\\|(.+?)\\]\\]$/);" in lines


def test_level_slugs_are_the_navigations():
    source = (CLIENT / "constants" / "navigation.ts").read_text(encoding="utf-8")
    block = source[source.index("export const LEVELS"):source.index("] as const", source.index("export const LEVELS"))]
    pairs = re.findall(r"\{ slug: '([^']+)', name: '([^']+)' \}", block)
    assert len(pairs) == 10
    assert all(level_slug(name) == slug for slug, name in pairs)


def test_the_type_rows_are_the_navigations_type_pages():
    # seed_db.py's rows name each type page's type; the client opens only the type pages seo.json
    # lists, one type each.
    seo = json.loads((CLIENT / "constants" / "seo.json").read_text(encoding="utf-8"))
    rows = type_rows()
    assert rows.keys() == {f"{category}/{slug}" for category, group in seo["types"].items() for slug in group}
    assert len(set(rows.values())) == len(rows) == 21


def test_type_rows_are_read_without_running_the_file(tmp_path):
    source = tmp_path / "seed_db.py"
    source.write_text(
        "import nothing_that_exists\n"
        "rows = [\n"
        "    CollectibleType(name='Can', category_group='collectibles', display_order=2, slug='cans'),\n"
        "    CollectibleType(\n        name=\"Gear\", slug=\"gear\",\n        category_group=\"upgrades\",\n    ),\n"
        "    CollectibleType(name='Old', category_group=None, slug='olds'),\n"
        "    CollectibleType(name='No slug', category_group='cosmetics'),\n"
        "]\n", encoding="utf-8")
    assert type_rows(source) == {"collectibles/cans": "Can", "upgrades/gear": "Gear", "collectibles/olds": "Old"}


# ── Which text renders links ─────────────────────────────────────────────────

@pytest.mark.parametrize("text, links", [
    ("See [[levels/xion#safehouse|Safehouse]].", [("[[levels/xion#safehouse|Safehouse]]", "levels/xion#safehouse")]),
    ("[[a|b]] and [[c|d]]", [("[[a|b]]", "a"), ("[[c|d]]", "c")]),
    ("[[levels/xion]] has no label", []),
    ("[[levels/xion|Xion|more]]", [("[[levels/xion|Xion|more]]", "levels/xion")]),
    ("[[|Xion]]", []),
    ("[[levels/xion|Xion\ncollectibles]]", []),
    ("[[levels/xion|Xion\rcollectibles]]", []),
    ("[[levels/xion|Xion" + chr(0x2028) + "collectibles]]", []),
    (None, []),
])
def test_wikilinks_are_what_parse_description_renders(text, links):
    assert wikilinks(text) == links


def test_a_collectible_renders_links_in_its_text_description_only():
    assert collectible_texts({"description": "A [[x|y]]"}) == ["A [[x|y]]"]
    assert collectible_texts({"description": {"type": "text", "content": "B"}}) == ["B"]
    assert collectible_texts({"description": {"type": "list", "items": ["[[x|y]]"]}}) == []
    # The card shows a list's items whatever else it holds.
    assert collectible_texts({"description": {"type": "list", "content": "[[x|y]]", "items": []}}) == []
    assert collectible_texts({"description": ["[[x|y]]"]}) == []


def test_a_walkthrough_renders_links_in_text_tip_warning_and_rewards():
    walkthrough = {
        "subtitle": "s", "available_after": "a", "objectives": ["o"],
        "content": [{"section_title": "t", "text": "T", "tip": "P", "warning": "W",
                     "boss_info": {"key_attacks": ["k"]}}, "not a section"],
        "rewards": ["R", 7],
    }
    assert walkthrough_texts(walkthrough) == ["T", "P", "W", "R"]


def test_the_check_reads_every_field_the_client_renders_links_in():
    # Each place the client renders links; collectible_texts and walkthrough_texts mirror them.
    sites = sorted(
        (str(path.relative_to(CLIENT)), arg)
        for path in CLIENT.rglob("*.tsx") if path.name != "parseDescription.tsx"
        for arg in re.findall(r"\b(?:parseDescription|textBlocks)\(([^)]*)\)",
                              path.read_text(encoding="utf-8")))
    assert sites == sorted([
        ("components/CollectibleSection.tsx", "collectible.description.content ?? ''"),
        ("components/CollectibleSection.tsx", "item"),
        ("components/CollectibleSection.tsx", "block.text"),
        *[("components/WalkthroughContent.tsx", arg) for field in ("text", "tip", "warning")
          for arg in (f"content.{field}", "item", "block.text")],
        ("pages/WalkthroughDetailPage.tsx", "reward"),
    ])


# ── What a level link lands on ───────────────────────────────────────────────

ENTRIES = [
    {"id": 914, "title": "Plastic Hearts, Vol. 5", "level": "Xion", "location": "Gwen Hair Salon"},
    {"id": 997, "title": "Light of the Colony", "level": "Xion", "location": "Lyle's General Store"},
    {"id": 697, "title": "Hidden Path Supply Camp", "level": "Wasteland", "location": "Barren Land"},
    {"id": 3, "title": "Nano Suit", "level": "Default", "location": "Default"},
]
CARDS = {e["id"]: (e["title"], e["level"]) for e in ENTRIES}


@pytest.mark.parametrize("target, why", [
    ("levels/xion", None),
    ("levels/xion#gwen-hair-salon", None),
    ("levels/xion#lyles-general-store", None),
    ("levels/xion#collectible-914", None),
    ("levels/nest", None),
    ("collectibles/documents#nothing-here", None),
    ("walkthroughs/main-story/xion#nothing", None),
    ("levels", None),
    ("levels/xoin", "no level page levels/xoin (closest: levels/xion)"),
    ("levels/Xion#gwen-hair-salon", "no level page levels/Xion (closest: levels/xion)"),
    ("levels/default", "no level page levels/default"),
    ("/levels/xion#gwen-hair-salon", "/levels/xion starts with a slash, which leads off the site (write levels/xion)"),
    ("levels/xion#gwen-hair-saloon", "no section or card #gwen-hair-saloon on levels/xion (closest: #gwen-hair-salon)"),
    ("levels/xion#Gwen-Hair-Salon", "no section or card #Gwen-Hair-Salon on levels/xion (closest: #gwen-hair-salon)"),
    ("levels/xion#xion-city",
     "no section or card #xion-city on levels/xion; its sections are gwen-hair-salon, lyles-general-store"),
    ("levels/xion#collectible-697",
     "no card #collectible-697 on levels/xion: Hidden Path Supply Camp [697] is on levels/wasteland"),
    ("levels/xion#collectible-3", "no card #collectible-3 on levels/xion: Nano Suit [3] is on Default, which has no page"),
    ("levels/xion#collectible-9999", "no card #collectible-9999 on levels/xion: no entry has id 9999"),
    ("levels/xion#collectible-0914", "no card #collectible-0914 on levels/xion (closest: #collectible-914)"),
    ("levels/eidos-7#silent-street", "no section or card #silent-street on levels/eidos-7, which the seed files give no entries"),
])
def test_level_link_problem(target, why):
    assert level_link_problem(target, level_pages(ENTRIES), CARDS) == why


def test_only_levels_with_a_page_have_anchors():
    pages = level_pages(ENTRIES)
    assert pages.keys() == NAV_LEVEL_SLUGS
    assert "default" not in pages
    assert pages["xion"].sections == {"gwen-hair-salon", "lyles-general-store"}
    assert pages["xion"].cards == {"collectible-914", "collectible-997"}


# ── What a type page or walkthrough link lands on ────────────────────────────

TYPED = [
    {"id": 1, "title": "Supply Box", "level": "Abyss Levoire", "location": "Capsule Cluster Room", "types": ["Supply Box"]},
    {"id": 2, "title": "Supply Box", "level": "Eidos 7", "location": "Silent Street", "types": ["Supply Box"]},
    {"id": 8, "title": "Supply Box", "level": "Eidos 7", "location": "Silent Street", "types": ["Supply Box"]},
    {"id": 9, "title": "Supply Box", "level": "Eidos 7", "location": "Parking Tower", "types": ["Supply Box"]},
    {"id": 4, "title": "Training Gear " + STARS, "level": "Xion", "location": "Sisters' Junk", "type": "Gear"},
    {"id": 5, "title": "Chapter of Trial 1-" + BETA, "level": "Matrix 11", "location": "Rotten Labyrinth",
     "types": ["Document", "Passcode"]},
    {"id": 6, "title": "Nano Suit", "level": "Default", "location": "Default", "types": ["Nano Suit"]},
    {"id": 7, "title": "No place", "types": ["Document"]},
]
ROWS = {"collectibles/supply-boxes": "Supply Box", "upgrades/gear": "Gear", "collectibles/documents": "Document",
        "collectibles/passcodes": "Passcode", "cosmetics/nano-suits": "Nano Suit", "collectibles/cans": "Can"}
WALKTHROUGHS = [
    {"title": "Oblivion", "mission_type": "side-quest", "slug": "oblivion", "objectives": ["a", "b"],
     "content": [{"order": 1, "section_title": "Fish Slice", "text": "x"}, {"order": 2, "text": "untitled"},
                 {"order": 3, "section_title": STARS, "text": "a title with nothing to slug"}, "not a section"]},
    {"title": "All Fish", "mission_type": "fishing", "slug": "all-fish", "objectives": [], "content": []},
    # No category the navigation knows, or no slug: no page.
    {"title": "Test Page", "mission_type": "boss", "slug": "test-page", "content": []},
    {"title": "No slug", "mission_type": "main-story", "content": []},
    ["not a walkthrough"],
]


def test_entry_types():
    assert entry_types({"types": ["Can", 7]}) == ["Can"]
    assert entry_types({"type": "Gear"}) == ["Gear"]
    assert entry_types({"types": "Gear"}) == ["Gear"]
    assert entry_types({}) == []


def test_type_page_ids():
    pages = type_pages(ENTRIES + TYPED, ROWS)
    assert "collectibles/cans" not in pages  # the API 404s a type with no entry
    boxes = pages["collectibles/supply-boxes"]
    assert boxes.groups == {"abyss-levoire", "eidos-7"}
    assert boxes.sections == {"abyss-levoire-capsule-cluster-room", "eidos-7-parking-tower", "eidos-7-silent-street"}
    # A shared title is numbered on every card, so the bare title names none.
    assert boxes.cards == {"supply-box-1", "supply-box-2", "supply-box-3", "supply-box-4"}
    assert pages["upgrades/gear"].cards == {"training-gear-2"}
    assert pages["upgrades/gear"].sections == {"xion-sisters-junk"}
    assert pages["collectibles/documents"].cards == pages["collectibles/passcodes"].cards == {"chapter-of-trial-1-" + BETA}
    assert pages["cosmetics/nano-suits"].groups == {"default"}
    assert pages["cosmetics/nano-suits"].sections == {"default-default"}


def test_a_type_pages_ids_dont_depend_on_the_order():
    forward, backward = type_pages(TYPED, ROWS), type_pages(TYPED[::-1], ROWS)
    assert {path: page.ids() for path, page in forward.items()} == {path: page.ids() for path, page in backward.items()}


def test_walkthrough_page_ids():
    assert walkthrough_pages(WALKTHROUGHS) == {
        "walkthroughs/side-quests/oblivion": {"fish-slice", "section-2", "objectives", "objective-0", "objective-1"},
        "walkthroughs/fishing/all-fish": set(),
    }


# A walkthrough no page shows: its category isn't the navigation's, or its address isn't one the
# site opens as written (app/core/page_paths.py, which tests/test_page_paths.py pins).
@pytest.mark.parametrize("mission_type, slug, why", [
    ("side-quest", "oblivion", None),
    ("fishing", "all-fish", None),
    ("main-story", "eve-protocol", None),
    (None, "oblivion", "has no mission_type"),
    ("", "oblivion", "has no mission_type"),
    ("side-quests", "oblivion",
     'has the mission_type "side-quests", which is no walkthrough category in the navigation (closest: side-quest)'),
    ("bosses", "tachy", 'has the mission_type "bosses", which is no walkthrough category in the navigation'),
    ("side-quest", None, "has no slug"),
    ("side-quest", 7, "has no slug"),
    ("side-quest", "a/b", 'has the slug "a/b", which holds a slash; a slug is one segment of the address'),
    ("side-quest", "Oblivion",
     'has the address "/walkthroughs/side-quests/Oblivion", which holds a capital, which the site redirects to its lowercase spelling'),
    ("side-quest", "aarons_journal",
     'has the address "/walkthroughs/side-quests/aarons_journal", which holds something other than lowercase '
     'letters, digits and hyphens between single slashes, which the site refuses'),
    ("side-quest", "caf" + chr(0xE9),
     'has the address "/walkthroughs/side-quests/caf\\u00e9", which holds something other than lowercase '
     'letters, digits and hyphens between single slashes, which the site refuses'),
    ("side-quest", "one" + chr(0xA) + "two",
     'has the address "/walkthroughs/side-quests/one\\ntwo", which holds a character that isn\'t printable text, '
     'which the site answers with its 404 page'),
])
def test_walkthrough_address_problem(mission_type, slug, why):
    walkthrough = {"title": "T", "mission_type": mission_type, "slug": slug}
    assert walkthrough_address_problem(walkthrough) == why


KNOWN = known_pages(ENTRIES + TYPED, WALKTHROUGHS)


@pytest.mark.parametrize("target, why", [
    ("collectibles/supply-boxes", None),
    ("collectibles/supply-boxes#supply-box-4", None),
    ("collectibles/supply-boxes#eidos-7", None),
    ("collectibles/supply-boxes#eidos-7-silent-street", None),
    ("upgrades/gear#training-gear-2", None),
    ("collectibles/passcodes#chapter-of-trial-1-" + BETA, None),
    ("cosmetics/nano-suits#default-default", None),
    ("collectibles/supply-boxes#supply-box",
     "no level, section, or card #supply-box on collectibles/supply-boxes (closest: #supply-box-4)"),
    ("collectibles/supply-boxes#supply-box-5",
     "no level, section, or card #supply-box-5 on collectibles/supply-boxes (closest: #supply-box-4)"),
    ("collectibles/supply-boxes#all-a" + EN_DASH + "z",
     "no level, section, or card #all-a" + EN_DASH + "z on collectibles/supply-boxes"),
    ("collectibles/gear", "no type page collectibles/gear (closest: upgrades/gear)"),
    ("collectibles/cans", "no type page collectibles/cans: no entry in the seed files has the type Can"),
    ("collectibles/supply-boxs#supply-box-1", "no type page collectibles/supply-boxs (closest: collectibles/supply-boxes)"),
    ("collectibles/supply-boxes/", "collectibles/supply-boxes/ is no page's address (write collectibles/supply-boxes)"),
    ("collectibles/supply-boxes?ref=x#supply-box-1",
     "collectibles/supply-boxes?ref=x is no page's address (write collectibles/supply-boxes)"),
    ("collectibles/", "collectibles/ is no page's address (write collectibles)"),
    ("collectibles", None),
    ("walkthroughs/side-quests/oblivion", None),
    ("walkthroughs/side-quests/oblivion#fish-slice", None),
    ("walkthroughs/side-quests/oblivion#section-2", None),
    ("walkthroughs/side-quests/oblivion#objective-1", None),
    ("walkthroughs/side-quests/oblivion#fish-slices",
     "no section #fish-slices on walkthroughs/side-quests/oblivion (closest: #fish-slice)"),
    ("walkthroughs/fishing/all-fish#objectives", "no section #objectives on walkthroughs/fishing/all-fish"),
    ("walkthroughs/side-quest/oblivion",
     "no walkthrough page walkthroughs/side-quest/oblivion (closest: walkthroughs/side-quests/oblivion)"),
    ("walkthroughs/main-story/oblivion",
     "no walkthrough page walkthroughs/main-story/oblivion (closest: walkthroughs/side-quests/oblivion)"),
    ("walkthroughs/boss/test-page", "no walkthrough page walkthroughs/boss/test-page"),
    ("walkthroughs/side-quests/oblivion/",
     "walkthroughs/side-quests/oblivion/ is no page's address (write walkthroughs/side-quests/oblivion)"),
    ("walkthroughs/side-quests/", "walkthroughs/side-quests/ is no page's address (write walkthroughs/side-quests)"),
    ("levels/xion/", "levels/xion/ is no page's address (write levels/xion)"),
    ("walkthroughs/side-quests", None),
    ("walkthroughs", None),
    ("/collectibles/supply-boxes",
     "/collectibles/supply-boxes starts with a slash, which leads off the site (write collectibles/supply-boxes)"),
    ("/walkthroughs/side-quests/oblivion#fish-slice",
     "/walkthroughs/side-quests/oblivion starts with a slash, which leads off the site "
     "(write walkthroughs/side-quests/oblivion)"),
    ("#objectives", "#objectives names no page, so the link opens the home page (write the page's path before the #)"),
    ("/", "/ starts with a slash, which leads off the site"),
    ("Levels/Xion#gwen-hair-salon", "no page Levels/Xion (closest: levels/xion)"),
    ("walkthrough/side-quests/oblivion", "no page walkthrough/side-quests/oblivion (closest: walkthroughs/side-quests/oblivion)"),
    ("Collectibles/supply-boxes", "no page Collectibles/supply-boxes (closest: collectibles/supply-boxes)"),
    ("level/xion", "no page level/xion (closest: levels/xion)"),
    ("privacy", None),
    ("privacy/", None),
    ("blood-rain", None),
    ("levels/xion#gwen-hair-salon", None),
    ("levels/xoin", "no level page levels/xoin (closest: levels/xion)"),
])
def test_link_problem(target, why):
    assert link_problem(target, KNOWN) == why


# ── The check, on fixture trees ──────────────────────────────────────────────

def _tree(tmp_path, entries=ENTRIES, walkthrough_text="Go.", rewards=None, walkthrough=None):
    for entry in entries:
        folder = tmp_path / "collectibles" / entry["level"].lower().replace(" ", "-")
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{entry['location'].lower().replace(' ', '-').replace(chr(39), '')}.json"
        held = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
        path.write_text(json.dumps(held + [{**entry, "types": ["Document"]}]), encoding="utf-8")
    folder = tmp_path / "walkthroughs" / "main-story"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "3-xion.json").write_text(json.dumps({
        "title": "Xion, the Last Remaining City", "content": [{"order": 1, "text": walkthrough_text}],
        "rewards": rewards or [], **(walkthrough or {}),
    }), encoding="utf-8")
    return tmp_path


XION = {"mission_type": "main-story", "slug": "xion-the-last-remaining-city", "objectives": ["Reach Xion"]}


def test_the_check_passes_links_that_land(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text=(
        "[[levels/xion|Xion]], [[levels/xion#gwen-hair-salon|the salon]], "
        "[[collectibles/documents#plastic-hearts-vol-5|Plastic Hearts]], [[collectibles/documents#xion-gwen-hair-salon|"
        "the salon's documents]], [[walkthroughs/main-story/xion-the-last-remaining-city#objectives|the objectives]]"),
        rewards=["[[levels/xion#collectible-997|Light of the Colony]]"], walkthrough=XION)
    assert check_links(seed) is True
    assert capsys.readouterr().out == ""


def _rule_and_count(lines):
    rule = page_anchors.RULE.splitlines()
    return lines[-1 - len(rule):-1] == rule


def test_the_check_names_the_walkthrough_its_file_the_link_and_why(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text="See [[levels/xion#gwen-hair-saloon|the salon]].",
                 rewards=["[[levels/xoin|Xion]]"])
    assert check_links(seed) is False
    lines = capsys.readouterr().out.splitlines()
    assert lines[0] == ("\033[31m✗ Xion, the Last Remaining City (walkthroughs/main-story/3-xion.json): "
                        "[[levels/xion#gwen-hair-saloon|the salon]]: no section or card #gwen-hair-saloon "
                        "on levels/xion (closest: #gwen-hair-salon)\033[0m")
    assert lines[1].endswith("[[levels/xoin|Xion]]: no level page levels/xoin (closest: levels/xion)\033[0m")
    assert _rule_and_count(lines)
    # The last line is what prod_seed.py's [FAILED] line shows.
    assert lines[-1] == ("\033[31m✗ 2 links land on nothing (listed above). Fix the links, commit, "
                         "then seed prod.\033[0m")


def test_the_check_refuses_type_and_walkthrough_links_that_land_on_nothing(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text=(
        "[[collectibles/documents#plastic-hearts-vol-5|Plastic Hearts]], [[collectibles/documents#plastic-hearts|a typo]], "
        "[[walkthroughs/main-story/xion#section-1|an old slug]], [[/upgrades/gear|a slash]]"), walkthrough=XION)
    assert check_links(seed) is False
    lines = capsys.readouterr().out.splitlines()
    assert [line.split("]]: ", 1)[1] for line in lines[:3]] == [
        "no level, section, or card #plastic-hearts on collectibles/documents (closest: #plastic-hearts-vol-5)\033[0m",
        "no walkthrough page walkthroughs/main-story/xion (closest: walkthroughs/main-story/xion-the-last-remaining-city)\033[0m",
        "/upgrades/gear starts with a slash, which leads off the site (write upgrades/gear)\033[0m",
    ]
    assert _rule_and_count(lines)
    assert lines[-1] == ("\033[31m✗ 3 links land on nothing (listed above). Fix the links, commit, "
                         "then seed prod.\033[0m")


def test_the_check_names_the_entry_and_reads_only_text_descriptions(tmp_path, capsys):
    entries = ENTRIES + [
        {"id": 915, "title": "The Machinetta Americano", "level": "Xion", "location": "Gwen Hair Salon",
         "description": "Near [[levels/xion#collectible-697|Hidden Path Supply Camp]]."},
        {"id": 916, "title": "Help Wanted", "level": "Xion", "location": "Gwen Hair Salon",
         "description": {"type": "list", "items": ["[[levels/xoin|Xion]]"]}},
    ]
    seed = _tree(tmp_path, entries=entries)
    assert check_links(seed) is False
    out = capsys.readouterr().out
    assert ("✗ The Machinetta Americano [915] (collectibles/xion/gwen-hair-salon.json): "
            "[[levels/xion#collectible-697|Hidden Path Supply Camp]]: no card #collectible-697 on levels/xion: "
            "Hidden Path Supply Camp [697] is on levels/wasteland") in out
    assert "Help Wanted" not in out
    assert "1 link lands on nothing" in out


def test_the_check_reads_walkthroughs_in_nested_folders(tmp_path, capsys):
    seed = _tree(tmp_path)
    folder = seed / "walkthroughs" / "dlc" / "nier"
    folder.mkdir(parents=True)
    (folder / "1-x.json").write_text(json.dumps({
        "title": "A DLC walkthrough", "content": [{"order": 1, "text": "[[levels/xoin|Xion]]"}],
    }), encoding="utf-8")
    assert check_links(seed) is False
    assert "A DLC walkthrough (walkthroughs/dlc/nier/1-x.json)" in capsys.readouterr().out


def test_a_renamed_location_fails_the_links_to_its_old_name(tmp_path, capsys):
    text = "[[levels/xion#gwen-hair-salon|the salon]] [[collectibles/documents#xion-gwen-hair-salon|its documents]]"
    assert check_links(_tree(tmp_path / "before", walkthrough_text=text)) is True
    renamed = [{**e, "location": "Salon Gwen"} if e["location"] == "Gwen Hair Salon" else e for e in ENTRIES]
    assert check_links(_tree(tmp_path / "after", entries=renamed, walkthrough_text=text)) is False
    out = capsys.readouterr().out
    assert "its sections are lyles-general-store, salon-gwen" in out
    assert "[[collectibles/documents#xion-gwen-hair-salon|its documents]]: no level, section, or card " \
           "#xion-gwen-hair-salon on collectibles/documents\033[0m" in out


def test_a_seed_file_the_check_cannot_read_fails_it(tmp_path, capsys):
    seed = _tree(tmp_path)
    (seed / "collectibles" / "xion" / "broken.json").write_text("[{", encoding="utf-8")
    assert check_links(seed) is False
    assert "collectibles/xion/broken.json: not valid JSON" in capsys.readouterr().out


def test_the_check_skips_what_names_no_page_without_failing(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text="[[collectibles/documents#light-of-the-colony|the book]]")
    (seed / "collectibles" / "xion" / "odd.json").write_text(json.dumps([
        {"id": 990, "title": "No location", "level": "Xion", "types": ["Document"]},
        {"id": 991, "title": None, "level": "Xion", "location": "Bookstore", "types": ["Document"]},
        {"id": 992, "title": "No level", "location": "Bookstore", "types": ["Document"]},
        {"id": 993, "title": "Null location", "level": "Xion", "location": None, "types": ["Document"]},
        {"id": 994, "title": "Numbered location", "level": "Xion", "location": 7, "types": ["Document"]},
        "not an entry",
    ]), encoding="utf-8")
    folder = seed / "walkthroughs" / "side-quests"
    folder.mkdir()
    (folder / "1-a.json").write_text(json.dumps(["not a walkthrough"]), encoding="utf-8")
    (folder / "2-b.json").write_text(json.dumps({
        "title": "B", "mission_type": ["side-quest"], "slug": "b", "content": "text", "objectives": "o",
    }), encoding="utf-8")
    (folder / "3-c.json").write_text(json.dumps({"title": "C", "content": 5, "rewards": True}), encoding="utf-8")
    assert check_links(seed) is True
    assert capsys.readouterr().out == ""


# ── The seeders ──────────────────────────────────────────────────────────────

SEEDERS = pytest.mark.parametrize("seeder", [seed_walkthroughs, seed_collectibles],
                                  ids=["walkthroughs", "collectibles"])


@SEEDERS
def test_both_check_modes_refuse_a_walkthrough_link_a_renamed_location_broke(seeder, tmp_path, monkeypatch, capsys):
    # The collectibles edit is what breaks it, so the collectible check reads the walkthroughs too.
    renamed = [{**e, "location": "Salon Gwen"} if e["location"] == "Gwen Hair Salon" else e for e in ENTRIES]
    _tree(tmp_path / "seed-data", entries=renamed, walkthrough_text="[[levels/xion#gwen-hair-salon|the salon]]")
    monkeypatch.setattr(seeder, "project_root", tmp_path)
    assert seeder.check_main() == 1
    assert "no section or card #gwen-hair-salon on levels/xion" in capsys.readouterr().out


@SEEDERS
def test_both_check_modes_refuse_a_description_link_that_lands_on_nothing(seeder, tmp_path, monkeypatch, capsys):
    broken = [{**ENTRIES[0], "description": "[[levels/xion#collectible-9999|x]]", "images": []}]
    _tree(tmp_path / "seed-data", entries=ENTRIES[1:] + broken)
    monkeypatch.setattr(seeder, "project_root", tmp_path)
    assert seeder.check_main() == 1
    assert "no card #collectible-9999 on levels/xion: no entry has id 9999" in capsys.readouterr().out


@SEEDERS
def test_both_check_modes_refuse_type_and_walkthrough_links_that_land_on_nothing(seeder, tmp_path, monkeypatch, capsys):
    broken = [{**ENTRIES[0], "images": [], "description":
               "[[collectibles/documents#plastic-heart|x]] and [[walkthroughs/main-story/xion#objectives|y]]"}]
    _tree(tmp_path / "seed-data", entries=ENTRIES[1:] + broken, walkthrough=XION)
    monkeypatch.setattr(seeder, "project_root", tmp_path)
    assert seeder.check_main() == 1
    out = capsys.readouterr().out
    assert "no level, section, or card #plastic-heart on collectibles/documents (closest: #plastic-hearts-vol-5)" in out
    assert "no walkthrough page walkthroughs/main-story/xion (closest: walkthroughs/main-story/xion-the-last-remaining-city)" in out


def _calls(node, name):
    return [call for call in ast.walk(node) if isinstance(call, ast.Call)
            and name in (getattr(call.func, "id", None), getattr(call.func, "attr", None))]


@pytest.mark.parametrize("seeder", ["seed_walkthroughs.py", "seed_collectibles.py"])
def test_only_check_main_calls_the_link_check(seeder):
    # A dev seed accepts a draft's link to a section still to come, as it accepts [VERIFY].
    tree = ast.parse((SCRIPTS / "db" / seeder).read_text(encoding="utf-8"))
    check_main = next(node for node in ast.walk(tree)
                      if isinstance(node, ast.FunctionDef) and node.name == "check_main")
    assert _calls(check_main, "check_links")
    assert len(_calls(tree, "check_links")) == len(_calls(check_main, "check_links"))
