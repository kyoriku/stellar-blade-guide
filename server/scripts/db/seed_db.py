import sys
from pathlib import Path
import asyncio

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

# Add project root
project_root = Path(__file__).parent.parent.parent
sys.path.insert(0, str(project_root))

from app.db.database import engine, Base, AsyncSessionLocal
from app.models.collectibles import Level, Location, CollectibleType
from app.models.walkthroughs import Walkthrough
from app.models.users import User, OAuthAccount
from app.models.comments import Comment
from app.models.progress import UserProgress
from app.services.search_text import COLUMN_STATE_SQL, RETIRED_SEARCH_INDEXES, plan_search_columns

# Search infrastructure create_all cannot express: the pg_trgm extension, which
# app/services/search.py's similarity() needs, and the stored search_vector columns,
# generated from app/services/search_text.py's expressions. The columns aren't in the
# ORM (nothing writes them), so this adds them, or rebuilds one whose tag says its
# expression has changed. The six indexes the old search statements were built around
# are dropped where found. Production gets all of this from the hand-run migration
# (scripts/migrations/add_search_vectors.py), never from this script.
async def ensure_search_columns(conn):
    await conn.exec_driver_sql("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    await conn.exec_driver_sql(f"DROP INDEX IF EXISTS {', '.join(RETIRED_SEARCH_INDEXES)}")
    version = int((await conn.exec_driver_sql("SHOW server_version_num")).scalar())
    states = {r.table_name: dict(r._mapping) for r in (await conn.execute(text(COLUMN_STATE_SQL))).all()}
    for statement in plan_search_columns(states, version):
        await conn.exec_driver_sql(statement)


async def seed_database():
    # 1 Create tables (sync inside async context)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    print("\033[92mTables created/verified\033[0m")

    # 1b Search extension + columns (before the already-seeded early return so
    # re-runs heal missing or stale search infra too)
    async with engine.begin() as conn:
        await ensure_search_columns(conn)
    print("\033[92mSearch extension + columns ready\033[0m")

    # 2 Use a single session for the seeding process
    async with AsyncSession(engine) as session:
        try:
            # 2a️ Check if already seeded
            result = await session.execute(select(Level))
            if result.scalars().first():
                print("\033[93mDatabase already seeded, skipping\033[0m")
                return

            # 2b️ Insert Levels
            levels_data = [
                Level(name='Default', display_order=0),  # Pseudo-level for uncategorized collectibles
                Level(name='Eidos 7', display_order=1),
                Level(name='Xion', display_order=2),
                Level(name='Wasteland', display_order=3),
                Level(name='Altess Levoire', display_order=4),
                Level(name='Matrix 11', display_order=5),
                Level(name='Great Desert', display_order=6),
                Level(name='Abyss Levoire', display_order=7),
                Level(name='Eidos 9', display_order=8),
                Level(name='Spire 4', display_order=9),
                Level(name='Nest', display_order=10),
                Level(name='Boss Challenge', display_order=11),  # Pseudo-level for boss challenge collectibles
            ]
            
            session.add_all(levels_data)
            await session.flush()  # Assigns IDs without committing

            levels = {level.name: level for level in levels_data}  # Now levels[name].id works

            # 2c️ Insert Collectible Types
            # Collectible types with categories. The seed check (page_anchors.py's type_rows) reads
            # these rows without running this file, so each stays a CollectibleType(...) call with
            # name, category_group, and slug as literal keyword arguments.
            types_data = [
                # Collectibles category
                CollectibleType(name='Camp', category_group='collectibles', display_order=1, slug='camps'),
                CollectibleType(name='Can', category_group='collectibles', display_order=2, slug='cans'),
                CollectibleType(name='Document', category_group='collectibles', display_order=3, slug='documents'),
                CollectibleType(name='Memorystick', category_group='collectibles', display_order=4, slug='memorysticks'),
                CollectibleType(name='Passcode', category_group='collectibles', display_order=5, slug='passcodes'),
                CollectibleType(name='Supply Box', category_group='collectibles', display_order=6, slug='supply-boxes'),
                CollectibleType(name='Supply Chest', category_group='collectibles', display_order=7, slug='supply-chests'),

                # Upgrades category
                CollectibleType(name='Beta Core', category_group='upgrades', display_order=1, slug='beta-cores'),
                CollectibleType(name='Body Core', category_group='upgrades', display_order=2, slug='body-cores'),
                CollectibleType(name='Exospine', category_group='upgrades', display_order=3, slug='exospines'),
                CollectibleType(name='Tumbler Expansion Module', category_group='upgrades', display_order=4, slug='tumbler-expansion-modules'),
                CollectibleType(name='Drone Upgrade Module', category_group='upgrades', display_order=5, slug='drone-upgrade-modules'),
                CollectibleType(name='Weapon Core', category_group='upgrades', display_order=6, slug='weapon-cores'),
                CollectibleType(name='Gear', category_group='upgrades', display_order=7, slug='gear'),

                # Cosmetics category
                CollectibleType(name='Earrings', category_group='cosmetics', display_order=1, slug='earrings'),
                CollectibleType(name='Glasses', category_group='cosmetics', display_order=2, slug='glasses'),
                CollectibleType(name='Nano Suit', category_group='cosmetics', display_order=3, slug='nano-suits'),
                CollectibleType(name='Drone Appearance', category_group='cosmetics', display_order=4, slug='drone-appearances'),
                CollectibleType(name='Lily Outfit', category_group='cosmetics', display_order=5, slug='lily-outfits'),
                CollectibleType(name='Adam Outfit', category_group='cosmetics', display_order=6, slug='adam-outfits'),
                CollectibleType(name='Hairstyle', category_group='cosmetics', display_order=7, slug='hairstyles'),
            ]
            session.add_all(types_data)

            # Commit levels and types before fetching IDs
            await session.commit()

            # 2d️ Fetch Level objects for locations
            level_names = ['Default', 'Eidos 7', 'Xion', 'Wasteland', 'Altess Levoire',
                           'Matrix 11', 'Great Desert', 'Abyss Levoire',
                           'Eidos 9', 'Spire 4', 'Nest', 'Boss Challenge']
            levels = {}
            for name in level_names:
                result = await session.execute(select(Level).where(Level.name == name))
                levels[name] = result.scalar_one()

            # 2e️ Insert Locations
            locations_data = [
                # Default level (for uncategorized collectibles)
                Location(level_id=levels['Default'].id, name='Default', display_order=1),

                # Eidos 7
                Location(level_id=levels['Eidos 7'].id, name='Silent Street', display_order=1),
                Location(level_id=levels['Eidos 7'].id, name='Parking Tower', display_order=2),
                Location(level_id=levels['Eidos 7'].id, name='Abandoned Station', display_order=3),
                Location(level_id=levels['Eidos 7'].id, name='Flooded Commercial Sector', display_order=4),
                Location(level_id=levels['Eidos 7'].id, name='Memory Tower', display_order=5),
                Location(level_id=levels['Eidos 7'].id, name='Construction Zone', display_order=6),
                Location(level_id=levels['Eidos 7'].id, name='City Underground Sector', display_order=7),
                Location(level_id=levels['Eidos 7'].id, name='Crater', display_order=8),
                
                # Xion
                Location(level_id=levels['Xion'].id, name='Safehouse', display_order=1),
                Location(level_id=levels['Xion'].id, name='Main Gate', display_order=2),
                Location(level_id=levels['Xion'].id, name="Lyle's General Store", display_order=3),
                Location(level_id=levels['Xion'].id, name='Bookstore', display_order=4),
                Location(level_id=levels['Xion'].id, name='Bulletin Board', display_order=5),
                Location(level_id=levels['Xion'].id, name='Gwen Hair Salon', display_order=6),
                Location(level_id=levels['Xion'].id, name="Sisters' Junk", display_order=7),
                Location(level_id=levels['Xion'].id, name='Tree Plaza', display_order=8),
                Location(level_id=levels['Xion'].id, name='The Last Gulp', display_order=9),
                Location(level_id=levels['Xion'].id, name='Memory Square', display_order=10),
                Location(level_id=levels['Xion'].id, name='Presence Chamber', display_order=11),
                Location(level_id=levels['Xion'].id, name='The Ark', display_order=12),
                Location(level_id=levels['Xion'].id, name='Burning Xion', display_order=13),

                # Wasteland
                Location(level_id=levels['Wasteland'].id, name='Barren Land', display_order=1),
                Location(level_id=levels['Wasteland'].id, name='Great Canyon', display_order=2),
                Location(level_id=levels['Wasteland'].id, name='Scrap Plains', display_order=3),
                Location(level_id=levels['Wasteland'].id, name='Oil Storage Facility', display_order=4),
                Location(level_id=levels['Wasteland'].id, name='Scrap Yard', display_order=5),
                Location(level_id=levels['Wasteland'].id, name='Wasteland Basin', display_order=6),
                Location(level_id=levels['Wasteland'].id, name='Plant', display_order=7),
                Location(level_id=levels['Wasteland'].id, name='Forbidden Area', display_order=8),
                Location(level_id=levels['Wasteland'].id, name='Hidden Canyon', display_order=9),

                # Altess Levoire
                Location(level_id=levels['Altess Levoire'].id, name='Research Lab Entrance', display_order=1),
                Location(level_id=levels['Altess Levoire'].id, name='Purification Scanner', display_order=2),
                Location(level_id=levels['Altess Levoire'].id, name='Security Center', display_order=3),
                Location(level_id=levels['Altess Levoire'].id, name='Sector A07', display_order=4),
                Location(level_id=levels['Altess Levoire'].id, name='Specimen Preservation Lab', display_order=5),
                Location(level_id=levels['Altess Levoire'].id, name='Top-Secret Research Complex', display_order=6),
                Location(level_id=levels['Altess Levoire'].id, name='Deteriorated Lobby', display_order=7),
                Location(level_id=levels['Altess Levoire'].id, name='Air Vent', display_order=8),
                Location(level_id=levels['Altess Levoire'].id, name='Heart of the Infection', display_order=9),

                # Matrix 11
                Location(level_id=levels['Matrix 11'].id, name='Closed Off Platform', display_order=1),
                Location(level_id=levels['Matrix 11'].id, name='Landfill', display_order=2),
                Location(level_id=levels['Matrix 11'].id, name='Collapsed Rail Bridge', display_order=3),
                Location(level_id=levels['Matrix 11'].id, name='Underground Sewer', display_order=4),
                Location(level_id=levels['Matrix 11'].id, name='Rotten Labyrinth', display_order=5),
                Location(level_id=levels['Matrix 11'].id, name='Temporary Armory', display_order=6),
                Location(level_id=levels['Matrix 11'].id, name='Train Graveyard', display_order=7),
                Location(level_id=levels['Matrix 11'].id, name='Contaminated Water Purification Plant', display_order=8),

                # Great Desert
                Location(level_id=levels['Great Desert'].id, name='Solar Tower', display_order=1),
                Location(level_id=levels['Great Desert'].id, name='Collapsed Overpass', display_order=2),
                Location(level_id=levels['Great Desert'].id, name='Buried Ruins', display_order=3),
                Location(level_id=levels['Great Desert'].id, name='Central Great Desert', display_order=4),
                Location(level_id=levels['Great Desert'].id, name='Northern Great Desert', display_order=5),
                Location(level_id=levels['Great Desert'].id, name='Oasis', display_order=6),

                # Abyss Levoire
                Location(level_id=levels['Abyss Levoire'].id, name='Emergency Exit', display_order=1),
                Location(level_id=levels['Abyss Levoire'].id, name='Closed Lobby', display_order=2),
                Location(level_id=levels['Abyss Levoire'].id, name='Capsule Cluster Room', display_order=3),
                Location(level_id=levels['Abyss Levoire'].id, name='Underground Passage', display_order=4),
                Location(level_id=levels['Abyss Levoire'].id, name='Laboratory Ruins', display_order=5),
                Location(level_id=levels['Abyss Levoire'].id, name='Heart of the Contamination', display_order=6),

                # Eidos 9
                Location(level_id=levels['Eidos 9'].id, name='Fallen Overpass', display_order=1),
                Location(level_id=levels['Eidos 9'].id, name='Submerged City', display_order=2),
                Location(level_id=levels['Eidos 9'].id, name='Atelier', display_order=3),

                # Spire 4
                Location(level_id=levels['Spire 4'].id, name='Orca Space Complex', display_order=1),
                Location(level_id=levels['Spire 4'].id, name='Hypertube', display_order=2),
                Location(level_id=levels['Spire 4'].id, name='Space Logistics Complex', display_order=3),
                Location(level_id=levels['Spire 4'].id, name='Raphael Space Center', display_order=4),
                Location(level_id=levels['Spire 4'].id, name='Cargo Lift 121', display_order=5),
                Location(level_id=levels['Spire 4'].id, name='Maintenance Sector', display_order=6),
                Location(level_id=levels['Spire 4'].id, name='Tower Outer Wall', display_order=7),
                Location(level_id=levels['Spire 4'].id, name='Passenger Lift 161', display_order=8),
                Location(level_id=levels['Spire 4'].id, name='Prestige Lounge', display_order=9),
                Location(level_id=levels['Spire 4'].id, name='Vermillion Garden', display_order=10),
                Location(level_id=levels['Spire 4'].id, name='High Orbit Station', display_order=11),
                
                # Nest
                Location(level_id=levels['Nest'].id, name='Nest', display_order=1),

                # Boss Challenge
                Location(level_id=levels['Boss Challenge'].id, name='Boss Challenge', display_order=1),

            ]
            session.add_all(locations_data)

            # Commit locations
            await session.commit()
            print("\033[92mDatabase seeded successfully\033[0m")

        except Exception as e:
            print(f"\033[91mError seeding database: {e}\033[0m")
            import traceback
            traceback.print_exc()
            await session.rollback()

if __name__ == "__main__":
    asyncio.run(seed_database())
