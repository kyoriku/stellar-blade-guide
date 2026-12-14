"""SPA head-injection tests (app/seo_head.py).

Follows the house pattern: a bare per-test FastAPI app built through
register_spa() with a tmp_path dist (the factory seam that makes the module
testable without a real client build), fakeredis via the autouse conftest
patch, and a hand-created SQLite walkthroughs table for the dynamic branch.
app.main is deliberately not imported.
"""
import html
import json
import logging
import os
import shutil
import subprocess
from pathlib import Path

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import app.seo_head as seo_head
from app.core import page_paths
from app.core.cache import get_cache, set_cache
from app.middleware.bot_filter import add_bot_filter_middleware
from app.middleware.security_headers import add_security_headers_middleware
from app.models.walkthroughs import Walkthrough as WalkthroughModel
from app.routers.walkthroughs import _serialize_full
from app.seo_head import MARKER, register_spa

SEO = json.load(open(seo_head.SEO_JSON_PATH, encoding='utf-8'))
SUFFIX = ' | Stellar Blade Guide'

SHELL = (
    '<!doctype html>\n<html>\n<head>\n'
    '  <meta charset="UTF-8" />\n'
    f'  {MARKER}\n'
    '</head>\n<body><main id="root"></main></body>\n</html>\n'
)

BOSS_BLOCK = {"order": 1, "text": "Fight", "is_boss": True, "images": []}
PLAIN_BLOCK = {"order": 1, "text": "Walk", "is_boss": False, "images": []}
IMAGE_BLOCK = {
    "order": 2, "text": "Look", "is_boss": False,
    "images": [{"url": "https://img.stellarbladeguide.com/stellar-blade/walkthroughs/x/shot.webp",
                "alt": "shot", "order": 1}],
}


def make_dist(tmp_path, marker=True):
    dist = tmp_path / 'dist'
    dist.mkdir()
    (dist / 'index.html').write_text(SHELL if marker else SHELL.replace(f'  {MARKER}\n', ''), encoding='utf-8')
    (dist / 'robots.txt').write_text('User-agent: *\n', encoding='utf-8')
    return dist


def make_app(dist, reload_shell=False):
    app = FastAPI()
    register_spa(app, str(dist), reload_shell=reload_shell)
    return app


@pytest_asyncio.fixture
async def client(tmp_path):
    async with AsyncClient(transport=ASGITransport(app=make_app(make_dist(tmp_path))),
                           base_url="http://test") as c:
        yield c


# --- walkthrough DB plumbing (JSONB has no SQLite visitor; hand-create) -----

