-- A leader can ask someone a question from Today. It's a promise the person owes them, so it has a date and shows in the
-- Monday review. This is what the person found out.
ALTER TABLE promises ADD COLUMN answer text CHECK (length(answer) BETWEEN 1 AND 500);
GRANT UPDATE (answer) ON promises TO verity_app;
