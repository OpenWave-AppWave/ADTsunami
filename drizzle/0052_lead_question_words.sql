-- The words of a question are the form's, not the person's: filling them in (`fillQuestions`) is no change of a lead, so
-- of `answers` only what was answered counts here.
DROP TRIGGER lead_touch ON "lead";
--> statement-breakpoint
CREATE TRIGGER lead_touch
  BEFORE UPDATE ON "lead"
  FOR EACH ROW
  WHEN (
    (to_jsonb(OLD) - '{updated_at,intake_at,follow_up_notified_at,sla_alerted_at,meeting_reminded_at,connection_id,answers}'::text[], jsonb_path_query_array(OLD.answers, '$[*].answer'))
    IS DISTINCT FROM
    (to_jsonb(NEW) - '{updated_at,intake_at,follow_up_notified_at,sla_alerted_at,meeting_reminded_at,connection_id,answers}'::text[], jsonb_path_query_array(NEW.answers, '$[*].answer'))
  )
  EXECUTE FUNCTION lead_touch();
