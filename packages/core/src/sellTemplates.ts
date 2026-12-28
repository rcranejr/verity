import type { SellProduct, SellProfile } from "./whiteSpace.js";

/**
 * Ready-made "what we sell" profiles. A company adds one, then changes it to match how it sells.
 *
 * Graphwise: products, use cases and customer proof come from graphwise.ai (read December 2026). The fit signals, buyer
 * titles and questions are Selverity's suggestions, because Graphwise doesn't publish them. It doesn't publish prices
 * either, so typical deal sizes are left empty rather than guessed.
 */
const product = (key: string, name: string, about: string, signals: [string, number][], rest: Partial<SellProduct>): SellProduct => ({
  key, name, about, signals: signals.map(([text, weight], n) => ({ id: `${key}-${n + 1}`, text, weight })),
  misfits: [], buyers: [], questions: [], proof: [], includedIn: [], typicalDeal: null, active: true, ...rest,
});
const story = (path: string) => `https://graphwise.ai/${path}/`;

const GRAPHWISE: SellProfile = {
  name: "Graphwise",
  pitch: "Graphwise turns scattered enterprise data and content into a knowledge graph, so AI answers are grounded in the company's own facts and can be traced to a source.",
  proofStep: "Offer the Graphwise AI Accelerator: a working prototype on their own data and use case, ending in an ROI report and a governance plan leaders can act on.",
  useCases: [
    "Technical knowledge management: one place to ask about products, equipment and procedures",
    "Semantic digital twins: connect asset, grid, building or plant data so engineers can ask questions across systems",
    "Compliance intelligence: map regulations to internal data and answer regulators with evidence",
    "Scientific knowledge management: connect research, clinical and public biomedical data",
  ],
  products: [
    product("graph_ai_suite", "Graph AI Suite", "GraphRAG workflows on top of a knowledge graph, so assistants and agents answer from the company's own facts and show their sources. Includes GraphRAG, GraphDB, graph modeling, graph automation and text analytics.", [
      ["Building or rolling out generative AI assistants, copilots or agents on company data", 2],
      ["Says AI accuracy, hallucination, trust, explainability or traceability is a concern", 3],
      ["Works in a regulated or safety-critical field where answers must be auditable", 2],
      ["Hiring for or already working with knowledge graphs, ontologies, a semantic layer or RAG", 3],
      ["An AI pilot that stalled, or a public goal to scale AI across the company", 2],
    ], {
      misfits: ["Has publicly standardized on a competing knowledge graph or GraphRAG platform for this work"],
      buyers: ["Chief AI Officer", "Head of Generative AI", "Chief Data Officer", "VP Data and AI", "Enterprise Architect"],
      questions: ["When one of your AI assistants gets something wrong, how do you find out, and what does it cost you?", "Which AI use case would you scale tomorrow if you could trust the answers?"],
      proof: [
        { text: "Avalara used GraphRAG for reliable AI customer support in tax and financial services", url: story("success-story/avalara-transforming-ai-reliability-by-building-knowledge-graph-powered-customer-support") },
        { text: "Statnett's \"Talk to your Power System\" cut complex grid queries from hours to seconds", url: story("semantic-digital-twins") },
      ],
    }),
    product("knowledge_suite", "Knowledge Management Suite", "Taxonomies, automatic tagging and semantic search across documents and content systems. Includes GraphDB, graph modeling, text analytics and graph automation.", [
      ["Large volumes of technical, scientific, legal or editorial content spread across systems", 2],
      ["Employees or customers struggle to find information, or search is being replaced", 3],
      ["Has or is hiring taxonomists, information architects or knowledge managers", 3],
      ["Expert knowledge is being lost to retirement, turnover or a merger", 2],
      ["Runs a content platform such as SharePoint, Adobe Experience Manager or Tridion", 1],
    ], {
      buyers: ["Head of Knowledge Management", "Director of Information Architecture", "VP Content", "Head of Technical Documentation", "Chief Information Officer"],
      questions: ["How long does it take a new engineer to find an answer an expert already knows?", "Who decides what a term means when two systems disagree?"],
      proof: [
        { text: "EY reported a 50-60% improvement in search performance", url: story("technical-knowledge-management") },
        { text: "Microsoft Docs scaled search and governance across 3.5M+ content items", url: story("success-story/microsoft-docs-scaling-search-and-content-governance-with-semantic-technology") },
      ],
    }),
    product("data_suite", "Data Management Suite", "Connects siloed data into one governed knowledge graph without moving it all. Includes GraphDB, graph modeling and graph automation.", [
      ["Data sits in silos across business units, plants, acquisitions or legacy systems", 2],
      ["Running a data mesh, data fabric, master data, digital twin or data product program", 3],
      ["Must exchange data in a shared standard, such as CIM for power grids, FIBO in finance or Brick for buildings", 3],
      ["Recent merger, acquisition or spin-off that leaves systems to integrate", 2],
      ["Hiring data architects, ontologists or data governance leads", 2],
    ], {
      buyers: ["Chief Data Officer", "Head of Data Architecture", "Director of Data Governance", "Head of Digital Twin", "Enterprise Architect"],
      questions: ["Which question about your business takes three systems and a spreadsheet to answer?", "How do your teams agree on what an asset, customer or product is?"],
      proof: [{ text: "Sika manages product conformity at scale with a semantic knowledge graph", url: story("success-story/managing-product-conformity-at-scale-with-semantic-knowledge-graph") }],
    }),
    product("graphdb", "GraphDB", "The semantic graph database underneath the suites: RDF, SPARQL and reasoning. Enterprise adds clustering, failover and Elasticsearch, OpenSearch and Kafka connectors.", [
      ["Engineers already use RDF, SPARQL, OWL, SHACL or linked data", 3],
      ["Runs another triple store or graph database that needs scale, support or replacement", 2],
      ["Publishes or consumes open or linked data", 2],
      ["Building its own knowledge graph rather than buying an application", 2],
    ], {
      misfits: ["Is committed to a property-graph database for this use"],
      buyers: ["Head of Data Engineering", "Knowledge Graph Lead", "Lead Ontologist", "Principal Data Architect"],
      questions: ["What does your graph run on today, and what happens when it goes down?", "Who writes the queries, and who's waiting for them?"],
      proof: [{ text: "UK Parliament modernized its legislative and open data platform on GraphDB", url: story("success-story/uk-parliament-enhancing-public-access-and-legislative-transparency") }],
      includedIn: ["graph_ai_suite", "knowledge_suite", "data_suite"],
    }),
    product("m365", "Graphwise for Microsoft 365", "Automatic tagging, better search and grounded Copilot answers inside SharePoint and Teams.", [
      ["Uses Microsoft 365, SharePoint or Teams across the company", 1],
      ["Rolling out Microsoft Copilot", 3],
      ["Documents in SharePoint or Teams are hard to find or poorly tagged", 3],
      ["Has an intranet or digital workplace program", 2],
    ], {
      misfits: ["Runs on Google Workspace instead of Microsoft 365"],
      buyers: ["Head of Digital Workplace", "Microsoft 365 Product Owner", "Director of Collaboration", "Chief Information Officer"],
      questions: ["What do people say about Copilot's answers now that they've used it for a while?", "How are documents tagged in SharePoint today, and by whom?"],
      proof: [{ text: "Green Climate Fund tags thousands of SharePoint documents for faster search and analytics", url: story("microsoft-365-integration") }],
    }),
    product("lldi", "LinkedLife Data Inventory", "200+ ready-to-use biomedical datasets and ontologies, kept up to date, for drug discovery and target identification.", [
      ["Does drug discovery, target identification or drug repurposing", 3],
      ["Integrates public biomedical data such as UniProt, ChEMBL or ClinicalTrials.gov", 3],
      ["Has a computational biology, bioinformatics or research informatics team", 2],
      ["Using AI in research and development", 1],
    ], {
      misfits: ["Isn't in pharma, biotech, healthcare or life science research"],
      buyers: ["Head of Research Informatics", "Director of Computational Biology", "VP R&D IT", "Head of Target Discovery"],
      questions: ["How much of your informatics team's time goes into loading and mapping public data?", "How long does it take to check a target against everything already known?"],
      proof: [{ text: "Oxford Drug Discovery Institute brought 30+ structured sources together, cutting work from months to weeks or days", url: story("scientific-knowledge-management") }],
    }),
  ],
};

export const SELL_TEMPLATES: Record<string, SellProfile> = { graphwise: GRAPHWISE };
