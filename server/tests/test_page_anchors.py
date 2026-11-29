"""The level page anchors both seeders' --check compute from the seed files, and its check of
every level wikilink (scripts/db/page_anchors.py). The ids twin the client's builders, so the
tables here match client/src/utils/slugify.test.ts and pageAnchors.test.ts row for row, and the
client lines they mirror are read from the files. Fixture trees stand in for the seed data."""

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
    check_level_links, collectible_texts, level_card_id, level_link_problem, level_pages,
    level_section_id, level_slug, slugify_place, walkthrough_texts, wikilinks,
)

CLIENT = Path(__file__).resolve().parents[2] / "client" / "src"
SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
APOSTROPHE = chr(0x2019)
EN_DASH = chr(0x2013)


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


# ── The check, on fixture trees ──────────────────────────────────────────────

def _tree(tmp_path, entries=ENTRIES, walkthrough_text="Go.", rewards=None):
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
        "rewards": rewards or [],
    }), encoding="utf-8")
    return tmp_path


def test_the_check_passes_links_that_land(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text="[[levels/xion|Xion]], [[levels/xion#gwen-hair-salon|the salon]]",
                 rewards=["[[levels/xion#collectible-997|Light of the Colony]]"])
    assert check_level_links(seed) is True
    assert capsys.readouterr().out == ""


def test_the_check_names_the_walkthrough_its_file_the_link_and_why(tmp_path, capsys):
    seed = _tree(tmp_path, walkthrough_text="See [[levels/xion#gwen-hair-saloon|the salon]].",
                 rewards=["[[levels/xoin|Xion]]"])
    assert check_level_links(seed) is False
    lines = capsys.readouterr().out.splitlines()
    assert lines[0] == ("\033[31m✗ Xion, the Last Remaining City (walkthroughs/main-story/3-xion.json): "
                        "[[levels/xion#gwen-hair-saloon|the salon]]: no section or card #gwen-hair-saloon "
                        "on levels/xion (closest: #gwen-hair-salon)\033[0m")
    assert lines[1].endswith("[[levels/xoin|Xion]]: no level page levels/xoin (closest: levels/xion)\033[0m")
    assert lines[2] == page_anchors.RULE
    # The last line is what prod_seed.py's [FAILED] line shows.
    assert lines[3] == ("\033[31m✗ 2 level links land on nothing (listed above). Fix the links, commit, "
                        "then seed prod.\033[0m")


def test_the_check_names_the_entry_and_reads_only_text_descriptions(tmp_path, capsys):
    entries = ENTRIES + [
        {"id": 915, "title": "The Machinetta Americano", "level": "Xion", "location": "Gwen Hair Salon",
         "description": "Near [[levels/xion#collectible-697|Hidden Path Supply Camp]]."},
        {"id": 916, "title": "Help Wanted", "level": "Xion", "location": "Gwen Hair Salon",
         "description": {"type": "list", "items": ["[[levels/xoin|Xion]]"]}},
    ]
    seed = _tree(tmp_path, entries=entries)
    assert check_level_links(seed) is False
    out = capsys.readouterr().out
    assert ("✗ The Machinetta Americano [915] (collectibles/xion/gwen-hair-salon.json): "
            "[[levels/xion#collectible-697|Hidden Path Supply Camp]]: no card #collectible-697 on levels/xion: "
            "Hidden Path Supply Camp [697] is on levels/wasteland") in out
    assert "Help Wanted" not in out
    assert "1 level link lands on nothing" in out


def test_the_check_reads_walkthroughs_in_nested_folders(tmp_path, capsys):
    seed = _tree(tmp_path)
    folder = seed / "walkthroughs" / "dlc" / "nier"
    folder.mkdir(parents=True)
    (folder / "1-x.json").write_text(json.dumps({
        "title": "A DLC walkthrough", "content": [{"order": 1, "text": "[[levels/xoin|Xion]]"}],
    }), encoding="utf-8")
    assert check_level_links(seed) is False
    assert "A DLC walkthrough (walkthroughs/dlc/nier/1-x.json)" in capsys.readouterr().out


def test_a_renamed_location_fails_the_links_to_its_old_name(tmp_path, capsys):
    text = "[[levels/xion#gwen-hair-salon|the salon]]"
    assert check_level_links(_tree(tmp_path / "before", walkthrough_text=text)) is True
    renamed = [{**e, "location": "Salon Gwen"} if e["location"] == "Gwen Hair Salon" else e for e in ENTRIES]
    assert check_level_links(_tree(tmp_path / "after", entries=renamed, walkthrough_text=text)) is False
    assert "its sections are lyles-general-store, salon-gwen" in capsys.readouterr().out


def test_a_seed_file_the_check_cannot_read_fails_it(tmp_path, capsys):
    seed = _tree(tmp_path)
    (seed / "collectibles" / "xion" / "broken.json").write_text("[{", encoding="utf-8")
    assert check_level_links(seed) is False
    assert "collectibles/xion/broken.json: not valid JSON" in capsys.readouterr().out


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


def _calls(node, name):
    return [call for call in ast.walk(node) if isinstance(call, ast.Call)
            and name in (getattr(call.func, "id", None), getattr(call.func, "attr", None))]


@pytest.mark.parametrize("seeder", ["seed_walkthroughs.py", "seed_collectibles.py"])
def test_only_check_main_calls_the_level_link_check(seeder):
    # A dev seed accepts a draft's link to a section still to come, as it accepts [VERIFY].
    tree = ast.parse((SCRIPTS / "db" / seeder).read_text(encoding="utf-8"))
    check_main = next(node for node in ast.walk(tree)
                      if isinstance(node, ast.FunctionDef) and node.name == "check_main")
    assert _calls(check_main, "check_level_links")
    assert len(_calls(tree, "check_level_links")) == len(_calls(check_main, "check_level_links"))
