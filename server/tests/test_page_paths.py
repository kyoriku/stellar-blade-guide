"""The page path rules (app/core/page_paths.py): one copy, read by the bot filter, seo_head
and the seed check's served_as_written, which says why the site wouldn't open a page path as
written. The bot filter's and seo_head's own tests pin how they answer each rule."""
import pytest

from app.core import page_paths
from app.core.page_paths import served_as_written

PROBE = "starts as a probe for another kind of site does, which the site refuses"
SHAPE = ("holds something other than lowercase letters, digits and hyphens between single "
         "slashes, which the site refuses")
CAPITAL = "holds a capital, which the site redirects to its lowercase spelling"
UNPRINTABLE = "holds a character that isn't printable text, which the site answers with its 404 page"


@pytest.mark.parametrize("path, why", [
    ("/walkthroughs/fishing/all-fish", None),
    ("/levels/eidos-7", None),
    ("/walkthroughs/fishing/all-fish/", None),
    ("/walkthroughs/fishing/All-Fish", CAPITAL),
    ("/walkthroughs/fishing/all_fish", SHAPE),
    ("/walkthroughs/fishing/all fish", SHAPE),
    ("/walkthroughs/fishing/caf" + chr(0xE9), SHAPE),
    ("/walkthroughs/fishing/aaron's-journal", SHAPE),
    ("/walkthroughs/fishing/all-fish.json", SHAPE),
    ("/walkthroughs/fishing//all-fish", SHAPE),
    ("/walkthroughs/fishing/all" + chr(0xA) + "fish", UNPRINTABLE),
    ("/walkthroughs/fishing/all" + chr(0x200B) + "fish", UNPRINTABLE),
    ("/wp-admin/x", PROBE),
    ("/docs/x", PROBE),
    ("/walkthroughs/fishing/" + "a" * 600, f"is over {page_paths.MAX_PATH_LENGTH} characters, which the site refuses"),
])
def test_served_as_written(path, why):
    assert served_as_written(path) == why


def test_the_bot_filter_and_seo_head_call_these_rules():
    # One copy: neither module keeps a pattern or a prefix list of its own.
    from app import seo_head
    from app.middleware import bot_filter
    for name in ("is_probe", "too_long", "page_shaped", "normalize_path"):
        assert getattr(bot_filter, name) is getattr(page_paths, name)
    assert seo_head.lowercase_page_path is page_paths.lowercase_page_path
    for module in (bot_filter, seo_head):
        assert not hasattr(module, "BOT_SIGNATURES") and not hasattr(module, "SPA_SAFE_PATH")
        assert not hasattr(module, "_PAGE_PATH") and not hasattr(module, "_CAPITAL")
