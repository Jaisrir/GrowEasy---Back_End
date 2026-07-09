// src/services/supabase.ts
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY!;

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

export const SUPABASE_LEADS_TABLE = process.env.SUPABASE_TABLE || 'leads';

export async function insertLead(record: Record<string, any>) {
  const { data, error } = await supabase
    .from(SUPABASE_LEADS_TABLE)
    .insert(record)
    .select()
    .single();

  if (error) {
    const isRlsError = error.code === '42501' || error.message?.toLowerCase().includes('row-level security');

    if (isRlsError) {
      throw new Error(
        `Supabase insert was blocked by Row Level Security. Add a service role key or create an INSERT policy for table "${SUPABASE_LEADS_TABLE}".`
      );
    }

    throw error;
  }

  return data;
}