CREATE TABLE "accounts" (
	"email" text PRIMARY KEY,
	"holder" uuid NOT NULL,
	"org_id" text,
	"since" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "accounts_holder" ON "accounts" ("holder");
--> statement-breakpoint
-- The serving role has no right on this table: it reaches it through the
-- functions below only. It can ask who holds emails it already knows, and
-- cannot list the others.

-- Who holds each of these emails today.
CREATE FUNCTION holders_of(emails text[])
RETURNS TABLE (email text, holder uuid, org_id text, since timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.email, a.holder, a.org_id, a.since
  FROM accounts a
  WHERE a.email = ANY (emails)
$$;
--> statement-breakpoint
-- Records the one email a person is named by. The email is taken from whoever
-- held it before, a person told again to hold their email keeps the date they
-- were first known to, and any other email they were known by is forgotten.
CREATE FUNCTION confirm_holder(held text, person uuid, organization text, known_since timestamp with time zone)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO accounts AS a (email, holder, org_id, since)
  VALUES (held, person, organization, known_since)
  ON CONFLICT (email) DO UPDATE SET
    holder = excluded.holder,
    org_id = excluded.org_id,
    since = CASE WHEN a.holder = excluded.holder THEN a.since ELSE excluded.since END;
  DELETE FROM accounts a WHERE a.holder = person AND a.email <> held;
$$;
--> statement-breakpoint
-- Forgets the emails of a deleted person.
CREATE FUNCTION forget_holder(deleted uuid)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (
    DELETE FROM accounts WHERE holder = deleted RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
-- Forgets an email whose holder was deleted at `deleted_at`, unless someone
-- got it since. Without a date, the email is forgotten.
CREATE FUNCTION forget_email(named text, deleted_at timestamp with time zone)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (
    DELETE FROM accounts
    WHERE email = named AND (deleted_at IS NULL OR since <= deleted_at)
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION holders_of(text[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION confirm_holder(text, uuid, text, timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION forget_holder(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION forget_email(text, timestamp with time zone) FROM PUBLIC;
