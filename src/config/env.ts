import 'dotenv/config';
import { z } from 'zod';

const boolString = (defaultVal: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return defaultVal;
      return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
    });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // Telegram
  TELEGRAM_BOT_TOKEN: z.string().min(10, 'TELEGRAM_BOT_TOKEN wajib diisi'),
  ALLOWED_TELEGRAM_USER_IDS: z
    .string()
    .min(1, 'ALLOWED_TELEGRAM_USER_IDS wajib diisi (pisahkan dengan koma)')
    .transform((val) =>
      val
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    )
    .refine((arr) => arr.length > 0, 'ALLOWED_TELEGRAM_USER_IDS harus berisi minimal 1 User ID angka'),
  TELEGRAM_ADMIN_CHAT_ID: z
    .string()
    .min(1, 'TELEGRAM_ADMIN_CHAT_ID wajib diisi')
    .transform((val) => Number(val.trim()))
    .refine((n) => Number.isFinite(n) && n !== 0, 'TELEGRAM_ADMIN_CHAT_ID harus berupa angka'),

  // Supabase (supports new SUPABASE_SECRET_KEY sb_secret_... with fallback to legacy SUPABASE_SERVICE_ROLE_KEY)
  SUPABASE_URL: z.string().url('SUPABASE_URL harus berupa URL valid'),
  SUPABASE_SECRET_KEY: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  SUPABASE_STORAGE_BUCKET: z.string().default('banners'),

  // 9Router AI (OpenAI-compatible)
  NINEROUTER_BASE_URL: z.string().url('NINEROUTER_BASE_URL harus berupa URL valid').default('http://127.0.0.1:20128/v1'),
  NINEROUTER_API_KEY: z.string().min(1, 'NINEROUTER_API_KEY wajib diisi'),
  NINEROUTER_VISION_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  NINEROUTER_CAPTION_MODEL: z.string().min(1).default('gemini-2.5-flash'),

  // Threads API
  ENABLE_THREADS: boolString(true),
  THREADS_APP_ID: z.string().optional().default(''),
  THREADS_APP_SECRET: z.string().optional().default(''),
  THREADS_ACCESS_TOKEN: z.string().optional().default(''),
  THREADS_USER_ID: z.string().optional().default(''),

  // X (Twitter) API
  ENABLE_X: boolString(false),
  X_API_KEY: z.string().optional().default(''),
  X_API_SECRET: z.string().optional().default(''),
  X_ACCESS_TOKEN: z.string().optional().default(''),
  X_ACCESS_SECRET: z.string().optional().default(''),

  // YouTube Data API v3 (optional, free tier for /trending)
  YOUTUBE_API_KEY: z.string().optional().default(''),
}).superRefine((data, ctx) => {
  const effectiveKey = (data.SUPABASE_SECRET_KEY || data.SUPABASE_SERVICE_ROLE_KEY).trim();
  if (effectiveKey.length < 20) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['SUPABASE_SECRET_KEY'],
      message: 'SUPABASE_SECRET_KEY (sb_secret_...) wajib diisi dari Supabase Settings -> API Keys',
    });
  } else if (effectiveKey.startsWith('sb_publishable_')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['SUPABASE_SECRET_KEY'],
      message:
        'Jangan pakai Publishable key (sb_publishable_...) di backend bot karena tabel memakai RLS. Gunakan Secret key (sb_secret_...).',
    });
  }
});

export type Env = z.infer<typeof envSchema> & {
  readonly RESOLVED_SUPABASE_KEY: string;
};

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Konfigurasi .env tidak valid:\n${issues}`);
  }
  const resolvedKey = (parsed.data.SUPABASE_SECRET_KEY || parsed.data.SUPABASE_SERVICE_ROLE_KEY).trim();
  cachedEnv = {
    ...parsed.data,
    RESOLVED_SUPABASE_KEY: resolvedKey,
  };
  return cachedEnv;
}
