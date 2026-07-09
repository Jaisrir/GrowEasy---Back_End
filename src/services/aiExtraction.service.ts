// src/services/aiExtraction.service.ts
import OpenAI from 'openai';
import { supabase, SUPABASE_LEADS_TABLE } from './supabase';

const useGroq = !!process.env.GROQ_API_KEY;
const openai = useGroq
  ? new OpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
    })
  : process.env.OPENAI_API_KEY
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    : null;

const model = useGroq ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';

const SYSTEM_PROMPT = `You are an expert CRM Data Migration Assistant for GrowEasy.

You must map the raw CSV data into the exact GrowEasy CRM schema.

### REQUIRED OUTPUT FORMAT (Return ONLY valid JSON, nothing else):
{
  "successfully_parsed": [
    {
      "created_at": "2026-07-08T14:30:00", 
      "name": "string",
      "email": "string or null",
      "country_code": "string or null",
      "mobile_without_country_code": "string or null",
      "company": "string or null",
      "city": "string or null",
      "state": "string or null",
      "country": "string or null",
      "lead_owner": "string or null",
      "crm_status": "GOOD_LEAD_FOLLOW_UP | DID_NOT_CONNECT | BAD_LEAD | SALE_DONE | null",
      "crm_note": "string or null",
      "data_source": "leads_on_demand | meridian_tower | eden_park | varah_swamy | sarjapur_plots | null",
      "possession_time": "string or null",
      "description": "string or null"
    }
  ],
  "skipped_records": [
    {
      "reason": "No email and no mobile number",
      "original_row": {}
    }
  ]
}

### STRICT RULES:
1. Map columns intelligently (e.g. "Full Name", "Customer", "Lead Name", "Name" → "name")
2. "Phone", "Mobile", "Contact Number", "WhatsApp", "Mobile No" → mobile_without_country_code
3. Extract country code if present (+91, 91, etc.)
4. If multiple emails → keep the first one, append others to crm_note
5. If multiple phones → keep the first one, append others to crm_note
6. crm_status must be exactly one of these: GOOD_LEAD_FOLLOW_UP, DID_NOT_CONNECT, BAD_LEAD, SALE_DONE (or null)
7. data_source must be exactly one of: leads_on_demand, meridian_tower, eden_park, varah_swamy, sarjapur_plots (or null)
8. Skip the entire record if both email and mobile_without_country_code are missing or empty
9. created_at must be a valid date string that new Date() can parse
10. Put any extra information, remarks, or comments into crm_note

Now process the following rows and map them carefully:`;

async function callOpenAI(batch: any[]) {
  if (!openai) {
    throw new Error('OPENAI_API_KEY is missing or empty');
  }

  const response = await openai.chat.completions.create({
    model,
    temperature: 0.1,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(batch, null, 2) }
    ]
  });

  const content = response.choices[0]?.message?.content || "{}";

  try {
    return JSON.parse(content);
  } catch (parseError: any) {
    throw new Error(`AI returned invalid JSON: ${content}`);
  }
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

const SUPPORTED_LEAD_COLUMNS = [
  'created_at',
  'name',
  'email',
  'country_code',
  'mobile_without_country_code',
  'company',
  'city',
  'state',
  'country',
  'lead_owner',
  'crm_status',
  'crm_note',
  'data_source',
  'possession_time',
  'description',
];

function normalizeLeadRecord(record: any) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return null;
  }

  const normalized: Record<string, any> = {};

  for (const column of SUPPORTED_LEAD_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(record, column) && record[column] !== undefined) {
      normalized[column] = record[column];
    }
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
}

function normalizeLeadRecords(records: any[]) {
  return (records || [])
    .map((record) => normalizeLeadRecord(record))
    .filter(Boolean);
}

export async function extractCRMRecords(rows: Record<string, any>[]) {
  if (!rows || rows.length === 0) {
    return { successfully_parsed: [], skipped_records: [] };
  }

  const batches = chunkArray(rows, 20);
  const allParsed: any[] = [];
  const allSkipped: any[] = [];

  for (const [index, batch] of batches.entries()) {
    try {
      console.log(`🔄 Processing batch ${index + 1}/${batches.length} with ${batch.length} rows...`);
      const result = await callOpenAI(batch);
      const parsed = result?.successfully_parsed || [];
      const skipped = result?.skipped_records || [];

      const normalizedParsed = normalizeLeadRecords(parsed);
      console.log(`✅ Batch ${index + 1}/${batches.length} completed. Parsed: ${normalizedParsed.length}, Skipped: ${skipped.length}`);
      allParsed.push(...normalizedParsed);
      allSkipped.push(...skipped);
    } catch (err: any) {
      console.error(`❌ Batch ${index + 1}/${batches.length} failed`, {
        message: err?.message,
        status: err?.status,
        code: err?.code,
        type: err?.type,
        error: err?.error,
        stack: err?.stack,
      });

      allSkipped.push(...batch.map((row: any) => ({
        reason: "AI processing failed",
        original_row: row,
        error_details: err?.message || "Unknown error",
        error_code: err?.code || null,
        error_status: err?.status || null,
      })));
    }
  }

  // Save successful leads to Supabase
  if (allParsed.length > 0) {
    const { error } = await supabase
      .from(SUPABASE_LEADS_TABLE)
      .insert(allParsed);

    if (error) {
      console.error("Failed to save leads to database:", error);
    } else {
      console.log(`✅ Successfully saved ${allParsed.length} leads to Supabase`);
    }
  }

  return {
    successfully_parsed: allParsed,
    skipped_records: allSkipped
  };
}