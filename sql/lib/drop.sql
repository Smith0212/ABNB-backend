-- Wipes the schema. Used only by `db:init`, never by `db:migrate`.
--
-- The schema files in sql/schema/ are all idempotent — CREATE TABLE IF NOT
-- EXISTS, guarded ALTERs — precisely so that `db:migrate` can run them against
-- a live database without destroying anything. That leaves nothing in them to
-- reset a database for a clean rebuild, which is what this file is for.
--
-- Keeping the destruction in one clearly-named file, invoked by one clearly
-- destructive command, is the point. The previous layout opened 001_schema.sql
-- with DROP TABLE ... CASCADE, so "apply the schema" and "delete everything"
-- were the same act and only the calling script knew the difference.

DROP TABLE IF EXISTS listing_reports          CASCADE;
DROP TABLE IF EXISTS report_reasons           CASCADE;
DROP TABLE IF EXISTS saved_listings           CASCADE;
DROP TABLE IF EXISTS reviews                  CASCADE;
DROP TABLE IF EXISTS listing_blocked_dates    CASCADE;
DROP TABLE IF EXISTS bookings                 CASCADE;
DROP TABLE IF EXISTS listing_rating_breakdown CASCADE;
DROP TABLE IF EXISTS listing_policies         CASCADE;
DROP TABLE IF EXISTS sleeping_arrangements    CASCADE;
DROP TABLE IF EXISTS listing_highlights       CASCADE;
DROP TABLE IF EXISTS listing_amenities        CASCADE;
DROP TABLE IF EXISTS amenities                CASCADE;
DROP TABLE IF EXISTS listing_images           CASCADE;
DROP TABLE IF EXISTS listing_room_groups      CASCADE;
DROP TABLE IF EXISTS listings                 CASCADE;
DROP TABLE IF EXISTS host_co_hosts            CASCADE;
DROP TABLE IF EXISTS hosts                    CASCADE;
DROP TABLE IF EXISTS otp_codes                CASCADE;
DROP TABLE IF EXISTS user_sessions            CASCADE;
DROP TABLE IF EXISTS users                    CASCADE;

-- Tables from the pre-normalisation schema (sql/legacy/). Dropped so a database
-- built by the old chain can be rebuilt by this one without leaving orphans
-- behind that nothing reads and every `\dt` shows.
DROP TABLE IF EXISTS reservations    CASCADE;
DROP TABLE IF EXISTS room_categories CASCADE;
DROP TABLE IF EXISTS nearby_stays    CASCADE;
