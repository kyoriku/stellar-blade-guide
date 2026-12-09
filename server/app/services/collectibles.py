import time

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, or_
from sqlalchemy.orm import joinedload

from app.models.collectibles import Level, Location, CollectibleType, Collectible
from app.core.cache import get_cache, set_cache, cache_slug
from app.core.segments import is_text_segment
from app.config.settings import settings
from app.db.database import LIKE_ESCAPE, escape_like


def _serialize_collectible(c) -> dict:
    """Convert a Collectible ORM object to a response dict.

    Types are sorted by name, the order the badges show (CollectibleSection sorts them too):
    the relationship has no order of its own, so a cache rebuild could otherwise change the
    bytes, and the ETag, of the same data. Not an order_by on the relationship: prod's
    collation skips spaces at first, so it would order some names unlike the badges."""
    return {
        "id": c.id,
        "title": c.title,
        "description": c.description,
        "display_order": c.display_order,
        "cycle": c.cycle,
        "quantity": c.quantity,
        "subtype": c.subtype,
        "types": sorted(t.name for t in c.types),
        "images": [
            {"id": img.id, "url": img.cloudinary_url, "alt": img.alt_text, "order": img.display_order}
            for img in c.images
        ]
    }


def entry_order(c):
    """A location's entries in display_order, then by id: tied entries (Default once had two
    at 1) keep one order, so the same data gives the same bytes, and the client numbers
    duplicate titles' anchors in the order search does (by id)."""
    return (c.display_order, c.id)


def _normalize_slug(slug: str) -> str:
    """Convert a URL slug to a DB-friendly name for fuzzy matching.
    e.g. 'beta-cores' -> 'Beta Core', 'passes' -> 'Pass', 'documents' -> 'Document'
    """
    formatted = slug.replace('-', ' ').title()
    if formatted.endswith(('sses', 'shes', 'ches', 'xes', 'zes')):
        formatted = formatted[:-2]
    elif formatted.endswith('s'):
        formatted = formatted[:-1]
    return formatted


async def _resolve_level(level_name: str, db: AsyncSession) -> Level:
    """Find a level by exact name or slug, raise 404 if not found."""
    if not is_text_segment(level_name):
        # The unknown-level 404, before a NUL can reach Postgres, which refuses it.
        raise HTTPException(status_code=404, detail="Level not found")
    result = await db.execute(select(Level).filter(Level.name == level_name))
    level = result.scalar_one_or_none()

    if not level:
        formatted = level_name.replace('-', ' ').title()
        # No wildcards of our own here: this is case-insensitive equality, so the
        # whole user-derived pattern is escaped.
        result = await db.execute(
            select(Level).filter(Level.name.ilike(escape_like(formatted), escape=LIKE_ESCAPE))
        )
        level = result.scalar_one_or_none()

    if not level:
        raise HTTPException(status_code=404, detail="Level not found")

    return level


def _single(rows):
    """The sole element of `rows`, or None when there are zero or several.

    A slug that matches several types is ambiguous, and ambiguous must be a 404 —
    never whichever row happens to sort first.
    """
    return rows[0] if len(rows) == 1 else None


async def _resolve_type(type_name: str, category: str, db: AsyncSession) -> CollectibleType:
    """Find a collectible type by name within a category, raise 404 if not found."""
    if not is_text_segment(type_name):
        # The unknown-type 404, before a NUL can reach Postgres, which refuses it.
        raise HTTPException(status_code=404, detail=f"{category.title()} type not found")
    if category == 'collectibles':
        category_filter = or_(
            CollectibleType.category_group == 'collectibles',
            CollectibleType.category_group.is_(None)
        )
    else:
        category_filter = CollectibleType.category_group == category

    # Exact match
    result = await db.execute(
        select(CollectibleType).filter(CollectibleType.name == type_name, category_filter)
    )
    found = _single(result.scalars().all())
    if found:
        return found

    # Fuzzy match. The outer % are ours; the user-derived middle is escaped so a
    # stray % or _ in the slug cannot widen the pattern.
    normalized = _normalize_slug(type_name)
    result = await db.execute(
        select(CollectibleType).filter(
            CollectibleType.name.ilike(f"%{escape_like(normalized)}%", escape=LIKE_ESCAPE),
            category_filter,
        )
    )
    found = _single(result.scalars().all())
    if found:
        return found

    raise HTTPException(status_code=404, detail=f"{category.title()} type not found")


def _group_by_level(collectibles, type_id: int = 0) -> list:
    """Group collectibles into a level > location > collectibles hierarchy.

    This is a type page's order: levels and locations by display_order here, items by
    _get_items_by_type's order_by. A repeated title's anchors are numbered in it
    (#beta-core-9), by typeCardIds in client/src/utils/pageAnchors.ts, and search copies it
    in SQL: the slug rows' sort keys in app/services/search.py, and PAGE_ORDER_SQL in
    scripts/search_eval.py. A change here moves those numbers, and the links that use them."""
    levels_dict = {}

    for c in collectibles:
        level = c.location.level
        location = c.location

        if level.id not in levels_dict:
            levels_dict[level.id] = {
                "level_id": level.id,
                "level_name": level.name,
                "level_order": level.display_order,
                "type_id": type_id,
                "locations": {}
            }

        if location.id not in levels_dict[level.id]["locations"]:
            levels_dict[level.id]["locations"][location.id] = {
                "location_id": location.id,
                "location_name": location.name,
                "location_order": location.display_order,
                "collectibles": []
            }

        levels_dict[level.id]["locations"][location.id]["collectibles"].append(
            _serialize_collectible(c)
        )

    response = []
    for level_data in sorted(levels_dict.values(), key=lambda x: x["level_order"]):
        level_data["locations"] = sorted(level_data["locations"].values(), key=lambda x: x["location_order"])
        response.append(level_data)

    return response


async def _get_items_by_type(type_name: str, category: str, request: Request, db: AsyncSession):
    """Shared handler for all category type endpoints (collectibles, upgrades, cosmetics)."""
    cache_key = f"{category}:type:{cache_slug(type_name)}"
    cached_data = await get_cache(cache_key)
    if cached_data:
        request.state.cache_status = "HIT"
        return cached_data

    request.state.cache_status = "MISS"
    db_start = time.perf_counter()

    collectible_type = await _resolve_type(type_name, category, db)

    stmt = select(Collectible).join(
        Collectible.types
    ).filter(
        CollectibleType.id == collectible_type.id
    ).options(
        joinedload(Collectible.types),
        joinedload(Collectible.location).joinedload(Location.level),
        joinedload(Collectible.images)
    ).order_by(Collectible.display_order, Collectible.id)   # id breaks ties, for fixed bytes

    result = await db.execute(stmt)
    collectibles = result.unique().scalars().all()

    if not collectibles:
        raise HTTPException(status_code=404, detail=f"No {category} found for this type")

    request.state.db_time = (time.perf_counter() - db_start) * 1000

    response = _group_by_level(collectibles, type_id=collectible_type.id)
    await set_cache(cache_key, response, ttl=settings.CACHE_TTL)
    return response
