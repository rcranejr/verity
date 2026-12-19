-- An SE can't read the AE's activities, so the demo prep keeps its own copy of the meeting time.
ALTER TABLE demo_preps ADD COLUMN meeting_at timestamptz;
UPDATE demo_preps p SET meeting_at = a.occurred_at FROM activities a WHERE a.id = p.activity_id;

CREATE FUNCTION demo_prep_meeting_at() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.activity_id IS NOT NULL THEN
    SELECT occurred_at INTO NEW.meeting_at FROM activities WHERE id = NEW.activity_id AND tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER demo_prep_meeting_at BEFORE INSERT OR UPDATE OF activity_id ON demo_preps FOR EACH ROW EXECUTE FUNCTION demo_prep_meeting_at();
