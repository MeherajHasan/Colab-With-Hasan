import 'server-only';
import { createClient } from '@supabase/supabase-js';

// Admin client using the service role key — bypasses RLS.
// ONLY use in Server Actions / Route Handlers for admin operations
// (creating users, generating OTPs, force password reset, etc.)
// NEVER import this in client components or expose the service role key.

export function createAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      'Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.'
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
