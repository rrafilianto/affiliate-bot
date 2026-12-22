import { getSupabase } from './supabase.js';
import type { AppToken, PlatformName } from '../types/index.js';

export async function getAppToken(provider: PlatformName): Promise<AppToken | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('app_tokens')
    .select('*')
    .eq('provider', provider)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal membaca app_tokens (${provider}): ${error.message}`);
  }
  return (data as AppToken) ?? null;
}

export async function upsertAppToken(input: {
  provider: PlatformName;
  user_id?: string | null;
  access_token: string;
  refresh_token?: string | null;
  expires_at?: string | null;
}): Promise<AppToken> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('app_tokens')
    .upsert(
      {
        provider: input.provider,
        user_id: input.user_id ?? null,
        access_token: input.access_token,
        refresh_token: input.refresh_token ?? null,
        expires_at: input.expires_at ?? null,
      },
      { onConflict: 'provider' },
    )
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Gagal menyimpan app_tokens (${input.provider}): ${error?.message ?? 'unknown error'}`);
  }
  return data as AppToken;
}
