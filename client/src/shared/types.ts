export interface ModelPricing {
  mode: 'per_second' | 'per_request' | 'token'
  currency: string
  unit: string
  amount?: number
  price_1k?: number
  estimate_5s?: number | null
  estimate?: number | null
  by_resolution?: Record<string, number>
  label: string
  estimated: boolean
}

export interface ModelInfo {
  value: string
  label: string
  durations?: number[]
  duration_by_resolution?: Record<string, number[]>
  resolutions?: string[]
  aspect_ratios?: string[]
  official_model?: string
  official_tier?: string
  official?: boolean
  recommended?: boolean
  recommend_rank?: number | null
  category?: string
  price_source?: string
  video_api_style?: string
  submit_path?: string
  tags?: string[]
  ref_image_cap?: number
  supports_ref_video?: boolean
  ref_video_cap?: number
  supports_ref_audio?: boolean
  ref_audio_cap?: number
  prompt_max_chars?: number
  pricing?: ModelPricing | null
  status?: string
  stats?: {
    success?: number
    failure?: number
    total?: number
    sample_count?: number | null
    success_rate?: number | null
    window?: string
    window_hours?: number
    avg_latency_sec?: number | null
    source?: string
    updated_at?: string
  } | null
}

export interface GeneratorInfo {
  kind: string
  label: string
  models: ModelInfo[]
  durations?: number[]
  duration_steps?: number[]
  aspect_ratios?: string[]
  resolutions?: string[]
  ref_image_cap?: number
}

export interface ReferenceImage {
  reference_id: string
  filename: string
  size: number
  preview?: string
  compressed?: boolean
  original_size?: number
}

export interface VideoTask {
  id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  model: string
  prompt: string
  duration: number
  aspect_ratio: string
  resolution: string
  reference_ids: string[]
  reference_video_ids: string[]
  reference_audio_ids: string[]
  provider_task_id?: string | null
  provider_name?: string | null
  provider_base_url?: string | null
  output_path?: string | null
  video_url?: string | null
  error?: string | null
  usage?: Record<string, unknown>
  total_tokens?: number
  total_seconds?: number
  cost_estimate?: number | null
  attempts?: number
  started_at?: string | null
  finished_at?: string | null
  created_at: string
  updated_at: string
}

export interface ClientSettings {
  serverUrl: string
  accessToken: string
  downloadDir: string
}

export interface RelaySettings {
  id?: string
  active_provider_id?: string
  base_url: string
  has_api_key: boolean
  api_key_masked: string
  model_ids: string[]
  ref_mode: string
  provider_name: string
  provider_type: 'newapi' | 'generic'
  capabilities: Record<string, boolean | string>
  updated_at: string
  source: string
}

export interface ProviderProfile {
  id: string
  provider_name: string
  provider_type: 'newapi' | 'generic'
  base_url: string
  default_relay?: boolean
  has_api_key: boolean
  api_key_masked: string
  model_ids: string[]
  ref_mode: string
  capabilities: Record<string, boolean | string>
  updated_at: string
  active: boolean
}

export interface RelayBalancePayload {
  object?: string
  service?: string
  currency?: string
  tenant?: { id?: string; name?: string }
  key?: { id?: string; name?: string }
  balance?: number
  held?: number
  credit_limit?: number
  cash_available?: number
  available?: number
  key_spend_limit?: number
  key_spent?: number
  key_available?: number
  includes_holds?: boolean
  includes_credit_limit?: boolean
  updated_at?: string
  generated_at?: string
}

export interface RelayBalanceResult {
  supported: boolean
  ok: boolean
  balance: RelayBalancePayload | null
  cached: boolean
  stale: boolean
  warning?: string | null
  error?: { code: string; message: string; retry_after?: number | null } | null
}

export interface RelayRedeemPayload {
  object?: string
  service?: string
  currency?: string
  amount_cents?: number
  amount?: number
  balance_cents?: number
  balance?: number
  available_cents?: number
  available?: number
  redeemed_at?: string
  generated_at?: string
}

export interface RelayRedeemResult {
  supported: boolean
  ok: boolean
  redemption: RelayRedeemPayload | null
  error?: { code: string; message: string; retry_after?: number | null } | null
}

export interface ProviderProfilesResult {
  active_provider_id: string
  providers: ProviderProfile[]
}

export interface ProviderMutationResult extends ProviderProfilesResult {
  ok: boolean
  provider?: ProviderProfile
  settings: RelaySettings
}

export interface ProviderPayload {
  base_url: string
  api_key: string
  model_ids: string[]
  ref_mode: string
  provider_name: string
  provider_type: 'newapi' | 'generic'
  /** 退出登录用：清空已保存的 Key，地址和已选模型保留。只在更新供应商时传。 */
  clear_api_key?: boolean
}

export interface RelayModel {
  id: string
  owned_by: string
  is_video: boolean
  official_model?: string
  official_tier?: string
  official?: boolean
  recommended?: boolean
  recommend_rank?: number | null
  category?: string
  price_source?: string
  video_api_style?: string
  submit_path?: string
  tags?: string[]
  pricing?: ModelPricing | null
  stats?: {
    success?: number
    failure?: number
    total?: number
    sample_count?: number | null
    success_rate?: number | null
    window?: string
    window_hours?: number
    avg_latency_sec?: number | null
    source?: string
    updated_at?: string
  } | null
}

export interface RelayTestResult {
  ok: boolean
  base_url: string
  latency_ms: number
  model_count: number
  video_model_count: number
  models: RelayModel[]
  video_models: RelayModel[]
  message: string
}

export interface RelayModelsResult extends RelayTestResult {
  saved_model_ids: string[]
}

export interface WorkerSettings {
  concurrency: number
  max: number
}

export interface UpdateDownloadLink {
  source: string
  builtIn: boolean
  version: string
  downloadUrl: string
  openUrl: string
  reachable: boolean
}

export interface UpdateStatus {
  enabled?: boolean
  checking: boolean
  available: boolean
  downloading: boolean
  downloaded: boolean
  installing?: boolean
  installStage?: 'preparing' | 'installing' | null
  error: string | null
  progress: { percent: number; bytesPerSecond: number; transferred: number; total: number } | null
  version: string | null
  releaseDate: string | null
  releaseNotes: string | null
}
