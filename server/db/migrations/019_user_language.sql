-- The language a user reads the app in ('en', 'fr'), reported by the client
-- when it changes. Used for the emails sent to that user: invitations,
-- reminders and digests are written without them being there to pick a
-- language. NULL (every existing row) = English, as before.
ALTER TABLE users ADD COLUMN language TEXT;
