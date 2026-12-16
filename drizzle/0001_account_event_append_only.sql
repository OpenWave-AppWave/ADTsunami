-- Account events are an audit trail: rows can be added, never changed or removed.
CREATE FUNCTION account_event_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'account_event is append-only';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER account_event_append_only
  BEFORE UPDATE OR DELETE ON account_event
  FOR EACH ROW EXECUTE FUNCTION account_event_reject_change();
--> statement-breakpoint
CREATE TRIGGER account_event_no_truncate
  BEFORE TRUNCATE ON account_event
  FOR EACH STATEMENT EXECUTE FUNCTION account_event_reject_change();
