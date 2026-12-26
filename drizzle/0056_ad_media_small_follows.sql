-- A small copy belongs to the picture it was made of: whichever code writes another one (also an older release after a
-- rollback), the copy goes, and the worker makes a new one.
CREATE FUNCTION ad_media_small() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.small := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ad_media_small
  BEFORE UPDATE OF "bytes" ON "ad_media"
  FOR EACH ROW
  WHEN (NEW."bytes" IS DISTINCT FROM OLD."bytes")
  EXECUTE FUNCTION ad_media_small();