@pytest_asyncio.fixture
async def walkthrough_session_factory(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.execute(text("""
            CREATE TABLE walkthroughs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug VARCHAR(150) NOT NULL UNIQUE,
                title VARCHAR(255) NOT NULL,
                subtitle VARCHAR(255),
                level VARCHAR(100),
                mission_type VARCHAR(50) NOT NULL,
                objectives JSON,
                content JSON NOT NULL,
                display_order INTEGER NOT NULL,
                thumbnail_url VARCHAR(255),
                rewards JSON,
                available_after VARCHAR(255)
            )
        """))
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(seo_head, "AsyncSessionLocal", factory)
    yield factory
    await engine.dispose()


class _RaisingSession:
    """Session factory stand-in proving a code path never touches the DB."""

    def __call__(self):
        raise AssertionError("DB was touched")


async def seed_walkthrough(factory, *, slug, title, mission_type="main-story",
                           level=None, thumbnail_url=None, content=None):
    async with factory() as session:
        w = WalkthroughModel(
            slug=slug, title=title, mission_type=mission_type, level=level,
            thumbnail_url=thumbnail_url, content=content or [PLAIN_BLOCK],
            display_order=1,
        )
        session.add(w)
        await session.commit()
        await session.refresh(w)
        return w


# --- static heads ------------------------------------------------------------

async def test_level_page_head(client):
    r = await client.get('/levels/great-desert')
    assert r.status_code == 200
    assert f'<title data-seo="server">All 188 Great Desert Collectibles{SUFFIX}</title>' in r.text
    expected = SEO['levels']['great-desert']['description'].replace('&', '&amp;').replace("'", '&#x27;')
    assert f'name="description" content="{expected}"' in r.text
    assert 'href="https://stellarbladeguide.com/levels/great-desert"' in r.text


async def test_type_page_head(client):
    r = await client.get('/collectibles/passcodes')
    assert r.status_code == 200
    assert f'<title data-seo="server">All 26 Passcode Locations{SUFFIX}</title>' in r.text
    assert SEO['types']['collectibles']['passcodes']['description'] in r.text


# The client keeps a page's filters in its query; the page stays one URL.
@pytest.mark.parametrize('path, query', [
    ('/levels/great-desert', '?cycle=ng-plus'),
    ('/collectibles/documents', '?subtype=log-data&sort=a-z'),
])
async def test_filters_in_the_query_keep_the_bare_canonical(client, path, query):
    r = await client.get(path + query)
    assert r.status_code == 200
    assert f'rel="canonical" href="https://stellarbladeguide.com{path}"' in r.text
    assert f'property="og:url" content="https://stellarbladeguide.com{path}"' in r.text


async def test_home_head(client):
    r = await client.get('/')
    assert r.status_code == 200
    # Empty title in the JSON means the bare site name, no suffix.
    assert '<title data-seo="server">Stellar Blade Guide</title>' in r.text
    assert 'href="https://stellarbladeguide.com/"' in r.text


async def test_index_and_pages_heads(client):
    r = await client.get('/walkthroughs')
    escaped_title = SEO['index']['/walkthroughs']['title'].replace('&', '&amp;')
    assert f'<title data-seo="server">{escaped_title}{SUFFIX}</title>' in r.text
    r = await client.get('/blood-rain')
    assert 'property="og:type" content="article"' in r.text
    assert '-w1200.webp' in r.text  # blood-rain hero runs through the og transform


async def test_walkthrough_list_head_uses_countless_variant(client):
    r = await client.get('/walkthroughs/main-story')
    assert f'<title data-seo="server">Main Story Walkthroughs{SUFFIX}</title>' in r.text
    assert 'Complete Main Story walkthroughs for Stellar Blade. Detailed guides' in r.text


async def test_fishing_list_head_uses_its_seo_json_copy(client):
    e = SEO['walkthroughTypes']['fishing']
    r = await client.get('/walkthroughs/fishing')
    assert f'<title data-seo="server">{html.escape(e["title"])}{SUFFIX}</title>' in r.text
    assert f'name="description" content="{html.escape(e["description"])}"' in r.text
    assert 'href="https://stellarbladeguide.com/walkthroughs/fishing"' in r.text


@pytest.mark.parametrize('slug', ['main-story', 'side-quests', 'bulletin-board-requests',
                                  'nier-dlc', 'nikke-dlc'])
async def test_other_walkthrough_lists_keep_the_generated_head(client, slug):
    entry = SEO['walkthroughTypes'][slug]
    # A category's own pages may carry copy (main story's EVE Protocol); its list head can't.
    assert not {'title', 'description', 'intro'} & set(entry)
    name = html.escape(entry['name'])
    r = await client.get(f'/walkthroughs/{slug}')
    assert f'<title data-seo="server">{name} Walkthroughs{SUFFIX}</title>' in r.text
    assert (f'name="description" content="Complete {name} walkthroughs for Stellar Blade. '
            'Detailed guides with step-by-step instructions and screenshots."') in r.text


async def test_escaping(client):
    r = await client.get('/cosmetics/nano-suits')
    assert f'All 130 Nano Suits &amp; How to Unlock{SUFFIX}' in r.text
    assert 'sort A–Z' in r.text  # en dash survives as UTF-8
    r = await client.get('/levels/great-desert')
    assert 'Stellar Blade&#x27;s second open region' in r.text


async def test_tag_order_and_splice(client):
    r = await client.get('/collectibles/passcodes')
    expected = seo_head.render_head(seo_head.resolve_static_head('/collectibles/passcodes'))
    assert expected in r.text
    for i, marker in enumerate(['<title', 'name="description"', 'rel="canonical"',
                                'og:type', 'og:title', 'og:description', 'og:url',
                                'og:image', 'og:site_name', 'twitter:card']):
        assert r.text.index(marker) < r.text.index('twitter:image'), marker
    assert r.text.count('data-seo="server"') == 13


async def test_cross_category_type_gets_404_head(client):
    # The client 404s /upgrades/passcodes (wrong category); the head must too.
    r = await client.get('/upgrades/passcodes')
    assert f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>' in r.text
    assert 'content="noindex, nofollow"' in r.text


async def test_unknown_path_mirrors_error_page(client):
    r = await client.get('/definitely-not-a-page')
    assert r.status_code == 200
    assert f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>' in r.text
    assert "doesn&#x27;t exist or has been moved." in r.text
    assert 'content="noindex, nofollow"' in r.text
    assert 'rel="canonical"' not in r.text
    assert 'og:url' not in r.text


async def test_hostile_path_never_reflected(client):
    hostile = '/%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E'
    r = await client.get(hostile)
    assert r.status_code == 200
    assert 'alert(1)' not in r.text
    assert '"><script>' not in r.text
    assert f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>' in r.text


async def test_noindex_routes(client):
    r = await client.get('/login')
    assert f'<title data-seo="server">Login{SUFFIX}</title>' in r.text
    assert 'content="noindex, nofollow"' in r.text
    r = await client.get('/admin')
    assert f'<title data-seo="server">Admin{SUFFIX}</title>' in r.text
    assert 'content="noindex, nofollow"' in r.text
    r = await client.get('/levels/nest')
    assert 'content="noindex, nofollow"' not in r.text


async def test_a_trailing_slash_alone_keeps_the_page_and_its_head(client):
    # Never redirected: a trailing slash alone isn't another spelling of a page path.
    r = await client.get('/levels/great-desert/')
    assert r.status_code == 200
    assert f'<title data-seo="server">All 188 Great Desert Collectibles{SUFFIX}</title>' in r.text
    assert 'href="https://stellarbladeguide.com/levels/great-desert"' in r.text


# --- walkthrough detail heads ------------------------------------------------

async def test_walkthrough_boss_head(client, walkthrough_session_factory):
    await seed_walkthrough(walkthrough_session_factory, slug='the-mission',
                           title="Orcal's Testimony", level='Xion', content=[BOSS_BLOCK])
    r = await client.get('/walkthroughs/main-story/the-mission')
    assert f'<title data-seo="server">Orcal&#x27;s Testimony Walkthrough{SUFFIX}</title>' in r.text
    assert 'walkthrough for Stellar Blade (Xion). Step-by-step guide with screenshots, tips, and boss strategies.' in r.text
    # Canonical is built from the matched type key + the row's slug.
    assert 'href="https://stellarbladeguide.com/walkthroughs/main-story/the-mission"' in r.text


async def test_walkthrough_no_boss_no_level(client, walkthrough_session_factory):
    await seed_walkthrough(walkthrough_session_factory, slug='calm-quest',
                           title='Calm Quest', mission_type='side-quest')
    r = await client.get('/walkthroughs/side-quests/calm-quest')
    assert f'<title data-seo="server">Calm Quest Walkthrough{SUFFIX}</title>' in r.text
    assert 'Calm Quest walkthrough for Stellar Blade. Step-by-step guide with screenshots and tips.' in r.text


async def test_walkthrough_og_image_sources(client, walkthrough_session_factory):
    await seed_walkthrough(
        walkthrough_session_factory, slug='with-thumb', title='With Thumb',
        thumbnail_url='https://img.stellarbladeguide.com/stellar-blade/walkthroughs/x/thumb.webp')
    r = await client.get('/walkthroughs/main-story/with-thumb')
    assert 'content="https://img.stellarbladeguide.com/stellar-blade/walkthroughs/x/thumb-w1200.webp"' in r.text

    await seed_walkthrough(walkthrough_session_factory, slug='content-img',
                           title='Content Img', content=[PLAIN_BLOCK, IMAGE_BLOCK])
    r = await client.get('/walkthroughs/main-story/content-img')
    assert 'content="https://img.stellarbladeguide.com/stellar-blade/walkthroughs/x/shot-w1200.webp"' in r.text

    await seed_walkthrough(walkthrough_session_factory, slug='no-img', title='No Img')
    r = await client.get('/walkthroughs/main-story/no-img')
    assert f'content="{SEO["site"]["defaultImage"]}"' in r.text  # default banner, raw


async def test_walkthrough_cache_hit_skips_db(client, monkeypatch):
    row = {**{k: None for k in ('subtitle', 'level', 'thumbnail_url', 'available_after',
                                'objectives', 'rewards')},
           'id': 1, 'slug': 'cached', 'title': 'Cached', 'mission_type': 'main-story',
           'display_order': 1, 'content': [PLAIN_BLOCK]}
    await set_cache('walkthrough:main-story:cached', row, ttl=60)
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get('/walkthroughs/main-story/cached')
    assert f'<title data-seo="server">Cached Walkthrough{SUFFIX}</title>' in r.text


@pytest.mark.parametrize('kind, wid, slug, title', [
    ('fishing', 501, 'fishing-overview', 'Fishing Overview'), ('fishing', 502, 'all-fish', 'All Fish'),
    ('fishing', 503, 'fishing-spots', 'Fishing Spots'), ('fishing', 504, 'bait-and-fishing-data', 'Bait and Fishing Data'),
    ('main-story', 15, 'eve-protocol', 'EVE Protocol')])
async def test_page_seo_replaces_the_generated_walkthrough_head(client, monkeypatch, kind, wid, slug, title):
    page = SEO['walkthroughTypes'][kind]['pages'][slug]
    row = {**{k: None for k in ('subtitle', 'level', 'thumbnail_url', 'available_after',
                                'objectives', 'rewards')},
           'id': wid, 'slug': slug, 'title': title, 'mission_type': kind,
           'display_order': wid, 'content': [PLAIN_BLOCK]}
    await set_cache(f'walkthrough:{kind}:{slug}', row, ttl=60)
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get(f'/walkthroughs/{kind}/{slug}')
    assert f'<title data-seo="server">{html.escape(page["title"])}{SUFFIX}</title>' in r.text
    assert f'name="description" content="{html.escape(page["description"])}"' in r.text
    assert f'{title} Walkthrough' not in r.text
    assert f'href="https://stellarbladeguide.com/walkthroughs/{kind}/{slug}"' in r.text


async def test_walkthrough_cache_write_matches_api_shape(client, walkthrough_session_factory):
    row = await seed_walkthrough(walkthrough_session_factory, slug='warm-me', title='Warm Me')
    await client.get('/walkthroughs/main-story/warm-me')
    cached = await get_cache('walkthrough:main-story:warm-me')
    assert cached == _serialize_full(row)


async def test_walkthrough_negative_cache(client, walkthrough_session_factory, monkeypatch):
    r = await client.get('/walkthroughs/main-story/never-existed')
    assert f'404 Page Not Found{SUFFIX}' in r.text
    assert await get_cache('walkthrough:miss:main-story:never-existed')
    # Second request is served from the miss key — the DB must not be touched.
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get('/walkthroughs/main-story/never-existed')
    assert f'404 Page Not Found{SUFFIX}' in r.text


async def test_db_failure_serves_loading_variant_and_no_miss_key(client, monkeypatch):
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get('/walkthroughs/main-story/some-mission')
    assert r.status_code == 200
    assert f'<title data-seo="server">Main Story Walkthrough{SUFFIX}</title>' in r.text
    assert 'Main Story walkthrough for Stellar Blade. Step-by-step guide with screenshots and tips.' in r.text
    # A failure must never negative-cache the slug.
    assert await get_cache('walkthrough:miss:main-story:some-mission') is None


async def test_db_failure_keeps_a_pages_own_copy_and_only_that_page(client, monkeypatch):
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    page = SEO['walkthroughTypes']['fishing']['pages']['all-fish']
    r = await client.get('/walkthroughs/fishing/all-fish')
    assert f'<title data-seo="server">{html.escape(page["title"])}{SUFFIX}</title>' in r.text
    assert f'name="description" content="{html.escape(page["description"])}"' in r.text
    # A page without its own copy keeps the category-name variant.
    r = await client.get('/walkthroughs/fishing/no-such-page')
    assert f'<title data-seo="server">Fishing Walkthrough{SUFFIX}</title>' in r.text


async def test_unknown_type_gate(client, monkeypatch):
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    # Prod (DEBUG off): unknown mission types never reach the DB.
    monkeypatch.setattr(seo_head.settings, 'DEBUG', False)
    r = await client.get('/walkthroughs/bogus-type/foo')
    assert f'404 Page Not Found{SUFFIX}' in r.text
    # DEBUG bypass (the e2e fixture type): the lookup runs; with the DB down it
    # degrades to the loading-variant head with a title-cased type name.
    monkeypatch.setattr(seo_head.settings, 'DEBUG', True)
    r = await client.get('/walkthroughs/bogus-type/foo')
    assert f'<title data-seo="server">Bogus Type Walkthrough{SUFFIX}</title>' in r.text
    assert 'rel="canonical"' not in r.text  # unknown type: no canonical, ever


async def test_a_failed_head_lookup_logs_its_segments_cleaned_and_the_error_by_name(client, monkeypatch, caplog):
    """The lookup's failure path logs the page's two segments cleaned like any value from
    a request (in production the bot filter keeps them to [a-z0-9-] anyway) and the
    error by exc_text with its frames, never a raw traceback."""
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    caplog.set_level(logging.WARNING, logger=seo_head.logger.name)

    r = await client.get('/walkthroughs/main-story/jane@example.com')

    assert r.status_code == 200
    (record,) = [rec for rec in caplog.records if rec.name == seo_head.logger.name]
    assert record.exc_info is None
    first, frames = record.getMessage().split('\n', 1)
    assert first == ('seo head lookup failed for main-story/[email]; serving the loading-variant head: '
                     'AssertionError: DB was touched')
    assert frames.startswith('Traceback (most recent call last):\n')
    assert 'jane' not in record.getMessage()


# --- one spelling per page -----------------------------------------------------
# Every page path is lowercase, so a page path with capitals is a permanent redirect to its
# lowercase spelling, and a walkthrough page reached by another spelling of its type
# (side-quest for side-quests) goes to the navigation's: one hop, on spelling alone.

# The Kelvin sign, which lower() turns into k.
KELVIN = '\u212a'


# Row for row with client/src/utils/lowercasePath.test.ts. Paths come decoded here, as uvicorn
# hands them over, so the client's /levels/%45idos-7 and /LEVELS%2Feidos-7 are rows 7 and 8.
@pytest.mark.parametrize('path, expected', [
    ('/UPGRADES/weapon-cores', '/upgrades/weapon-cores'),
    ('/upgrades/WEAPON-CORES', '/upgrades/weapon-cores'),
    ('/Levels/Eidos-7', '/levels/eidos-7'),
    ('/LEVELS/', '/levels'),
    ('/LEVELS//', '/levels'),
    ('/APIS/x', '/apis/x'),
    ('/levels/Eidos-7', '/levels/eidos-7'),
    ('/LEVELS/eidos-7', '/levels/eidos-7'),
    ('/levels/eidos-7', None),
    ('/levels/eidos-7/', None),
    ('/', None),
    ('/API/levels', None),
    ('/Api', None),
    ('/ROBOTS.TXT', None),
    ('/Levels/Eidos_7', None),
    ('//LEVELS', None),
    ('/LEVELS//eidos-7', None),
    (f'/walkthroughs/ni{KELVIN}{KELVIN}e-dlc', None),
    (f'/Walkthroughs/ni{KELVIN}{KELVIN}e-dlc', None),
    ('/Levels/%', None),
])
def test_lowercase_page_path_matches_the_client(path, expected):
    assert seo_head.lowercase_page_path(path) == expected


CLIENT_RULE = Path(__file__).resolve().parents[2] / 'client' / 'src' / 'utils' / 'lowercasePath.ts'


def test_the_client_mirrors_the_page_path_rule():
    # A missing file or a changed line fails here; nothing is skipped.
    lines = CLIENT_RULE.read_text(encoding='utf-8').splitlines()
    assert 'const PAGE_PATH = /^' + page_paths.PAGE_PATH.pattern.replace('/', '\\/') + '$/' in lines
    assert "    path = decodeURIComponent(pathname).replace(/\\/+$/, '')" in lines
    assert f"  if (!PAGE_PATH.test(path) || !/{page_paths.CAPITAL.pattern}/.test(path)) return null" in lines
    assert "  return lower === '/api' || lower.startsWith('/api/') ? null : lower" in lines


@pytest.mark.parametrize('path, location', [
    ('/UPGRADES/weapon-cores', '/upgrades/weapon-cores'),
    ('/upgrades/WEAPON-CORES', '/upgrades/weapon-cores'),
    ('/Levels/Great-Desert/', '/levels/great-desert'),
    ('/LEVELS', '/levels'),
    ('/PRIVACY', '/privacy'),
    ('/levels/%45idos-7', '/levels/eidos-7'),
    ('/RESET-PASSWORD?token=AbC', '/reset-password?token=AbC'),
    # Spelling, not knowledge: a cross-category or unknown page lowercases to its own 404.
    ('/UPGRADES/passcodes', '/upgrades/passcodes'),
    ('/NOT-A-PAGE', '/not-a-page'),
    ('/WALKTHROUGHS/MAIN-STORY/THE-MISSION', '/walkthroughs/main-story/the-mission'),
])
async def test_a_page_path_with_capitals_redirects_to_its_lowercase_spelling(client, monkeypatch, path, location):
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get(path)
    assert (r.status_code, r.headers['location']) == (301, location)
    assert 'data-seo' not in r.text
    r = await client.head(path)
    assert (r.status_code, r.headers['location']) == (301, location)


@pytest.mark.parametrize('path', [
    '/API/levels',                                    # never into the API
    '/ROBOTS.TXT',                                    # a file name keeps its exact case
    '/Levels/Eidos_7',                                # not letters, digits and hyphens
    '/walkthroughs/ni%E2%84%AA%E2%84%AAe-dlc',        # the Kelvin sign, which lower() turns into k
    '/Walkthroughs/ni%E2%84%AA%E2%84%AAe-dlc',        # and beside a capital
    '/wal%E2%84%AAthroughs/main-storys/the-mission',  # and in the first segment
])
async def test_a_path_that_is_not_a_page_path_keeps_its_spelling(client, path):
    r = await client.get(path)
    assert r.status_code == 200
    assert f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>' in r.text


async def test_a_redirect_is_no_store(tmp_path):
    # Through the real headers middleware: no cache may keep a spelling's redirect.
    app = make_app(make_dist(tmp_path))
    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        for path in ('/UPGRADES/weapon-cores', '/walkthroughs/side-quest'):
            r = await c.get(path)
            assert (r.status_code, r.headers['cache-control']) == (301, 'no-store'), path


async def test_a_page_path_with_capitals_gets_through_the_bot_filter(tmp_path, monkeypatch):
    # Production runs the bot filter first; it must let a page path with capitals reach the 301.
    monkeypatch.setattr(seo_head.settings, 'DEBUG', False)
    app = make_app(make_dist(tmp_path))
    add_bot_filter_middleware(app)
    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        r = await c.get('/UPGRADES/Weapon-Cores')
        assert (r.status_code, r.headers.get('location'), r.headers['cache-control']) == (
            301, '/upgrades/weapon-cores', 'no-store')
        r = await c.get('/ROBOTS.TXT')  # a file name keeps its case: the bot filter's 404 page
        assert (r.status_code, r.headers.get('location'), r.headers['cache-control']) == (404, None, 'no-store')
        assert f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>' in r.text


async def test_other_type_spellings_redirect_to_the_navigation_spelling(client, monkeypatch):
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    for path, location in [
        ('/walkthroughs/side-quest/calm-quest', '/walkthroughs/side-quests/calm-quest'),
        ('/walkthroughs/side-quest/calm-quest/', '/walkthroughs/side-quests/calm-quest'),
        ('/Walkthroughs/side-quest/calm-quest', '/walkthroughs/side-quests/calm-quest'),
        ('/walkthroughs/side-quest', '/walkthroughs/side-quests'),
        ('/walkthroughs/main-storys/the-mission', '/walkthroughs/main-story/the-mission'),
        ('/walkthroughs/side-quest/calm-quest?ref=share', '/walkthroughs/side-quests/calm-quest?ref=share'),
        # The query as sent, even when the slug holds an escaped ? or #.
        ('/walkthroughs/side-quest/a%3Fb?ref=1', '/walkthroughs/side-quests/a%3Fb?ref=1'),
        ('/walkthroughs/side-quest/a%23b?ref=1', '/walkthroughs/side-quests/a%23b?ref=1'),
        # Capitals and the type's spelling in the same hop, the slug included.
        ('/WALKTHROUGHS/SIDE-QUEST/CALM-QUEST', '/walkthroughs/side-quests/calm-quest'),
        ('/walkthroughs/Side-Quest/calm-quest', '/walkthroughs/side-quests/calm-quest'),
        ('/walkthroughs/side-quest/CALM-QUEST', '/walkthroughs/side-quests/calm-quest'),
    ]:
        r = await client.get(path)
        assert (r.status_code, r.headers['location']) == (301, location), path
        # Never a second hop.
        target, _, query = location.partition('?')
        assert seo_head.canonical_page_path(target[1:], query) is None, location
    r = await client.head('/walkthroughs/side-quest/calm-quest')
    assert (r.status_code, r.headers['location']) == (301, '/walkthroughs/side-quests/calm-quest')


async def test_navigation_spelling_and_other_types_are_not_redirected(client, monkeypatch):
    monkeypatch.setattr(seo_head.settings, 'DEBUG', False)
    monkeypatch.setattr(seo_head, 'AsyncSessionLocal', _RaisingSession())
    r = await client.get('/walkthroughs/side-quests')
    assert r.status_code == 200
    r = await client.get('/walkthroughs/bogus-type/foo')
    assert r.status_code == 200


# --- response mechanics ------------------------------------------------------

async def test_etag_and_304(client):
    r1 = await client.get('/levels/nest')
    r2 = await client.get('/levels/nest')
    etag = r1.headers['etag']
    assert etag == r2.headers['etag']
    other = await client.get('/levels/xion')
    assert other.headers['etag'] != etag

    r = await client.get('/levels/nest', headers={'If-None-Match': etag})
    assert r.status_code == 304
    assert r.headers['etag'] == etag
    r = await client.get('/levels/nest', headers={'If-None-Match': f'W/{etag}'})
    assert r.status_code == 304
    r = await client.get('/levels/nest', headers={'If-None-Match': '"nope"'})
    assert r.status_code == 200


async def test_head_method(client):
    get = await client.get('/levels/nest')
    head = await client.request('HEAD', '/levels/nest')
    assert head.status_code == 200
    assert head.headers['etag'] == get.headers['etag']
    assert head.headers['content-length'] == get.headers['content-length']
    assert head.content == b''


async def test_marker_absent_serves_legacy_shell(tmp_path):
    dist = make_dist(tmp_path, marker=False)
    async with AsyncClient(transport=ASGITransport(app=make_app(dist)),
                           base_url="http://test") as c:
        r = await c.get('/levels/great-desert')
        assert r.status_code == 200
        assert 'data-seo' not in r.text


async def test_reload_shell_rereads_per_request(tmp_path):
    dist = make_dist(tmp_path)
    async with AsyncClient(transport=ASGITransport(app=make_app(dist, reload_shell=True)),
                           base_url="http://test") as c:
        r1 = await c.get('/levels/nest')
        assert 'rebuilt-shell' not in r1.text
        (dist / 'index.html').write_text(SHELL.replace('<main id="root">', '<main id="root" data-x="rebuilt-shell">'),
                                         encoding='utf-8')
        r2 = await c.get('/levels/nest')
        assert 'rebuilt-shell' in r2.text
        assert 'data-seo="server"' in r2.text


async def test_api_paths_still_404(client):
    r = await client.get('/api/nope')
    assert r.status_code == 404
    assert 'data-seo' not in r.text


async def test_real_files_bypass_injection(client):
    r = await client.get('/robots.txt')
    assert r.status_code == 200
    assert r.text == 'User-agent: *\n'


# --- files from another build --------------------------------------------------

JS, CSS = 'index-7yxlAZ1J.js', 'index-CC38_f9S.css'  # a real build's names
OLD_JS, OLD_CSS = 'index-CIMew_gD.js', 'index-CLa771vW.css'  # the build before it


def make_build(tmp_path, *, js=JS, css=CSS, files=None):
    """A dist whose shell names its files as Vite writes them."""
    dist = make_dist(tmp_path)
    tags = (f'  <script type="module" crossorigin src="/assets/{js}"></script>\n'
            f'  <link rel="stylesheet" crossorigin href="/assets/{css}">\n')
    (dist / 'index.html').write_text(SHELL.replace('</head>', tags + '</head>'), encoding='utf-8')
    (dist / 'assets' / 'favicon').mkdir(parents=True)
    (dist / 'assets' / 'favicon' / 'favicon.svg').write_text('<svg/>', encoding='utf-8')
    for name in (js, css) if files is None else files:
        (dist / 'assets' / name).write_text(f'/* {name} */', encoding='utf-8')
    return dist


def production_app(dist, monkeypatch, **kwargs):
    # The bot filter runs in production and must let /assets/ through.
    monkeypatch.setattr(seo_head.settings, 'DEBUG', False)
    app = make_app(dist, **kwargs)
    add_bot_filter_middleware(app)
    add_security_headers_middleware(app)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def answer(r):
    return r.status_code, r.headers.get('location'), r.headers.get('cache-control')


@pytest.mark.parametrize('method', ['GET', 'HEAD'])
async def test_another_builds_entry_script_gets_the_reload_script(tmp_path, monkeypatch, method):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.request(method, f'/assets/{OLD_JS}')
        # no-store, kept through security_headers: a rollback makes the name this build's again.
        assert answer(r) == (200, None, 'no-store')
        assert r.headers['content-type'] == 'text/javascript; charset=utf-8'
        if method == 'GET':
            assert r.text == seo_head.RELOAD_SCRIPT


@pytest.mark.parametrize('method', ['GET', 'HEAD'])
async def test_another_builds_stylesheet_goes_to_this_builds(tmp_path, monkeypatch, method):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.request(method, f'/assets/{OLD_CSS}')
        assert answer(r) == (302, f'/assets/{CSS}', 'no-store')
        r = await c.request(method, r.headers['location'])
        assert answer(r) == (200, None, 'public, max-age=31536000, immutable')
        assert r.content == (b'' if method == 'HEAD' else f'/* {CSS} */'.encode())


async def test_this_builds_entry_files_stay_immutable(tmp_path, monkeypatch):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        for name in (JS, CSS):
            assert answer(await c.get(f'/assets/{name}')) == (200, None, 'public, max-age=31536000, immutable'), name


async def test_the_favicons_get_six_hours(tmp_path, monkeypatch):
    # Their names carry no hash, so a year's immutable would keep a changed icon from returning visitors.
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.get('/assets/favicon/favicon.svg')
        assert answer(r) == (200, None, 'public, max-age=21600')
        assert answer(await c.head('/assets/favicon/favicon.svg')) == (200, None, 'public, max-age=21600')
        again = await c.get('/assets/favicon/favicon.svg', headers={'If-None-Match': r.headers['etag']})
        assert answer(again) == (304, None, 'public, max-age=21600')


async def test_the_reload_script_keeps_its_no_store_under_the_favicons(tmp_path, monkeypatch):
    # An escaped dot segment under /assets/favicon/ still reaches the reload script: its own no-store wins.
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.get(f'/assets/favicon/%2E%2E/{OLD_JS}')
        assert answer(r) == (200, None, 'no-store')
        assert r.text == seo_head.RELOAD_SCRIPT


# A hash can hold - and _ anywhere, first and last included; the four scripts are older builds' real names.
@pytest.mark.parametrize('name', ['index--9aK0GB5.js', 'index-B2104NP-.js', 'index-DJZjP-KI.js', 'index-0y4aRIg_.js',
                                  'index-_x9-Kq2Z.css', 'index-Ab-cd_E-.css'])
async def test_every_hash_spelling_gets_its_answer(tmp_path, monkeypatch, name):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        expected = (200, None, 'no-store') if name.endswith('.js') else (302, f'/assets/{CSS}', 'no-store')
        assert answer(await c.get(f'/assets/{name}')) == expected


async def test_a_query_string_changes_nothing(tmp_path, monkeypatch):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.get(f'/assets/{OLD_JS}?v=1')
        assert (answer(r), r.text) == ((200, None, 'no-store'), seo_head.RELOAD_SCRIPT)
        assert answer(await c.get(f'/assets/{OLD_CSS}?v=1')) == (302, f'/assets/{CSS}', 'no-store')


@pytest.mark.parametrize('name', [
    'index.js', 'index-CIMew_g.js', 'index-CIMew_gD1.js', 'index-CIMew_g!.js',  # no hash, 7, 9, a stray mark
    'index-CIMew_gD.mjs', 'index-CIMew_gD.js.map', 'index-CIMew_gD.JS', 'Index-CIMew_gD.js',
    'index-CIMew_gD.png', 'vendor-CIMew_gD.js', 'favicon/index-CIMew_gD.js', 'favicon/missing.svg',
])
async def test_other_missing_files_keep_their_404(tmp_path, monkeypatch, name):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        assert answer(await c.get(f'/assets/{name}')) == (404, None, 'no-store')


async def test_other_methods_keep_their_405(tmp_path, monkeypatch):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        for name in (OLD_JS, OLD_CSS):
            assert answer(await c.post(f'/assets/{name}'))[:2] == (405, None), name


async def test_nothing_answers_for_a_shell_naming_files_the_build_lacks(tmp_path, monkeypatch):
    # Never the reload script or a redirect for the shell's own names, so a broken build can't loop.
    async with production_app(make_build(tmp_path, files=()), monkeypatch) as c:
        for name in (OLD_JS, OLD_CSS, JS, CSS):
            assert answer(await c.get(f'/assets/{name}'))[:2] == (404, None), name


async def test_this_builds_file_gone_after_startup_is_a_404(tmp_path, monkeypatch):
    dist = make_build(tmp_path)
    async with production_app(dist, monkeypatch) as c:
        for name in (JS, CSS):
            (dist / 'assets' / name).rename(dist / 'assets' / f'{name}.moved')
            assert answer(await c.get(f'/assets/{name}'))[:2] == (404, None), name


async def test_a_shell_naming_no_files_answers_nothing(tmp_path, monkeypatch):
    dist = make_build(tmp_path)
    (dist / 'index.html').write_text(SHELL, encoding='utf-8')
    async with production_app(dist, monkeypatch) as c:
        for name in (OLD_JS, OLD_CSS):
            assert answer(await c.get(f'/assets/{name}'))[:2] == (404, None), name


async def test_a_missing_shell_in_debug_answers_nothing(tmp_path, monkeypatch):
    dist = make_build(tmp_path)
    (dist / 'index.html').rename(dist / 'index.html.moved')
    async with production_app(dist, monkeypatch, reload_shell=True) as c:
        for name in (OLD_JS, OLD_CSS):
            assert answer(await c.get(f'/assets/{name}'))[:2] == (404, None), name


@pytest.mark.parametrize('chunk', ['index-B1x2Y3z4.js', 'vendor-B1x2Y3z4.js'])
async def test_a_build_with_more_than_one_script_answers_no_script(tmp_path, monkeypatch, chunk):
    # With code splitting a running page's missing chunk could have an entry file's name.
    async with production_app(make_build(tmp_path, files=(JS, chunk, CSS)), monkeypatch) as c:
        assert answer(await c.get(f'/assets/{OLD_JS}'))[:2] == (404, None)
        assert answer(await c.get(f'/assets/{OLD_CSS}'))[:2] == (302, f'/assets/{CSS}')


async def test_a_build_with_more_than_one_stylesheet_answers_no_stylesheet(tmp_path, monkeypatch):
    async with production_app(make_build(tmp_path, files=(JS, CSS, 'Page-B1x2Y3z4.css')), monkeypatch) as c:
        assert answer(await c.get(f'/assets/{OLD_CSS}'))[:2] == (404, None)
        assert answer(await c.get(f'/assets/{OLD_JS}'))[:2] == (200, None)


def test_a_build_with_nothing_to_answer_with_says_so_at_startup(tmp_path, caplog):
    make_app(make_build(tmp_path))
    assert not [r for r in caplog.records if r.name == 'app.seo_head']
    for folder, files, kind in (('chunks', (JS, 'index-B1x2Y3z4.js', CSS), 'entry script in'),
                                ('styles', (JS, CSS, 'Page-B1x2Y3z4.css'), 'entry stylesheet in')):
        caplog.clear()
        (tmp_path / folder).mkdir()
        make_app(make_build(tmp_path / folder, files=files))
        records = [r for r in caplog.records if r.name == 'app.seo_head']
        assert [r.levelname for r in records] == ['WARNING'], folder
        assert kind in records[0].getMessage() and 'older build' in records[0].getMessage(), folder


async def test_production_reads_the_names_once_and_debug_per_request(tmp_path, monkeypatch):
    next_js, next_css = 'index-Nx_9-q2W.js', 'index-Kp3_x-7Q.css'
    for reload_shell in (False, True):
        (tmp_path / str(reload_shell)).mkdir()
        dist = make_build(tmp_path / str(reload_shell))
        async with production_app(dist, monkeypatch, reload_shell=reload_shell) as c:
            assert answer(await c.get(f'/assets/{OLD_CSS}'))[:2] == (302, f'/assets/{CSS}')
            # A rebuild while the server runs, as in dev.
            for old, new in ((JS, next_js), (CSS, next_css)):
                (dist / 'assets' / old).rename(dist / 'assets' / new)
            (dist / 'index.html').write_text((dist / 'index.html').read_text(encoding='utf-8')
                                             .replace(JS, next_js).replace(CSS, next_css), encoding='utf-8')
            expected = ((200, None), (302, f'/assets/{next_css}')) if reload_shell else ((404, None), (404, None))
            assert (answer(await c.get(f'/assets/{JS}'))[:2],
                    answer(await c.get(f'/assets/{CSS}'))[:2]) == expected, reload_shell


# What the browser exposes on each kind of load, and how many reloads the script asks for there.
RELOAD_CASES = {
    'navigate': ({'entries': ['navigate']}, 1),
    'back_forward': ({'entries': ['back_forward']}, 1),
    'reload': ({'entries': ['reload']}, 0),
    'prerender': ({'entries': ['prerender']}, 1),
    'no entry, legacy navigate': ({'entries': [], 'legacy': 0}, 1),
    'no entry, legacy reload': ({'entries': [], 'legacy': 1}, 0),
    'no entry, legacy back_forward': ({'entries': [], 'legacy': 2}, 1),
    'legacy only, navigate': ({'legacy': 0}, 1),
    'legacy only, reload': ({'legacy': 1}, 0),
    'legacy only, back_forward': ({'legacy': 2}, 1),
    'neither': ({}, 1),
    'no performance': (None, 'threw'),
}

# Runs the script once per case as an old page does, as a module (strict, no top-level return),
# with stand-ins for performance and location.
RELOAD_HARNESS = r'''
const script = process.argv[1], results = {};
for (const [name, perf] of Object.entries(JSON.parse(process.argv[2]))) {
  let reloads = 0, performance;
  if (perf) {
    performance = {};
    if (perf.entries) performance.getEntriesByType = (kind) => kind === 'navigation' ? perf.entries.map((type) => ({ type })) : [];
    if ('legacy' in perf) performance.navigation = { type: perf.legacy };
  }
  Object.defineProperty(globalThis, 'performance', { value: performance, configurable: true, writable: true });
  globalThis.location = { reload() { reloads += 1; } };
  try {
    // The case's name keeps each module's URL new, so no case reuses another's.
    await import(`data:text/javascript,${encodeURIComponent(`${script}\n// ${name}`)}`);
    results[name] = reloads;
  } catch {
    results[name] = 'threw';
  }
}
console.log(JSON.stringify(results));
'''


@pytest.fixture(scope='module')
def reload_results():
    node = shutil.which('node')
    assert node, 'these tests run the reload script in Node, which the dev container and CI have'
    cases = json.dumps({name: perf for name, (perf, _) in RELOAD_CASES.items()})
    run = subprocess.run([node, '--input-type=module', '-e', RELOAD_HARNESS, seo_head.RELOAD_SCRIPT, cases],
                         capture_output=True, text=True, timeout=30, check=True)
    return json.loads(run.stdout)


@pytest.mark.parametrize('name', RELOAD_CASES)
def test_the_reload_script_reloads_unless_the_load_is_a_reload(reload_results, name):
    # A load that is itself a reload stops there, so a page that comes back old twice can't loop.
    assert reload_results[name] == RELOAD_CASES[name][1]


# --- icons asked for by name at the root ---------------------------------------

# Placeholder bytes, a different one per file, so each answer names the file it came from.
ICON_BYTES = {
    'favicon.ico': b'\x00\x00\x01\x00 favicon placeholder',
    'apple-touch-icon.png': b'\x89PNG\r\n\x1a\n touch icon placeholder',
    'apple-touch-icon-precomposed.png': b'\x89PNG\r\n\x1a\n precomposed placeholder',
}
# Each name, the file that answers it, and that file's type.
ICON_ANSWERS = [
    ('/favicon.ico', 'favicon.ico', 'image/vnd.microsoft.icon'),
    ('/apple-touch-icon.png', 'apple-touch-icon.png', 'image/png'),
    ('/apple-touch-icon-precomposed.png', 'apple-touch-icon-precomposed.png', 'image/png'),
    ('/apple-touch-icon-152x152.png', 'apple-touch-icon.png', 'image/png'),
    ('/apple-touch-icon-152x152-precomposed.png', 'apple-touch-icon.png', 'image/png'),
    ('/apple-touch-icon-120x120.png', 'apple-touch-icon.png', 'image/png'),
    # An escaped spelling counts as the name it decodes to.
    ('/favicon%2Eico', 'favicon.ico', 'image/vnd.microsoft.icon'),
]
SIX_HOURS = 'public, max-age=21600'
NOT_FOUND_TITLE = f'<title data-seo="server">404 Page Not Found{SUFFIX}</title>'


def make_icons(dist, names=tuple(ICON_BYTES)):
    for name in names:
        (dist / name).write_bytes(ICON_BYTES[name])
    return dist


@pytest.mark.parametrize('path, name, kind', ICON_ANSWERS)
async def test_a_root_icon_gets_its_file(tmp_path, monkeypatch, path, name, kind):
    async with production_app(make_icons(make_build(tmp_path)), monkeypatch) as c:
        r = await c.get(path)
        assert answer(r) == (200, None, SIX_HOURS)
        assert (r.headers['content-type'], r.content) == (kind, ICON_BYTES[name])
        head = await c.head(path)
        assert answer(head) == (200, None, SIX_HOURS)
        assert (head.content, head.headers['content-length'], head.headers['etag']) == (
            b'', str(len(ICON_BYTES[name])), r.headers['etag'])


@pytest.mark.parametrize('path', ['/favicon.ico', '/apple-touch-icon-152x152.png'])
async def test_a_root_icon_answers_a_revalidation_with_a_304(tmp_path, monkeypatch, path):
    async with production_app(make_icons(make_build(tmp_path)), monkeypatch) as c:
        r = await c.get(path)
        etag, modified = r.headers['etag'], r.headers['last-modified']
        for headers in ({'If-None-Match': etag}, {'If-None-Match': f'W/{etag}'},
                        {'If-None-Match': f'"other", {etag}'}, {'If-Modified-Since': modified}):
            again = await c.get(path, headers=headers)
            assert answer(again) == (304, None, SIX_HOURS), headers
            assert (again.content, again.headers['etag']) == (b'', etag), headers
        changed = await c.get(path, headers={'If-None-Match': '"other"'})
        assert (answer(changed), changed.content) == ((200, None, SIX_HOURS), r.content)


async def test_a_query_string_changes_nothing_for_a_root_icon(tmp_path, monkeypatch):
    async with production_app(make_icons(make_build(tmp_path)), monkeypatch) as c:
        r = await c.get('/apple-touch-icon-152x152.png?v=2')
        assert (answer(r), r.content) == ((200, None, SIX_HOURS), ICON_BYTES['apple-touch-icon.png'])


@pytest.mark.parametrize('debug', [False, True])
async def test_a_build_without_an_icon_gives_the_404_page_never_the_shell(tmp_path, monkeypatch, debug):
    # This build has the favicon alone, so the touch icon's names have no file to answer with.
    async with production_app(make_icons(make_build(tmp_path), ['favicon.ico']), monkeypatch,
                              reload_shell=debug) as c:
        monkeypatch.setattr(seo_head.settings, 'DEBUG', debug)  # DEBUG turns the bot filter off
        assert answer(await c.get('/favicon.ico')) == (200, None, SIX_HOURS)
        for path in ('/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/apple-touch-icon-152x152.png'):
            r = await c.get(path)
            assert (answer(r), r.headers['content-type']) == ((404, None, 'no-store'), 'text/html; charset=utf-8'), path
            assert NOT_FOUND_TITLE in r.text, path
            head = await c.head(path)
            assert (answer(head), head.content) == ((404, None, 'no-store'), b''), path


@pytest.mark.parametrize('path', ['/Favicon.ico', '/favicon.png', '/apple-touch-icon-152x120.png', '/favicon.ico%3Fx'])
async def test_a_name_near_a_root_icon_keeps_its_answer(tmp_path, monkeypatch, path):
    async with production_app(make_icons(make_build(tmp_path)), monkeypatch) as c:
        # The bot filter's 404 page.
        r = await c.get(path)
        assert answer(r) == (404, None, 'no-store')
        assert NOT_FOUND_TITLE in r.text
        # DEBUG, with no bot filter: the shell and its 404 head, as for any unknown path there.
        monkeypatch.setattr(seo_head.settings, 'DEBUG', True)
        r = await c.get(path)
        assert answer(r) == (200, None, 'no-cache')
        assert NOT_FOUND_TITLE in r.text


async def test_other_methods_on_a_root_icon_get_a_405(tmp_path, monkeypatch):
    # As /robots.txt does: the catch-all takes GET and HEAD only.
    async with production_app(make_icons(make_build(tmp_path)), monkeypatch) as c:
        for path in ('/favicon.ico', '/apple-touch-icon-152x152.png', '/robots.txt'):
            assert answer(await c.post(path)) == (405, None, 'no-store'), path


# --- the root files, judged on the path as routed ------------------------------

@pytest.mark.parametrize('path', ['/robots.txt%3Fx', '/sitemap.xml%23x', '/ads.txt%3Fx'])
async def test_a_root_file_with_an_escaped_mark_gets_no_six_hours(tmp_path, monkeypatch, path):
    # On request.url.path, cut short at the decoded ? or #, these would pass and get the file's 6 hours.
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        # The bot filter's 404 page.
        r = await c.get(path)
        assert answer(r) == (404, None, 'no-store')
        assert NOT_FOUND_TITLE in r.text
        # DEBUG, with no bot filter: the shell and its 404 head, no-cache like any page.
        monkeypatch.setattr(seo_head.settings, 'DEBUG', True)
        r = await c.get(path)
        assert answer(r) == (200, None, 'no-cache')
        assert NOT_FOUND_TITLE in r.text


async def test_a_root_file_with_a_query_string_keeps_its_file(tmp_path, monkeypatch):
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.get('/robots.txt?v=1')
        assert (answer(r), r.text) == ((200, None, SIX_HOURS), 'User-agent: *\n')


async def test_a_root_file_spelled_with_escapes_keeps_its_file(tmp_path, monkeypatch):
    # The path as routed is decoded, so /robots%2Etxt is the file, with its 6 hours.
    async with production_app(make_build(tmp_path), monkeypatch) as c:
        r = await c.get('/robots%2Etxt')
        assert (answer(r), r.text) == ((200, None, SIX_HOURS), 'User-agent: *\n')


# --- data contract -----------------------------------------------------------

def test_seo_json_sections_complete():
    assert set(SEO) == {'site', 'home', 'index', 'levels', 'types',
                        'walkthroughTypes', 'pages', 'noindex', 'notFound'}
    assert len(SEO['index']) == 5
    assert len(SEO['levels']) == 10
    assert {k: len(v) for k, v in SEO['types'].items()} == {
        'collectibles': 7, 'upgrades': 7, 'cosmetics': 7}
    assert len(SEO['walkthroughTypes']) == 6
    assert len(SEO['pages']) == 4
    assert len(SEO['noindex']) == 8
    for section in ('levels',):
        for entry in SEO[section].values():
            assert entry['title'] and entry['description'] and entry['image']
    for cat in SEO['types'].values():
        for entry in cat.values():
            assert entry['title'] and entry['description'] and entry['image']


def test_og_image_url_mirrors_client_rule():
    assert seo_head._og_image_url(
        'https://img.stellarbladeguide.com/stellar-blade/x/y.webp'
    ) == 'https://img.stellarbladeguide.com/stellar-blade/x/y-w1200.webp'
    assert seo_head._og_image_url('https://example.com/other.png') == 'https://example.com/other.png'


def test_os_path_seam_exists():
    # The JSON ships inside the image via the Dockerfile COPY; this pins the
    # path shape the server resolves (client/src/constants relative to app/).
    assert seo_head.SEO_JSON_PATH.endswith(os.path.join('client', 'src', 'constants', 'seo.json'))
