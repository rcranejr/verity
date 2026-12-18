/**
 * The Deal Truth model: eight plain-English questions under every sales methodology.
 * Methodologies are lenses that map their letters onto these questions.
 */
export const QUESTIONS = [
  { key: "why_change", label: "Why change?" },
  { key: "worth", label: "What is it worth?" },
  { key: "decider", label: "Who decides and pays?" },
  { key: "champion", label: "Who is fighting for us?" },
  { key: "process", label: "How do they buy?" },
  { key: "criteria", label: "What will they judge us on?" },
  { key: "competition", label: "Who else are we up against?" },
  { key: "why_now", label: "Why now?" },
] as const;

export type QuestionKey = (typeof QUESTIONS)[number]["key"];
export const QUESTION_KEYS: QuestionKey[] = QUESTIONS.map((q) => q.key);

/** Each methodology element maps to one or more Deal Truth questions. */
export const METHODOLOGIES: Record<string, Record<string, QuestionKey[]>> = {
  MEDDICC: {
    Metrics: ["worth"], "Economic buyer": ["decider"], "Decision criteria": ["criteria"],
    "Decision process": ["process"], "Identify pain": ["why_change"], Champion: ["champion"], Competition: ["competition"],
  },
  MEDDPICC: {
    Metrics: ["worth"], "Economic buyer": ["decider"], "Decision criteria": ["criteria"], "Decision process": ["process"],
    "Paper process": ["process"], "Identify pain": ["why_change"], Champion: ["champion"], Competition: ["competition"],
  },
  SPICED: {
    Situation: ["why_change"], Pain: ["why_change"], Impact: ["worth"], "Critical event": ["why_now"], Decision: ["decider", "process"],
  },
  BANT: { Budget: ["worth"], Authority: ["decider"], Need: ["why_change"], Timing: ["why_now"] },
  Sandler: { Pain: ["why_change"], Budget: ["worth"], Decision: ["decider", "process"] },
  "Value Selling": { Value: ["worth"], Pain: ["why_change"], Power: ["decider"], Plan: ["process"] },
  "Command of the Message": {
    "Before scenarios": ["why_change"], "Negative consequences": ["why_change", "why_now"], "Positive business outcomes": ["worth"],
    "Required capabilities": ["criteria"], Metrics: ["worth"], "How we do it better": ["competition"],
  },
  // Interim 4Vs proxies from Deal Truth evidence. Being replaced by the full 4Vs model (value engineering,
  // future-state gap, CRM stage velocity) described in the product outline.
  "4Vs": { Value: ["worth"], Vision: ["why_change", "criteria"], Velocity: ["why_now", "process"] },
};
