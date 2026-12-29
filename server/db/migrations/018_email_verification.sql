-- Email confirmation for new accounts.
--
-- Without it anyone could register with somebody else's address and then
-- receive the trips shared with that address. A new account now has to
-- confirm its address (a link sent by email) before it can be added to a
-- trip.
--
--   email_verified_at          unix seconds of the confirmation; NULL = not yet
--   email_verification_token   SHA-256 of the token in the emailed link
--   email_verification_expires when that link stops working (ms since epoch)
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
ALTER TABLE users ADD COLUMN email_verification_token TEXT;
ALTER TABLE users ADD COLUMN email_verification_expires INTEGER;

-- Everyone who already has an account keeps exactly the access they had:
-- existing accounts count as confirmed.
UPDATE users SET email_verified_at = CAST(strftime('%s', 'now') AS INTEGER)
WHERE email_verified_at IS NULL;
