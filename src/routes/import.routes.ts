// src/routes/import.routes.ts
import { Router } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { extractCRMRecords } from '../services/aiExtraction.service';
import { insertLead, supabase, SUPABASE_LEADS_TABLE } from '../services/supabase';

const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

const router = Router();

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

function extractLeadRows(body: any): any[] {
  if (Array.isArray(body)) {
    return body;
  }

  if (!body || typeof body !== 'object') {
    return [];
  }

  const possibleKeys = ['rows', 'ows', 'data', 'records', 'leads', 'items'];
  for (const key of possibleKeys) {
    const value = body[key];
    if (Array.isArray(value)) {
      return value;
    }
  }

  if (body.record && typeof body.record === 'object' && !Array.isArray(body.record)) {
    return [body.record];
  }

  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    return [body.data];
  }

  return [];
}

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
    .filter((record): record is Record<string, any> => Boolean(record));
}

// Upload & Preview CSV
router.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  try {
    const csvString = req.file.buffer.toString('utf-8');
    const rows = parse(csvString, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });

    res.json({ 
      rows, 
      totalRows: rows.length,
      headers: rows.length > 0 ? Object.keys(rows[0] as Record<string, unknown>) : []
    });
  } catch (err: any) {
    console.error(err);
    res.status(400).json({ error: 'Invalid CSV file', details: err.message });
  }
});

// AI Import + Save to DB
router.post('/import', async (req, res) => {
  try {
    const rows = normalizeLeadRecords(extractLeadRows(req.body));
    if (rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'rows must be an array',
        message: 'The request payload is invalid.'
      });
    }

    const result = await extractCRMRecords(rows);
    const aiFailures = (result.skipped_records || []).filter((item: any) => item.reason === 'AI processing failed');
    const hasAiFailures = aiFailures.length > 0;
    const frontendMessage = hasAiFailures
      ? `AI import partially failed. ${aiFailures.length} record(s) were skipped because the AI service could not process them.`
      : result.successfully_parsed.length > 0
        ? 'Import completed successfully.'
        : 'No records were imported.';

    const parsedRows = result.successfully_parsed || [];

    res.json({
      ...result,
      success: !hasAiFailures,
      message: frontendMessage,
      error: hasAiFailures
        ? {
            type: 'ai_processing_failed',
            details: aiFailures[0]?.error_details || 'OpenAI request failed',
            code: aiFailures[0]?.error_code || null,
            status: aiFailures[0]?.error_status || null,
          }
        : null,
      total_imported: parsedRows.length,
      total_skipped: result.skipped_records.length,
      parsedRows,
      successfullyParsedRows: parsedRows,
      records: parsedRows,
      rows: parsedRows,
    });
  } catch (err: any) {
    console.error('Import error:', err);
    res.status(500).json({
      success: false,
      error: 'AI extraction failed',
      message: err.message || 'The AI import failed unexpectedly.'
    });
  }
});

// Store a single lead record directly in Supabase
router.post('/store', async (req, res) => {
  try {
    const records = normalizeLeadRecords(extractLeadRows(req.body));

    if (records.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'A single lead object or an array of lead objects is required.',
      });
    }

    const saved = [] as any[];
    for (const record of records) {
      const payload = {
        ...record,
        created_at: record.created_at || new Date().toISOString(),
      };
      saved.push(await insertLead(payload));
    }

    res.json({ success: true, data: saved, count: saved.length, message: 'Lead(s) stored successfully.' });
  } catch (err: any) {
    console.error('Store error:', err);
    res.status(500).json({
      success: false,
      error: err.message || 'Failed to store lead.',
      hint: 'If this is an RLS error, add a service-role key or create an INSERT policy for the leads table.',
    });
  }
});

// Get All Leads
router.get('/leads', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from(SUPABASE_LEADS_TABLE)
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Delete Lead
router.delete('/leads/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { error } = await supabase
      .from(SUPABASE_LEADS_TABLE)
      .delete()
      .eq('id', id);

    if (error) throw error;

    res.json({ message: 'Lead deleted successfully' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;