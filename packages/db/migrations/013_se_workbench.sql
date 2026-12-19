-- SE Workbench, built out: closing requests with an outcome, and the 3-tap debrief after a demo.
ALTER TABLE se_requests ADD COLUMN done_at timestamptz, ADD COLUMN outcome text;
ALTER TABLE demo_preps ADD COLUMN debrief_outcome text CHECK (debrief_outcome IN ('landed', 'concern', 'objection')),
  ADD COLUMN debrief_note text, ADD COLUMN debriefed_at timestamptz, ADD COLUMN debriefed_by uuid REFERENCES users(id);
