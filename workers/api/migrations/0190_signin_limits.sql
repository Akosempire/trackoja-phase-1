-- Stops password guessing: after 10 wrong passwords in a row, the account
-- can't sign in for 15 minutes. A right password resets the count.
ALTER TABLE auth_users ADD COLUMN failed_sign_ins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_users ADD COLUMN locked_until TEXT;
