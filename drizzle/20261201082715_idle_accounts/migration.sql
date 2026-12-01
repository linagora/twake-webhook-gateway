-- Forgets the emails of the people who have no subscription left: an email is
-- only kept to match the events that name a subscriber by it.
-- Creating a subscription holds the same lock on its owner, so the second look
-- sees a subscription that was being created during the first one.
-- A person whose lock is held is left to the next sweep: the sweep never waits
-- for a lock, so it cannot block a creation that waits for it.
CREATE FUNCTION forget_idle_accounts()
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  idle uuid;
  forgotten integer := 0;
  removed integer;
BEGIN
  FOR idle IN
    SELECT DISTINCT a.holder FROM accounts a
    WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.owner = a.holder)
  LOOP
    IF pg_try_advisory_xact_lock(hashtextextended(idle::text, 0)) THEN
      DELETE FROM accounts a
      WHERE a.holder = idle
        AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.owner = idle);
      GET DIAGNOSTICS removed = ROW_COUNT;
      forgotten := forgotten + removed;
    END IF;
  END LOOP;
  RETURN forgotten;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION forget_idle_accounts() FROM PUBLIC;
