\set ON_ERROR_STOP on
-- Least-privilege runtime grants for Blackjack in the shared Cards PostgreSQL database.
-- In production (`shmemcity`), execute with search_path set to the Cards schema (`hearts`),
-- or in standalone PostgreSQL against `public`.
GRANT USAGE ON SCHEMA public TO blackjack_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    blackjack_rooms,
    blackjack_receipts,
    blackjack_hand_results,
    blackjack_practice_stats,
    blackjack_achievement_unlocks,
    blackjack_wallets,
    blackjack_deleted_accounts
TO blackjack_runtime;
GRANT USAGE, SELECT ON SEQUENCE blackjack_hand_results_id_seq TO blackjack_runtime;
GRANT SELECT ON blackjack_schema_version TO blackjack_runtime;
